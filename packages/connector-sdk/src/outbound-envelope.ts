/**
 * outbound-envelope.ts
 *
 * Pure helpers for ADR-009 Decision #9/#10's connector outbound delivery
 * mechanism (issue #365): envelope construction, HMAC signing, and the
 * schema/size validation gate. No I/O, no DB, no BullMQ — kept dependency-free
 * like ssrf-guard.ts so apps/worker's connector-outbound-worker.ts (the actual
 * queue consumer) can unit-test the signing/validation math without a real
 * Postgres or Redis connection.
 *
 * Two header schemes, both HMAC-SHA256 over `${deliveryId}.${timestamp}.${rawBody}`:
 *   - Deliveries we send follow Standard Webhooks (#1740, https://www.standardwebhooks.com/), so
 *     receivers can use a published library: `webhook-id`, `webhook-timestamp` and
 *     `webhook-signature: v1,<base64>`, with a `whsec_<base64>` secret. See signWebhookRequest.
 *   - The inbound gateway (ADR-009 Decision #3) still expects `X-OpenWind-Signature:
 *     t=<unix>,v1=<hex>` and `X-OpenWind-Delivery-Id` from a sender, with the secret used as text.
 * `timestamp` is the send time of each ATTEMPT (receivers check it against a tolerance window);
 * `deliveryId` is generated once per logical delivery and reused across retries, for deduplication.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ActionDefinition } from "./types.js";
import { DEFAULT_MAX_OUTPUT_BYTES } from "./types.js";
import { WriteBackPayloadSchema } from "./write-back.js";

export const OUTBOUND_ENVELOPE_VERSION = 1;
/** Inbound gateway headers (ADR-009 Decision #3). Deliveries we send use the WEBHOOK_* ones. */
export const OUTBOUND_SIGNATURE_HEADER = "X-OpenWind-Signature";
export const OUTBOUND_DELIVERY_ID_HEADER = "X-OpenWind-Delivery-Id";

export const WEBHOOK_ID_HEADER = "webhook-id";
export const WEBHOOK_TIMESTAMP_HEADER = "webhook-timestamp";
export const WEBHOOK_SIGNATURE_HEADER = "webhook-signature";
const WEBHOOK_SECRET_PREFIX = "whsec_";
// Key sizes the Standard Webhooks specification allows.
const MIN_WEBHOOK_KEY_BYTES = 24;
const MAX_WEBHOOK_KEY_BYTES = 64;

export interface OutboundEnvelope {
  /** Restores architecture-brief.md §6.2's event-schema-versioning commitment (ADR-009 Decision #9). */
  version: number;
  deliveryId: string;
  eventType: string;
  tenantId: string;
  connectorId: string;
  /** ISO 8601 — the time this specific delivery ATTEMPT was sent, not the original event time. */
  timestamp: string;
  data: unknown;
}

export function buildOutboundEnvelope(params: {
  deliveryId: string;
  eventType: string;
  tenantId: string;
  connectorId: string;
  data: unknown;
  now?: Date;
}): OutboundEnvelope {
  return {
    version: OUTBOUND_ENVELOPE_VERSION,
    deliveryId: params.deliveryId,
    eventType: params.eventType,
    tenantId: params.tenantId,
    connectorId: params.connectorId,
    timestamp: (params.now ?? new Date()).toISOString(),
    data: params.data,
  };
}

/**
 * HMAC-SHA256 over `${deliveryId}.${timestampUnixSeconds}.${rawBody}` — same
 * construction as ADR-009 Decision #3's inbound verification, so the platform
 * has exactly one signing convention shared by both directions.
 *
 * deliveryId is part of the SIGNED content, not just a sibling header —
 * matching Svix's own `msgId.timestamp.payload` precedent this scheme is
 * otherwise modeled on. Security review of issue #364 (the inbound verifier)
 * caught that an earlier version signed only `timestamp.rawBody`: since the
 * inbound gateway's replay-dedupe keys solely on the (unsigned) delivery-id
 * header, an attacker who captured one valid (signature, timestamp, body)
 * triple could relabel it with a fresh delivery-id and bypass replay
 * protection entirely — the signature stayed valid because it never covered
 * the id. Binding deliveryId into the signature closes that gap.
 */
export function signOutboundPayload(
  secret: string,
  deliveryId: string,
  timestampUnixSeconds: number,
  rawBody: string,
): string {
  return createHmac("sha256", secret)
    .update(`${deliveryId}.${timestampUnixSeconds}.${rawBody}`)
    .digest("hex");
}

export function buildSignatureHeaderValue(
  timestampUnixSeconds: number,
  signatureHex: string,
): string {
  return `t=${timestampUnixSeconds},v1=${signatureHex}`;
}

export function generateWebhookSecret(): string {
  return `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString("base64")}`;
}

/**
 * Buffer.from(x, "base64") skips characters it does not know, so a mistyped secret would become
 * a short or empty key. Refuse it instead. The message must not contain the secret.
 */
function decodeWebhookSecret(secret: string): Buffer {
  const encoded = secret.startsWith(WEBHOOK_SECRET_PREFIX)
    ? secret.slice(WEBHOOK_SECRET_PREFIX.length)
    : secret;
  const key = Buffer.from(encoded, "base64");
  if (
    key.toString("base64") !== encoded ||
    key.length < MIN_WEBHOOK_KEY_BYTES ||
    key.length > MAX_WEBHOOK_KEY_BYTES
  ) {
    throw new Error(
      `Webhook signing secret must be base64 of ${MIN_WEBHOOK_KEY_BYTES} to ${MAX_WEBHOOK_KEY_BYTES} bytes, optionally prefixed with ${WEBHOOK_SECRET_PREFIX}`,
    );
  }
  return key;
}

/**
 * Signs `rawBody` the Standard Webhooks way and returns the headers a delivery attempt must send.
 * Pass the previous secret as well while a rotation is in its grace period: the header then
 * carries one signature per secret, separated by a space.
 */
export function signWebhookRequest(
  secrets: readonly string[],
  rawBody: string,
  deliveryId: string,
  timestampUnixSeconds: number = Math.floor(Date.now() / 1000),
): Record<string, string> {
  if (secrets.length === 0) {
    throw new Error("At least one signing secret is required");
  }
  const signatures = secrets.map((secret) => {
    const signature = createHmac("sha256", decodeWebhookSecret(secret))
      .update(`${deliveryId}.${timestampUnixSeconds}.${rawBody}`)
      .digest("base64");
    return `v1,${signature}`;
  });
  return {
    [WEBHOOK_ID_HEADER]: deliveryId,
    [WEBHOOK_TIMESTAMP_HEADER]: String(timestampUnixSeconds),
    [WEBHOOK_SIGNATURE_HEADER]: signatures.join(" "),
  };
}

export const EVENT_SUBSCRIPTION_USER_AGENT = "OpenWind-Webhooks/1";
export const MAX_EVENT_SUBSCRIPTION_ENVELOPE_BYTES = 65_536;

export const EventSubscriptionWorkItemSchema = z
  .object({
    id: z.string().uuid(),
    workflowId: z.string().uuid(),
    state: z.string().min(1),
    dueDate: z.string().datetime().nullable(),
  })
  .strict();

export const EventSubscriptionSourceSchema = z
  .object({
    sourceSystem: z.string().min(1),
    externalRef: z.string().min(1),
    sourceVersion: z.string().nullable(),
    sourceRevision: z.number().int().nullable(),
  })
  .strict()
  .nullable();

export const WorkItemCreatedEventPayloadSchema = z
  .object({
    state: z.string().min(1),
    emailMatched: z.boolean().optional(),
  })
  .strict();

export const WorkItemAssignedEventPayloadSchema = z
  .object({
    assignee: z
      .object({
        email: z.string().email().nullable(),
        matched: z.boolean(),
      })
      .strict()
      .nullable(),
    team: z.string().nullable().optional(),
  })
  .strict();

export const WorkItemTransitionedEventPayloadSchema = z
  .object({
    fromState: z.string().min(1),
    toState: z.string().min(1),
    comment: z.string().nullable().optional(),
    decidedOnVersion: z.string().nullable().optional(),
  })
  .strict();

export const WorkItemSlaBreachedEventPayloadSchema = z
  .object({
    dueAt: z.string().datetime(),
  })
  .strict();

export const EVENT_SUBSCRIPTION_EVENT_SCHEMAS = {
  "work_item.created": WorkItemCreatedEventPayloadSchema,
  "work_item.assigned": WorkItemAssignedEventPayloadSchema,
  "work_item.transitioned": WorkItemTransitionedEventPayloadSchema,
  "work_item.sla_breached": WorkItemSlaBreachedEventPayloadSchema,
} as const;

export const EventSubscriptionDataSchema = z
  .object({
    contractVersion: z.literal(1),
    sequence: z.number().int().positive(),
    occurredAt: z.string().datetime(),
    workItem: EventSubscriptionWorkItemSchema,
    source: EventSubscriptionSourceSchema,
    event: z.record(z.string(), z.unknown()),
  })
  .strict();

export type EventSubscriptionData = z.infer<typeof EventSubscriptionDataSchema>;

/**
 * Validates an outbound event subscription `data` block against the integration
 * contract §I envelope schema and R4 (no domain fields, no raw internal user IDs).
 */
export function validateEventSubscriptionData(
  eventType: string,
  candidate: unknown,
): { ok: true; data: EventSubscriptionData } | { ok: false; reason: string } {
  const base = EventSubscriptionDataSchema.safeParse(candidate);
  if (!base.success) {
    return {
      ok: false,
      reason: `envelope data failed contract schema: ${base.error.message}`,
    };
  }
  const eventSchema = Object.prototype.hasOwnProperty.call(
    EVENT_SUBSCRIPTION_EVENT_SCHEMAS,
    eventType,
  )
    ? (EVENT_SUBSCRIPTION_EVENT_SCHEMAS as Record<string, z.ZodTypeAny>)[
        eventType
      ]
    : undefined;
  if (!eventSchema) {
    return {
      ok: false,
      reason: `unsupported eventType "${eventType}" for contract envelope`,
    };
  }
  const eventParsed = eventSchema.safeParse(base.data.event);
  if (!eventParsed.success) {
    return {
      ok: false,
      reason: `event payload for "${eventType}" failed contract schema: ${eventParsed.error.message}`,
    };
  }
  return {
    ok: true,
    data: {
      ...base.data,
      event: eventParsed.data as Record<string, unknown>,
    },
  };
}

export interface EventSubscriptionEnvelope {
  version: number;
  deliveryId: string;
  eventType: string;
  tenantId: string;
  subscriptionId: string;
  timestamp: string;
  data: unknown;
}

export function buildEventSubscriptionEnvelope(params: {
  deliveryId: string;
  eventType: string;
  tenantId: string;
  subscriptionId: string;
  data: unknown;
  now?: Date;
}): EventSubscriptionEnvelope {
  return {
    version: OUTBOUND_ENVELOPE_VERSION,
    deliveryId: params.deliveryId,
    eventType: params.eventType,
    tenantId: params.tenantId,
    subscriptionId: params.subscriptionId,
    timestamp: (params.now ?? new Date()).toISOString(),
    data: params.data,
  };
}

/**
 * Constant-time comparison helper — exported so any future consumer that
 * needs to verify one of these signatures (e.g. a test harness standing in
 * for a connector's receiving endpoint, or issue #364's inbound gateway)
 * does not reach for `===` on secret material. Not used by the outbound
 * sender itself (which only signs). `deliveryId` MUST be the value the
 * caller will use for its own replay-dedupe key — passing a different value
 * than what's actually dedupe-checked reopens the bypass this binding fixes.
 */
export function verifyOutboundSignature(
  secret: string,
  deliveryId: string,
  rawBody: string,
  timestampUnixSeconds: number,
  signatureHex: string,
): boolean {
  const expected = signOutboundPayload(
    secret,
    deliveryId,
    timestampUnixSeconds,
    rawBody,
  );
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signatureHex, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export type PayloadValidationResult =
  | { ok: true; data: unknown; sizeBytes: number }
  | { ok: false; reason: string };

/**
 * AC6 / ADR-009 Decision #10's integrity+DoS control — distinct from and in
 * addition to the confidentiality control the sensitivity redactor provides.
 * Enforced at the delivery boundary (called by connector-outbound-worker.ts
 * immediately before every attempt), not just relying on the TypeScript type
 * of ActionDefinition.output.
 *
 * Size is checked BEFORE schema parsing — cheaper, and avoids doing
 * zod validation work against an arbitrarily large candidate payload.
 */
export function validateActionOutput(
  action: Pick<ActionDefinition, "output" | "maxOutputBytes" | "kind">,
  candidate: unknown,
): PayloadValidationResult {
  const maxBytes = action.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  // JSON.stringify(undefined) returns `undefined` (not a string) — the only
  // case its declared return type doesn't cover for an `unknown` input.
  // "null" is the correct stand-in: it's what `undefined` becomes when
  // nested inside the envelope object that actually gets sent.
  const serialized =
    candidate === undefined ? "null" : JSON.stringify(candidate);
  const sizeBytes = Buffer.byteLength(serialized, "utf8");

  if (sizeBytes > maxBytes) {
    return {
      ok: false,
      reason: `payload size ${sizeBytes} bytes exceeds max ${maxBytes} bytes`,
    };
  }

  const parsed = action.output.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      reason: `payload failed schema validation: ${parsed.error.message}`,
    };
  }

  if (action.kind === "write_back") {
    const rawKeyCheck = WriteBackPayloadSchema.safeParse(candidate);
    if (!rawKeyCheck.success) {
      return {
        ok: false,
        reason: `write-back payload failed contract validation: ${rawKeyCheck.error.message}`,
      };
    }
    return { ok: true, data: rawKeyCheck.data, sizeBytes };
  }

  return { ok: true, data: parsed.data, sizeBytes };
}
