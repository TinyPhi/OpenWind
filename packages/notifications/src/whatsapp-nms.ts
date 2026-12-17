import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Client for the NMS WhatsApp API (the externally-owned notification service).
 * NMS holds the Meta credentials and the sender number; OpenWind only sends
 * NMS an opt-in or a template request, authenticated with a per-project
 * `X-API-Key`. The base URL and key are passed in, not read from env, so the
 * caller decides where config comes from.
 *
 * A send only queues the message: 202 means accepted, not delivered. Delivery
 * is tracked through getStatus().
 */

export const NMS_REQUEST_TIMEOUT_MS = 10_000;

// E.164 with the leading "+" — NMS rejects numbers without it.
const E164 = /^\+[1-9]\d{6,14}$/;

// Codes NMS documents as "fix the request first": retrying never helps.
const NON_RETRYABLE_CODES = new Set([
  "RECIPIENT_NOT_OPTED_IN",
  "INVALID_PHONE_NUMBER",
  "CHANNEL_NOT_CONFIGURED",
  "DELIVERY_DISABLED",
]);

export const NMS_DELIVERY_STATUSES = [
  "ACCEPTED",
  "QUEUED",
  "PROCESSING",
  "SENT",
  "DELIVERED",
  "FAILED",
  "PENDING_RETRY",
  "DLQ",
  "EXPIRED",
] as const;
export type NmsDeliveryStatus = (typeof NMS_DELIVERY_STATUSES)[number];

// Every NMS response uses this envelope; `error` is present when status=false.
const envelopeSchema = z.object({
  status: z.boolean(),
  data: z.unknown().optional(),
  error: z
    .object({ code: z.string(), details: z.unknown().optional() })
    .optional(),
});

const optInDataSchema = z.object({
  phone_number: z.string(),
  opted_in: z.boolean(),
});

const sendDataSchema = z.object({
  task_id: z.string(),
  request_id: z.string().optional(),
  status: z.string().optional(),
});

const statusDataSchema = z.object({
  task_id: z.string(),
  status: z.enum(NMS_DELIVERY_STATUSES),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export interface NmsWhatsAppConfig {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof fetch;
}

// Meta's template component format, passed through NMS's metadata.components.
export interface NmsTemplateComponent {
  type: "header" | "body" | "button";
  parameters: Array<{ type: "text"; text: string }>;
  sub_type?: string;
  index?: string;
}

export interface NmsSendRequest {
  recipient: string;
  templateId: string;
  language: string;
  idempotencyKey: string;
  components?: NmsTemplateComponent[];
}

export interface NmsSendResult {
  taskId: string;
  requestId: string | undefined;
  // true when NMS answered 200: the idempotency key was already used within
  // 24h, so nothing new was sent. NMS's message text for this case is wrong
  // ("suppressed (DND)"), so only the status code is trusted.
  duplicate: boolean;
}

export interface NmsOptInResult {
  phoneNumber: string;
  optedIn: boolean;
}

export interface NmsStatusResult {
  taskId: string;
  status: NmsDeliveryStatus;
  createdAt: string | undefined;
  updatedAt: string | undefined;
}

/**
 * Thrown for any failed NMS call. Carries NMS's error code, the HTTP status
 * and whether a retry can help. Never carries NMS's `details` or the phone
 * number, so it is safe to log.
 */
export class NmsError extends Error {
  readonly code: string;
  readonly httpStatus: number | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(
    code: string,
    httpStatus: number | undefined,
    retryAfterMs?: number,
  ) {
    super(
      `NMS WhatsApp request failed (${code}${httpStatus !== undefined ? `, status ${httpStatus}` : ""})`,
    );
    this.name = "NmsError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfterMs = retryAfterMs;
    this.retryable = isRetryable(code, httpStatus);
  }
}

function isRetryable(code: string, httpStatus: number | undefined): boolean {
  if (NON_RETRYABLE_CODES.has(code)) return false;
  if (code === "NETWORK_ERROR") return true;
  if (httpStatus === undefined) return false;
  if (httpStatus === 429) return true;
  return httpStatus >= 500;
}

// Retry-After is either seconds or an HTTP date.
function parseRetryAfter(header: string | null): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - Date.now());
}

function assertE164(phone: string): void {
  if (!E164.test(phone)) {
    throw new NmsError("INVALID_PHONE_NUMBER", undefined);
  }
}

/**
 * Deterministic idempotency key for one notification to one recipient, so a
 * retried job never sends twice. Hashed so the phone number isn't stored in
 * NMS's idempotency records or our logs.
 */
export function buildNmsIdempotencyKey(
  notificationId: string,
  recipient: string,
): string {
  const digest = createHash("sha256")
    .update(`${notificationId}:${recipient}`)
    .digest("hex")
    .slice(0, 32);
  return `openwind-${digest}`;
}

export interface NmsWhatsAppClient {
  optIn(phoneNumber: string): Promise<NmsOptInResult>;
  getOptIn(phoneNumber: string): Promise<NmsOptInResult>;
  optOut(phoneNumber: string): Promise<void>;
  send(request: NmsSendRequest): Promise<NmsSendResult>;
  getStatus(taskId: string): Promise<NmsStatusResult>;
}

export function createNmsWhatsAppClient(
  config: NmsWhatsAppConfig,
): NmsWhatsAppClient {
  let base: URL;
  try {
    base = new URL(config.baseUrl);
  } catch {
    throw new Error("NMS WhatsApp: base URL is not a valid URL");
  }
  if (base.protocol !== "https:") {
    // The API key travels in a header; never send it in clear text.
    throw new Error("NMS WhatsApp: base URL must use https");
  }
  if (config.apiKey.trim() === "") {
    throw new Error("NMS WhatsApp: API key is empty");
  }
  const baseUrl = base.toString().replace(/\/+$/, "");
  const doFetch = config.fetch ?? fetch;

  async function call(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<{ httpStatus: number; data: unknown }> {
    let res: Response;
    try {
      res = await doFetch(`${baseUrl}${path}`, {
        method,
        headers: {
          "X-API-Key": config.apiKey,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(NMS_REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Timeout, DNS, connection reset or a redirect. The cause can carry the
      // URL with the phone in it, so it is not attached.
      throw new NmsError("NETWORK_ERROR", undefined);
    }

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    const envelope = envelopeSchema.safeParse(json);

    if (!res.ok || !envelope.success || !envelope.data.status) {
      const code =
        (envelope.success ? envelope.data.error?.code : undefined) ??
        (res.status === 401 || res.status === 403
          ? "UNAUTHORIZED"
          : res.ok
            ? "UNEXPECTED_RESPONSE"
            : `HTTP_${res.status}`);
      throw new NmsError(
        code,
        res.status,
        res.status === 429
          ? parseRetryAfter(res.headers.get("Retry-After"))
          : undefined,
      );
    }
    return { httpStatus: res.status, data: envelope.data.data };
  }

  function parseData<T>(
    schema: z.ZodType<T>,
    data: unknown,
    status: number,
  ): T {
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new NmsError("UNEXPECTED_RESPONSE", status);
    return parsed.data;
  }

  return {
    async optIn(phoneNumber: string): Promise<NmsOptInResult> {
      assertE164(phoneNumber);
      const { httpStatus, data } = await call(
        "POST",
        "/api/v1/whatsapp/optin",
        { phone_number: phoneNumber },
      );
      const parsed = parseData(optInDataSchema, data, httpStatus);
      return { phoneNumber: parsed.phone_number, optedIn: parsed.opted_in };
    },

    async getOptIn(phoneNumber: string): Promise<NmsOptInResult> {
      assertE164(phoneNumber);
      const { httpStatus, data } = await call(
        "GET",
        `/api/v1/whatsapp/optin/${encodeURIComponent(phoneNumber)}`,
      );
      const parsed = parseData(optInDataSchema, data, httpStatus);
      return { phoneNumber: parsed.phone_number, optedIn: parsed.opted_in };
    },

    // NMS does not opt out an old number when a user changes theirs — the
    // caller must do it.
    async optOut(phoneNumber: string): Promise<void> {
      assertE164(phoneNumber);
      await call(
        "DELETE",
        `/api/v1/whatsapp/optin/${encodeURIComponent(phoneNumber)}`,
      );
    },

    async send(request: NmsSendRequest): Promise<NmsSendResult> {
      assertE164(request.recipient);
      const { httpStatus, data } = await call(
        "POST",
        "/api/v1/notifications/whatsapp/send",
        {
          recipient: request.recipient,
          template_id: request.templateId,
          idempotency_key: request.idempotencyKey,
          metadata: {
            template_language: request.language,
            ...(request.components && request.components.length > 0
              ? { components: request.components }
              : {}),
          },
        },
      );
      const parsed = parseData(sendDataSchema, data, httpStatus);
      return {
        taskId: parsed.task_id,
        requestId: parsed.request_id,
        duplicate: httpStatus === 200,
      };
    },

    async getStatus(taskId: string): Promise<NmsStatusResult> {
      const { httpStatus, data } = await call(
        "GET",
        `/api/v1/notifications/whatsapp/${encodeURIComponent(taskId)}/status`,
      );
      const parsed = parseData(statusDataSchema, data, httpStatus);
      return {
        taskId: parsed.task_id,
        status: parsed.status,
        createdAt: parsed.created_at,
        updatedAt: parsed.updated_at,
      };
    },
  };
}
