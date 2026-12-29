import { beforeEach, describe, expect, it, vi } from "vitest";

const env: Record<string, string | undefined> = {};
vi.mock("@platform/config", () => ({ env }));
vi.mock("@platform/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const { sendNovuEmail } = await import("./novu-email.js");
const { sendDirectNotification } = await import("./outbound-dispatch.js");
const { logger } = await import("@platform/logger");

function answer(status: number, body: unknown) {
  return { ok: status < 300, status, text: async () => JSON.stringify(body) };
}
const processed = () =>
  answer(201, { data: { acknowledged: true, status: "processed" } });

const mail = {
  notificationId: "n-1",
  title: "New assignment",
  body: "Asha assigned you a ticket",
  link: "https://app.example.com/records/ticket/1?a=1&b=2",
  recipients: [{ userId: "u-1", email: "one@example.com" }],
};

function request(call = 0): {
  url: string;
  auth: string;
  body: {
    name: string;
    to: { subscriberId: string; email: string };
    transactionId: string;
    payload: Record<string, string>;
  };
} {
  const [url, init] = mockFetch.mock.calls[call] as [
    string,
    { headers: Record<string, string>; body: string },
  ];
  return {
    url,
    auth: init.headers["Authorization"] ?? "",
    body: JSON.parse(init.body),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFetch.mockReset().mockImplementation(async () => processed());
  Object.assign(env, {
    NOTIFICATION_PROVIDER: "novu",
    NOVU_API_URL: "https://novu.example.com/",
    NOVU_API_KEY: "made-up",
    NOVU_WORKFLOW_ID: "openwind-notification",
    APP_URL: "https://app.example.com",
    NOTIFICATION_SERVICE_URL: undefined,
  });
});

describe("sendNovuEmail", () => {
  it("triggers the workflow once per recipient that has an address", async () => {
    const sent = await sendNovuEmail({
      ...mail,
      recipients: [
        ...mail.recipients,
        { userId: "u-2", email: null },
        { userId: "u-3", email: "three@example.com" },
      ],
    });
    expect(sent).toBe(2);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const { url, auth, body } = request();
    expect(url).toBe("https://novu.example.com/v1/events/trigger");
    expect(auth).toBe("ApiKey made-up");
    expect(body.name).toBe("openwind-notification");
    expect(body.to).toEqual({ subscriberId: "u-1", email: "one@example.com" });
    expect(body.transactionId).toBe("n-1:u-1");
    expect(request(1).body.transactionId).toBe("n-1:u-3");
  });

  it("escapes what goes into the template's html, and keeps the subject on one line", async () => {
    await sendNovuEmail({
      ...mail,
      title: "A & B\r\nBcc: x@example.com",
      body: `<img src="x" onerror='y'>`,
    });
    expect(request().body.payload).toEqual({
      subject: "A & B Bcc: x@example.com",
      title: "A &amp; B\r\nBcc: x@example.com",
      body: "&lt;img src=&quot;x&quot; onerror=&#39;y&#39;&gt;",
      link: "https://app.example.com/records/ticket/1?a=1&amp;b=2",
    });
  });

  it("sends an empty link when there is none, so an outside contact gets no way into the app", async () => {
    await sendNovuEmail({ ...mail, link: null });
    expect(request().body.payload["link"]).toBe("");
  });

  it("breaks up template code that someone typed into a title", async () => {
    await sendNovuEmail({ ...mail, title: "{{ x }} {% bad %}" });
    const { subject, title } = request().body.payload;
    expect(subject).toBe("{ { x }} { % bad %}");
    expect(title).toBe("&#123;&#123; x &#125;&#125; &#123;% bad %&#125;");
  });

  it("does not follow a redirect, which would carry the address and text to another host", async () => {
    await sendNovuEmail(mail);
    const [, init] = mockFetch.mock.calls[0] as [string, { redirect?: string }];
    expect(init.redirect).toBe("error");
  });

  it("warns when nobody has an address", async () => {
    const recipients = [{ userId: "u-1", email: null }];
    await expect(sendNovuEmail({ ...mail, recipients })).resolves.toBe(0);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("counts an e-mail that an earlier attempt handed over as sent", async () => {
    mockFetch.mockResolvedValue(
      answer(400, {
        message:
          "transactionId property is not unique, please make sure all triggers have a unique transactionId",
      }),
    );
    await expect(sendNovuEmail(mail)).resolves.toBe(1);
  });

  it("fails when Novu answers 201 but the workflow is not active", async () => {
    mockFetch.mockResolvedValue(
      answer(201, {
        data: { acknowledged: true, status: "trigger_not_active" },
      }),
    );
    await expect(sendNovuEmail(mail)).rejects.toThrow("trigger_not_active");
  });

  it("tries everyone, then fails without the address, the key or Novu's answer in the error", async () => {
    mockFetch
      .mockResolvedValueOnce(answer(500, { message: "one@example.com" }))
      .mockRejectedValueOnce(new Error("one@example.com"));
    const failure = sendNovuEmail({
      ...mail,
      recipients: ["a", "b", "c"].map((id) => ({
        userId: id,
        email: "one@example.com",
      })),
    });
    await expect(failure).rejects.toThrow(
      "Novu did not take 2 of 3 e-mails (http 500, Error)",
    );
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain(
      "example.com",
    );
  });
});

describe("sendDirectNotification with NOTIFICATION_PROVIDER=novu", () => {
  const direct = {
    notificationId: "mfa:1",
    title: "Your code",
    body: "123456",
    recipients: [{ userId: "pa-1", email: "pa@example.com" }],
  };

  it("sends through Novu and never calls the delivery service", async () => {
    env["NOTIFICATION_SERVICE_URL"] = "https://notify.example.com/deliver";
    await sendDirectNotification(direct);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(request().url).toBe("https://novu.example.com/v1/events/trigger");
  });

  it("fails when nobody has an address, so a lost code is not reported as sent", async () => {
    await expect(
      sendDirectNotification({
        ...direct,
        recipients: [{ userId: "pa-1", email: null }],
      }),
    ).rejects.toThrow("no recipient has an e-mail address");
  });
});
