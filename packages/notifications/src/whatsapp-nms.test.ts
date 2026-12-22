/**
 * Unit tests for the NMS WhatsApp client. No network: fetch is a fake, so
 * these cover the request shapes NMS documents, its response envelope, and
 * which failures are retryable.
 */

import { describe, it, expect, vi } from "vitest";
import {
  NmsError,
  buildNmsIdempotencyKey,
  createNmsWhatsAppClient,
} from "./whatsapp-nms.js";

const BASE = "https://notify.example.test";
const KEY = "test-api-key-123";
const PHONE = "+919876543210";

function reply(
  httpStatus: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: httpStatus,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const ok = (httpStatus: number, data: unknown) =>
  reply(httpStatus, {
    status: true,
    status_code: httpStatus,
    message: "ok",
    timestamp: "2026-10-28T10:00:00Z",
    data,
  });

const fail = (httpStatus: number, code: string, headers = {}) =>
  reply(
    httpStatus,
    {
      status: false,
      status_code: httpStatus,
      message: "failed",
      timestamp: "2026-10-28T10:00:00Z",
      error: { code, details: `number ${PHONE} rejected` },
    },
    headers,
  );

function clientWith(response: Response | Error) {
  const fetchMock = vi.fn<typeof fetch>(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response),
  );
  const client = createNmsWhatsAppClient({
    baseUrl: `${BASE}/`,
    apiKey: KEY,
    fetch: fetchMock,
  });
  return { client, fetchMock };
}

function requestOf(fetchMock: ReturnType<typeof clientWith>["fetchMock"]) {
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  return {
    url: String(url),
    method: init?.method,
    headers: init?.headers as Record<string, string>,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    redirect: init?.redirect,
  };
}

const sendRequest = {
  recipient: PHONE,
  templateId: "hello_world",
  language: "en_US",
  idempotencyKey: "openwind-test-001",
};

describe("createNmsWhatsAppClient config", () => {
  it("refuses a plain http base URL, so the key is never sent in clear text", () => {
    expect(() =>
      createNmsWhatsAppClient({
        baseUrl: "http://notify.example.test",
        apiKey: KEY,
      }),
    ).toThrow("https");
  });

  it("refuses an invalid base URL and an empty key", () => {
    expect(() =>
      createNmsWhatsAppClient({ baseUrl: "not a url", apiKey: KEY }),
    ).toThrow("valid URL");
    expect(() =>
      createNmsWhatsAppClient({ baseUrl: BASE, apiKey: "  " }),
    ).toThrow("empty");
  });
});

describe("send", () => {
  it("posts the hello_world template in NMS's documented shape", async () => {
    const { client, fetchMock } = clientWith(
      ok(202, { task_id: "task-1", request_id: "req-1", status: "ACCEPTED" }),
    );

    const result = await client.send(sendRequest);

    expect(result).toEqual({
      taskId: "task-1",
      requestId: "req-1",
      duplicate: false,
    });
    const req = requestOf(fetchMock);
    expect(req.url).toBe(`${BASE}/api/v1/notifications/whatsapp/send`);
    expect(req.method).toBe("POST");
    expect(req.headers["X-API-Key"]).toBe(KEY);
    expect(req.headers["Authorization"]).toBeUndefined();
    expect(req.redirect).toBe("error");
    expect(req.body).toEqual({
      recipient: PHONE,
      template_id: "hello_world",
      idempotency_key: "openwind-test-001",
      metadata: { template_language: "en_US" },
    });
  });

  it("passes template variables as metadata.components", async () => {
    const { client, fetchMock } = clientWith(ok(202, { task_id: "task-2" }));

    await client.send({
      ...sendRequest,
      templateId: "ticket_update",
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: "TCK-123" },
            { type: "text", text: "Resolved" },
          ],
        },
      ],
    });

    expect(requestOf(fetchMock).body.metadata).toEqual({
      template_language: "en_US",
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: "TCK-123" },
            { type: "text", text: "Resolved" },
          ],
        },
      ],
    });
  });

  it("treats a 200 as an already-sent duplicate, whatever the message says", async () => {
    const { client } = clientWith(ok(200, { task_id: "task-1" }));
    const result = await client.send(sendRequest);
    expect(result.duplicate).toBe(true);
    expect(result.taskId).toBe("task-1");
  });

  it("rejects a number without + before calling NMS", async () => {
    const { client, fetchMock } = clientWith(ok(202, { task_id: "x" }));
    await expect(
      client.send({ ...sendRequest, recipient: "919876543210" }),
    ).rejects.toMatchObject({ code: "INVALID_PHONE_NUMBER", retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("errors and retries", () => {
  async function errorFrom(response: Response | Error): Promise<NmsError> {
    const { client } = clientWith(response);
    const error = await client.send(sendRequest).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NmsError);
    return error as NmsError;
  }

  it.each([
    [422, "RECIPIENT_NOT_OPTED_IN"],
    [422, "INVALID_PHONE_NUMBER"],
    [422, "CHANNEL_NOT_CONFIGURED"],
    [403, "DELIVERY_DISABLED"],
  ])("does not retry %i %s", async (httpStatus, code) => {
    const error = await errorFrom(fail(httpStatus, code));
    expect(error.code).toBe(code);
    expect(error.httpStatus).toBe(httpStatus);
    expect(error.retryable).toBe(false);
  });

  it.each([401, 403])(
    "does not retry a bad key (%i, no envelope)",
    async (s) => {
      const error = await errorFrom(new Response("", { status: s }));
      expect(error.code).toBe("UNAUTHORIZED");
      expect(error.retryable).toBe(false);
    },
  );

  it("retries a rate limit after Retry-After seconds", async () => {
    const error = await errorFrom(
      fail(429, "RATE_LIMIT_EXCEEDED", { "Retry-After": "7" }),
    );
    expect(error.retryable).toBe(true);
    expect(error.retryAfterMs).toBe(7000);
  });

  it("retries the WABA rate limit too", async () => {
    const error = await errorFrom(fail(429, "WABA_RATE_LIMIT_EXCEEDED"));
    expect(error.retryable).toBe(true);
    expect(error.retryAfterMs).toBeUndefined();
  });

  it.each([500, 502, 503])("retries a %i", async (httpStatus) => {
    const error = await errorFrom(new Response("oops", { status: httpStatus }));
    expect(error.code).toBe(`HTTP_${httpStatus}`);
    expect(error.retryable).toBe(true);
  });

  it("retries a network failure (the idempotency key prevents a double send)", async () => {
    const error = await errorFrom(new TypeError("fetch failed"));
    expect(error.code).toBe("NETWORK_ERROR");
    expect(error.retryable).toBe(true);
  });

  it("does not retry an unknown 4xx", async () => {
    const error = await errorFrom(fail(400, "VALIDATION_ERROR"));
    expect(error.retryable).toBe(false);
  });

  it("flags a 2xx with a broken body as unexpected", async () => {
    const error = await errorFrom(ok(202, { nope: true }));
    expect(error.code).toBe("UNEXPECTED_RESPONSE");
  });

  it("keeps NMS's details and the phone number out of the error message", async () => {
    const error = await errorFrom(fail(422, "RECIPIENT_NOT_OPTED_IN"));
    expect(error.message).toBe(
      "NMS WhatsApp request failed (RECIPIENT_NOT_OPTED_IN, status 422)",
    );
    expect(error.message).not.toContain(PHONE);
  });
});

describe("opt-in", () => {
  it("opts a number in", async () => {
    const { client, fetchMock } = clientWith(
      ok(200, { phone_number: PHONE, opted_in: true }),
    );
    await expect(client.optIn(PHONE)).resolves.toEqual({
      phoneNumber: PHONE,
      optedIn: true,
    });
    const req = requestOf(fetchMock);
    expect(req.url).toBe(`${BASE}/api/v1/whatsapp/optin`);
    expect(req.method).toBe("POST");
    expect(req.body).toEqual({ phone_number: PHONE });
  });

  it("checks and removes an opt-in with the number URL-encoded in the path", async () => {
    const check = clientWith(ok(200, { phone_number: PHONE, opted_in: false }));
    await expect(check.client.getOptIn(PHONE)).resolves.toMatchObject({
      optedIn: false,
    });
    expect(requestOf(check.fetchMock)).toMatchObject({
      url: `${BASE}/api/v1/whatsapp/optin/%2B919876543210`,
      method: "GET",
    });

    const remove = clientWith(ok(200, {}));
    await remove.client.optOut(PHONE);
    expect(requestOf(remove.fetchMock)).toMatchObject({
      url: `${BASE}/api/v1/whatsapp/optin/%2B919876543210`,
      method: "DELETE",
    });
  });
});

describe("getStatus", () => {
  it("reads a delivery status", async () => {
    const { client, fetchMock } = clientWith(
      ok(200, {
        task_id: "task-1",
        status: "DELIVERED",
        created_at: "2026-10-28T10:00:00Z",
        updated_at: "2026-10-28T10:00:05Z",
      }),
    );
    await expect(client.getStatus("task-1")).resolves.toEqual({
      taskId: "task-1",
      status: "DELIVERED",
      createdAt: "2026-10-28T10:00:00Z",
      updatedAt: "2026-10-28T10:00:05Z",
    });
    expect(requestOf(fetchMock).url).toBe(
      `${BASE}/api/v1/notifications/whatsapp/task-1/status`,
    );
  });

  it("rejects a status NMS doesn't document", async () => {
    const { client } = clientWith(ok(200, { task_id: "t", status: "WEIRD" }));
    await expect(client.getStatus("t")).rejects.toMatchObject({
      code: "UNEXPECTED_RESPONSE",
    });
  });
});

describe("buildNmsIdempotencyKey", () => {
  it("is stable for the same notification and recipient", () => {
    expect(buildNmsIdempotencyKey("n-1", PHONE)).toBe(
      buildNmsIdempotencyKey("n-1", PHONE),
    );
  });

  it("differs per recipient and never contains the number", () => {
    const a = buildNmsIdempotencyKey("n-1", PHONE);
    const b = buildNmsIdempotencyKey("n-1", "+919000000000");
    expect(a).not.toBe(b);
    expect(a).not.toContain("9876543210");
    expect(a).toMatch(/^openwind-[0-9a-f]{32}$/);
  });
});
