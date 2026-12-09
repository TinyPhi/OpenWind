import { describe, it, expect, vi, beforeEach } from "vitest";
import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type * as ConfigModule from "@platform/config";
import type * as DbModule from "@platform/db";
import type { EncryptedWhatsAppApiKey } from "./whatsapp-credentials.js";

const { state, secrets } = vi.hoisted(() => ({
  state: {
    env: {} as Record<string, unknown>,
    readRole: [] as string[],
    ciphertextRows: [] as Array<{ ciphertext: string; templates: unknown }>,
  },
  secrets: {
    encrypt: vi.fn(),
    decrypt: vi.fn(),
  },
}));

vi.mock("@platform/config", async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>();
  state.env = { ...actual.env };
  return { ...actual, env: state.env };
});

vi.mock("@platform/db", async (importOriginal) => {
  const actual = await importOriginal<typeof DbModule>();
  return {
    ...actual,
    withMessagingCredentialReadContext: (
      tenantId: string,
      fn: (tx: unknown) => Promise<unknown>,
    ) => {
      state.readRole.push(tenantId);
      return fn({
        select: (projection: Record<string, unknown>) => ({
          from: () => ({
            where: () => ({
              limit: () => {
                // The decrypting read asks for exactly these two columns.
                expect(Object.keys(projection).sort()).toEqual([
                  "ciphertext",
                  "templates",
                ]);
                return Promise.resolve(state.ciphertextRows);
              },
            }),
          }),
        }),
      });
    },
  };
});

vi.mock("@platform/secrets", () => ({
  encryptCredential: (...args: unknown[]) => secrets.encrypt(...args),
  decryptCredential: (...args: unknown[]) => secrets.decrypt(...args),
}));

vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const {
  WHATSAPP_TEMPLATE_VARIABLES,
  WhatsAppCredentialsError,
  WhatsAppCredentialsInputSchema,
  WhatsAppTemplatesSchema,
  encryptWhatsAppApiKey,
  getWhatsAppCredentialsMetadata,
  hasWhatsAppCredentials,
  isWhatsAppServerEnabled,
  loadWhatsAppSender,
  removeWhatsAppCredentials,
  saveWhatsAppCredentials,
} = await import("./whatsapp-credentials.js");

const TENANT = "11111111-1111-4111-8111-111111111111";
// Built at runtime: obviously fake, never a credential-looking literal.
const FAKE_KEY = ["fake", "nms", "key", String(42)].join("-");
const FAKE_CIPHERTEXT = ["vault", "v1", "fake"].join(":");

const ASSIGNED = {
  "ticket.assigned": {
    templateId: "ticket_assigned_v2",
    language: "en",
    variables: ["ticket.short_id", "ticket.severity"],
    button: "ticket.link",
  },
};

// ── A recording fake transaction ──────────────────────────────────────────────

interface Call {
  op: "update" | "insert" | "delete" | "select";
  table: string;
  values?: Record<string, unknown>;
  projection?: string[];
  onConflictDoNothing?: boolean;
}

function fakeTx(results: {
  update?: unknown[][];
  insert?: unknown[][];
  delete?: unknown[];
  select?: unknown[];
}) {
  const calls: Call[] = [];
  const updates = [...(results.update ?? [])];
  const inserts = [...(results.insert ?? [])];
  const tx = {
    update: (table: PgTable) => {
      const call: Call = { op: "update", table: getTableName(table) };
      calls.push(call);
      return {
        set: (values: Record<string, unknown>) => {
          call.values = values;
          return {
            where: () => ({
              returning: () => Promise.resolve(updates.shift() ?? []),
            }),
          };
        },
      };
    },
    insert: (table: PgTable) => {
      const call: Call = { op: "insert", table: getTableName(table) };
      calls.push(call);
      return {
        values: (values: Record<string, unknown>) => {
          call.values = values;
          return {
            onConflictDoNothing: () => {
              call.onConflictDoNothing = true;
              return {
                returning: () => Promise.resolve(inserts.shift() ?? []),
              };
            },
          };
        },
      };
    },
    delete: (table: PgTable) => {
      calls.push({ op: "delete", table: getTableName(table) });
      return {
        where: () => ({
          returning: () => Promise.resolve(results.delete ?? []),
        }),
      };
    },
    select: (projection: Record<string, unknown>) => {
      calls.push({
        op: "select",
        table: "",
        projection: Object.keys(projection),
      });
      return {
        from: (table: PgTable) => {
          const last = calls.at(-1);
          if (last) last.table = getTableName(table);
          return {
            where: () => ({
              limit: () => Promise.resolve(results.select ?? []),
            }),
          };
        },
      };
    },
  };
  return { tx: tx as never, calls };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.readRole = [];
  state.ciphertextRows = [];
  state.env["NOTIFY_WHATSAPP_ENABLED"] = true;
  state.env["NOTIFY_BASE_URL"] = "https://notify.example.test";
});

// ── Template mapping validation (ADR-025 Decision 7) ──────────────────────────

describe("WhatsAppTemplatesSchema", () => {
  it("accepts a mapping of known alerts with allowed values, variables default to none", () => {
    const parsed = WhatsAppTemplatesSchema.parse({
      ...ASSIGNED,
      "ticket.summary": { templateId: "weekly_summary", language: "en_US" },
    });
    expect(parsed["ticket.summary"]).toEqual({
      templateId: "weekly_summary",
      language: "en_US",
      variables: [],
    });
  });

  it("allows every value listed for each alert", () => {
    for (const [alert, allowed] of Object.entries(
      WHATSAPP_TEMPLATE_VARIABLES,
    )) {
      const result = WhatsAppTemplatesSchema.safeParse({
        [alert]: {
          templateId: "t",
          language: "en",
          variables: allowed.slice(0, 10),
        },
      });
      expect(result.success, alert).toBe(true);
    }
  });

  it.each([
    [
      "an unknown alert",
      { "ticket.closed": { templateId: "x", language: "en" } },
    ],
    [
      "a value from another alert",
      {
        "ticket.assigned": {
          templateId: "x",
          language: "en",
          variables: ["summary.open"],
        },
      },
    ],
    [
      "a button value from another alert",
      {
        "ticket.summary": {
          templateId: "x",
          language: "en",
          button: "ticket.link",
        },
      },
    ],
    [
      "more than 10 variables",
      {
        "ticket.summary": {
          templateId: "x",
          language: "en",
          variables: Array.from({ length: 11 }, () => "summary.open"),
        },
      },
    ],
    [
      "a bad template name",
      { "ticket.sla": { templateId: "Bad Name", language: "en" } },
    ],
    [
      "a bad language",
      { "ticket.sla": { templateId: "x", language: "english" } },
    ],
    [
      "an unknown field",
      { "ticket.sla": { templateId: "x", language: "en", extra: 1 } },
    ],
    ["a list instead of a mapping", [{ templateId: "x", language: "en" }]],
  ])("rejects %s", (_label, raw) => {
    expect(WhatsAppTemplatesSchema.safeParse(raw).success).toBe(false);
  });
});

describe("WhatsAppCredentialsInputSchema", () => {
  it("needs an E.164 sender number and keeps the key optional", () => {
    expect(
      WhatsAppCredentialsInputSchema.safeParse({
        senderNumber: "+10000000001",
        templates: {},
      }).success,
    ).toBe(true);
    expect(
      WhatsAppCredentialsInputSchema.safeParse({
        senderNumber: "10000000001",
        templates: {},
      }).success,
    ).toBe(false);
    expect(
      WhatsAppCredentialsInputSchema.safeParse({
        apiKey: "   ",
        senderNumber: "+10000000001",
        templates: {},
      }).success,
    ).toBe(false);
  });

  it("refuses unknown fields", () => {
    expect(
      WhatsAppCredentialsInputSchema.safeParse({
        senderNumber: "+10000000001",
        templates: {},
        baseUrl: "https://elsewhere.example.test",
      }).success,
    ).toBe(false);
  });
});

// ── Encryption ────────────────────────────────────────────────────────────────

describe("encryptWhatsAppApiKey", () => {
  it("encrypts with the tenant id as context", async () => {
    secrets.encrypt.mockResolvedValue(FAKE_CIPHERTEXT);
    await expect(encryptWhatsAppApiKey(TENANT, FAKE_KEY)).resolves.toBe(
      FAKE_CIPHERTEXT,
    );
    expect(secrets.encrypt).toHaveBeenCalledWith(TENANT, FAKE_KEY);
  });
});

// ── Save / replace / remove ───────────────────────────────────────────────────

describe("saveWhatsAppCredentials", () => {
  const encrypted = FAKE_CIPHERTEXT as EncryptedWhatsAppApiKey;

  it("creates the row with the ciphertext, never the plaintext", async () => {
    const { tx, calls } = fakeTx({
      update: [[]],
      insert: [[{ provider: "nms" }]],
    });
    await expect(
      saveWhatsAppCredentials(tx, TENANT, {
        apiKey: encrypted,
        senderNumber: "+10000000001",
        templates: ASSIGNED,
        updatedBy: "admin-1",
      }),
    ).resolves.toBe("created");

    const insert = calls.find((c) => c.op === "insert");
    expect(insert?.table).toBe("tenant_messaging_credentials");
    expect(insert?.onConflictDoNothing).toBe(true);
    expect(insert?.values).toMatchObject({
      tenantId: TENANT,
      provider: "nms",
      apiKeyCiphertext: FAKE_CIPHERTEXT,
      senderNumber: "+10000000001",
      updatedBy: "admin-1",
    });
    expect(JSON.stringify(calls)).not.toContain(FAKE_KEY);
  });

  it("replaces sender and templates and keeps the key when none is given", async () => {
    const { tx, calls } = fakeTx({ update: [[{ provider: "nms" }]] });
    await expect(
      saveWhatsAppCredentials(tx, TENANT, {
        senderNumber: "+10000000002",
        templates: {},
        updatedBy: "admin-2",
      }),
    ).resolves.toBe("updated");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.values).not.toHaveProperty("apiKeyCiphertext");
    expect(calls[0]?.values).toMatchObject({
      senderNumber: "+10000000002",
      updatedBy: "admin-2",
    });
  });

  it("replaces the key when a new one is given", async () => {
    const { tx, calls } = fakeTx({ update: [[{ provider: "nms" }]] });
    await saveWhatsAppCredentials(tx, TENANT, {
      apiKey: encrypted,
      senderNumber: "+10000000002",
      templates: {},
      updatedBy: "admin-2",
    });
    expect(calls[0]?.values).toMatchObject({
      apiKeyCiphertext: FAKE_CIPHERTEXT,
    });
  });

  it("refuses a first save without a key", async () => {
    const { tx, calls } = fakeTx({ update: [[]] });
    await expect(
      saveWhatsAppCredentials(tx, TENANT, {
        senderNumber: "+10000000001",
        templates: {},
        updatedBy: "admin-1",
      }),
    ).rejects.toBeInstanceOf(WhatsAppCredentialsError);
    expect(calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("falls back to an update when a parallel first save won the insert", async () => {
    const { tx, calls } = fakeTx({
      update: [[], [{ provider: "nms" }]],
      insert: [[]],
    });
    await expect(
      saveWhatsAppCredentials(tx, TENANT, {
        apiKey: encrypted,
        senderNumber: "+10000000001",
        templates: {},
        updatedBy: "admin-1",
      }),
    ).resolves.toBe("updated");
    expect(calls.map((c) => c.op)).toEqual(["update", "insert", "update"]);
  });

  it("refuses an invalid mapping even when called directly", async () => {
    const { tx } = fakeTx({ update: [[{ provider: "nms" }]] });
    await expect(
      saveWhatsAppCredentials(tx, TENANT, {
        senderNumber: "+10000000001",
        templates: {
          "ticket.closed": { templateId: "x", language: "en", variables: [] },
        },
        updatedBy: "admin-1",
      }),
    ).rejects.toThrow();
  });
});

describe("removeWhatsAppCredentials", () => {
  it("reports whether a row was removed", async () => {
    expect(
      await removeWhatsAppCredentials(
        fakeTx({ delete: [{ provider: "nms" }] }).tx,
        TENANT,
      ),
    ).toBe(true);
    expect(
      await removeWhatsAppCredentials(fakeTx({ delete: [] }).tx, TENANT),
    ).toBe(false);
  });
});

// ── Metadata (never the key) ──────────────────────────────────────────────────

describe("getWhatsAppCredentialsMetadata", () => {
  it("returns null when nothing is saved", async () => {
    expect(
      await getWhatsAppCredentialsMetadata(fakeTx({ select: [] }).tx, TENANT),
    ).toBeNull();
  });

  it("never selects the ciphertext", async () => {
    const createdAt = new Date("2026-12-01T10:00:00Z");
    const updatedAt = new Date("2026-12-02T10:00:00Z");
    const { tx, calls } = fakeTx({
      select: [
        {
          provider: "nms",
          senderNumber: "+10000000001",
          templates: ASSIGNED,
          createdAt,
          updatedAt,
        },
      ],
    });
    const metadata = await getWhatsAppCredentialsMetadata(tx, TENANT);
    expect(calls[0]?.projection).not.toContain("apiKeyCiphertext");
    expect(metadata).toEqual({
      provider: "nms",
      keySet: true,
      senderNumber: "+10000000001",
      templates: ASSIGNED,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    });
  });

  it("drops a stored mapping that no longer validates", async () => {
    const { tx } = fakeTx({
      select: [
        {
          provider: "nms",
          senderNumber: "+10000000001",
          templates: { "ticket.closed": { templateId: "x", language: "en" } },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    expect(
      (await getWhatsAppCredentialsMetadata(tx, TENANT))?.templates,
    ).toEqual({});
  });
});

describe("hasWhatsAppCredentials", () => {
  it("is true only when a row exists", async () => {
    expect(
      await hasWhatsAppCredentials(
        fakeTx({ select: [{ provider: "nms" }] }).tx,
        TENANT,
      ),
    ).toBe(true);
    expect(
      await hasWhatsAppCredentials(fakeTx({ select: [] }).tx, TENANT),
    ).toBe(false);
  });
});

// ── The one decrypting read ───────────────────────────────────────────────────

describe("loadWhatsAppSender", () => {
  it("is null while WhatsApp is off on the server, without reading the row", async () => {
    state.env["NOTIFY_WHATSAPP_ENABLED"] = false;
    expect(isWhatsAppServerEnabled()).toBe(false);
    expect(await loadWhatsAppSender(TENANT)).toBeNull();
    expect(state.readRole).toEqual([]);
  });

  it("is null when the organisation has no credentials", async () => {
    expect(isWhatsAppServerEnabled()).toBe(true);
    expect(await loadWhatsAppSender(TENANT)).toBeNull();
    expect(state.readRole).toEqual([TENANT]);
    expect(secrets.decrypt).not.toHaveBeenCalled();
  });

  it("decrypts the tenant's key with its own context and sends with it", async () => {
    state.ciphertextRows = [
      { ciphertext: FAKE_CIPHERTEXT, templates: ASSIGNED },
    ];
    secrets.decrypt.mockResolvedValue(FAKE_KEY);
    const fetch = vi.fn(async () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            status: true,
            data: { phone_number: "+10000000005", opted_in: true },
          }),
          { status: 200 },
        ),
      ),
    );

    const sender = await loadWhatsAppSender(TENANT, { fetch });
    expect(secrets.decrypt).toHaveBeenCalledWith(TENANT, FAKE_CIPHERTEXT);
    expect(sender?.templates).toEqual({
      "ticket.assigned": { ...ASSIGNED["ticket.assigned"] },
    });

    await sender?.client.optIn("+10000000005");
    const [url, init] = fetch.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string> },
    ];
    expect(url).toBe("https://notify.example.test/api/v1/whatsapp/optin");
    expect(init.headers["X-API-Key"]).toBe(FAKE_KEY);
  });

  it("does not expose the key on the returned object", async () => {
    state.ciphertextRows = [{ ciphertext: FAKE_CIPHERTEXT, templates: {} }];
    secrets.decrypt.mockResolvedValue(FAKE_KEY);
    const sender = await loadWhatsAppSender(TENANT);
    expect(JSON.stringify(sender)).not.toContain(FAKE_KEY);
  });

  it("throws when the key cannot be decrypted, so a job retries", async () => {
    state.ciphertextRows = [{ ciphertext: FAKE_CIPHERTEXT, templates: {} }];
    secrets.decrypt.mockRejectedValue(new Error("transit unavailable"));
    await expect(loadWhatsAppSender(TENANT)).rejects.toThrow(
      "transit unavailable",
    );
  });
});
