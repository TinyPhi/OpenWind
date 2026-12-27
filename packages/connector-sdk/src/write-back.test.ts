/**
 * Unit tests for write-back.ts, registry.ts write-back guard, and
 * outbound-envelope.ts write-back enforcement (integration contract T19, R4,
 * ADR-012 Amendment 2 Decision C8).
 */

import { describe, it, expect, beforeEach } from "vitest";
import { z } from "zod";
import {
  WRITE_BACK_ALLOWED_FIELDS,
  WRITE_BACK_MAX_LINK_LENGTH,
  WRITE_BACK_MAX_NOTE_LENGTH,
  WRITE_BACK_MAX_STATE_LENGTH,
  WriteBackPayloadSchema,
  assertWriteBackAction,
  assertWriteBackOutputSchema,
} from "./write-back.js";
import {
  registerConnector,
  getConnectorDefinition,
  __resetConnectorRegistryForTests,
} from "./registry.js";
import { validateActionOutput } from "./outbound-envelope.js";
import type { ActionDefinition, ConnectorDefinition } from "./types.js";

function makeConnector(actions: ActionDefinition[]): ConnectorDefinition {
  return {
    meta: {
      id: "crm-write-back",
      name: "CRM Write-Back",
      version: "1.0.0",
      description: "Test connector",
      iconUrl: "https://example.com/icon.png",
      category: "crm",
    },
    allowedHosts: ["crm.example.com"],
    auth: { type: "apiKey", headerName: "X-Api-Key", credentialKey: "apiKey" },
    triggers: [],
    actions,
  };
}

function makeWriteBackAction(
  output: z.ZodSchema,
  id = "post-status",
): ActionDefinition {
  return {
    id,
    name: "Post status",
    description: "Writes status and note back to the source record",
    kind: "write_back",
    input: z.object({}),
    output,
    execute: async () => ({}),
  };
}

const VALID_PAYLOAD = {
  state: "Approved",
  note: "Approved by finance lead",
  link: "https://openwind.example.com/work-items/123",
  sequence: 4,
};

beforeEach(() => {
  __resetConnectorRegistryForTests();
});

describe("WriteBackPayloadSchema", () => {
  it("accepts a valid payload with all four allowed fields", () => {
    const result = WriteBackPayloadSchema.safeParse(VALID_PAYLOAD);
    expect(result.success).toBe(true);
    expect(WRITE_BACK_ALLOWED_FIELDS).toEqual([
      "state",
      "note",
      "link",
      "sequence",
    ]);
  });

  it("accepts omitted or null note (supports T21 register withholding)", () => {
    const omitted = {
      state: "Open",
      link: "https://openwind.example.com/work-items/1",
      sequence: 1,
    };
    expect(WriteBackPayloadSchema.safeParse(omitted).success).toBe(true);
    expect(
      WriteBackPayloadSchema.safeParse({ ...omitted, note: null }).success,
    ).toBe(true);
  });

  it("rejects any extra or domain field", () => {
    const result = WriteBackPayloadSchema.safeParse({
      ...VALID_PAYLOAD,
      amount: 1500,
    });
    expect(result.success).toBe(false);
  });

  it("rejects notes longer than 4000 characters", () => {
    const result = WriteBackPayloadSchema.safeParse({
      ...VALID_PAYLOAD,
      note: "x".repeat(WRITE_BACK_MAX_NOTE_LENGTH + 1),
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-https links and links containing embedded credentials", () => {
    expect(
      WriteBackPayloadSchema.safeParse({
        ...VALID_PAYLOAD,
        link: "http://openwind.example.com/work-items/1",
      }).success,
    ).toBe(false);
    expect(
      WriteBackPayloadSchema.safeParse({
        ...VALID_PAYLOAD,
        link: "https://user:pass@openwind.example.com/work-items/1",
      }).success,
    ).toBe(false);
    expect(
      WriteBackPayloadSchema.safeParse({
        ...VALID_PAYLOAD,
        link: "javascript:alert(1)",
      }).success,
    ).toBe(false);
  });

  it("rejects non-integer or non-positive sequence numbers", () => {
    expect(
      WriteBackPayloadSchema.safeParse({ ...VALID_PAYLOAD, sequence: 0 })
        .success,
    ).toBe(false);
    expect(
      WriteBackPayloadSchema.safeParse({ ...VALID_PAYLOAD, sequence: -2 })
        .success,
    ).toBe(false);
    expect(
      WriteBackPayloadSchema.safeParse({ ...VALID_PAYLOAD, sequence: 1.5 })
        .success,
    ).toBe(false);
    expect(
      WriteBackPayloadSchema.safeParse({
        ...VALID_PAYLOAD,
        sequence: Number.NaN,
      }).success,
    ).toBe(false);
    expect(
      WriteBackPayloadSchema.safeParse({
        ...VALID_PAYLOAD,
        sequence: Number.POSITIVE_INFINITY,
      }).success,
    ).toBe(false);
  });

  it("rejects empty or overlong state and overlong link values", () => {
    expect(
      WriteBackPayloadSchema.safeParse({ ...VALID_PAYLOAD, state: "" }).success,
    ).toBe(false);
    expect(
      WriteBackPayloadSchema.safeParse({
        ...VALID_PAYLOAD,
        state: "s".repeat(WRITE_BACK_MAX_STATE_LENGTH + 1),
      }).success,
    ).toBe(false);
    const overlongLink = `https://openwind.example.com/${"a".repeat(WRITE_BACK_MAX_LINK_LENGTH)}`;
    expect(
      WriteBackPayloadSchema.safeParse({
        ...VALID_PAYLOAD,
        link: overlongLink,
      }).success,
    ).toBe(false);
  });

  it("rejects an own __proto__ key parsed from JSON", () => {
    const parsed: unknown = JSON.parse(
      '{"state":"Open","link":"https://openwind.example.com/w/1","sequence":1,"__proto__":{"polluted":true}}',
    );
    expect(WriteBackPayloadSchema.safeParse(parsed).success).toBe(false);
  });
});

describe("assertWriteBackOutputSchema / registerConnector", () => {
  it("allows a connector with a write-back action declaring only §I fields", () => {
    const definition = makeConnector([
      makeWriteBackAction(
        z.object({
          state: z.string(),
          note: z.string().nullable().optional(),
          link: z.string(),
          sequence: z.number(),
        }),
      ),
    ]);

    expect(() => registerConnector(definition)).not.toThrow();
    expect(getConnectorDefinition("crm-write-back")).toBe(definition);
  });

  it("refuses registration when a write-back action declares any disallowed key", () => {
    const definition = makeConnector([
      makeWriteBackAction(
        z.object({
          state: z.string(),
          link: z.string(),
          sequence: z.number(),
          invoiceTotal: z.number(),
          vendorCode: z.string(),
        }),
      ),
    ]);

    expect(() => registerConnector(definition)).toThrow(
      /disallowed field\(s\): invoiceTotal, vendorCode/,
    );
    expect(getConnectorDefinition("crm-write-back")).toBeUndefined();
  });

  it("refuses registration when a write-back action output schema allows unknown keys", () => {
    const passthroughDef = makeConnector([
      makeWriteBackAction(
        z
          .object({
            state: z.string(),
            link: z.string(),
            sequence: z.number(),
          })
          .passthrough(),
      ),
    ]);
    expect(() => registerConnector(passthroughDef)).toThrow(
      /must not allow unknown keys/,
    );

    const catchallDef = makeConnector([
      makeWriteBackAction(
        z
          .object({
            state: z.string(),
            link: z.string(),
            sequence: z.number(),
          })
          .catchall(z.string()),
      ),
    ]);
    expect(() => registerConnector(catchallDef)).toThrow(
      /must not allow unknown keys/,
    );

    const looseDef = makeConnector([
      makeWriteBackAction(
        z.looseObject({
          state: z.string(),
          link: z.string(),
          sequence: z.number(),
        }),
      ),
    ]);
    expect(() => registerConnector(looseDef)).toThrow(
      /must not allow unknown keys/,
    );
  });

  it("leaves the registry unchanged when a later action fails write-back validation", () => {
    const definition = makeConnector([
      makeWriteBackAction(
        z.object({
          state: z.string(),
          link: z.string(),
          sequence: z.number(),
        }),
        "valid-first",
      ),
      makeWriteBackAction(
        z.object({
          state: z.string(),
          link: z.string(),
          sequence: z.number(),
          secretDomainField: z.string(),
        }),
        "invalid-second",
      ),
    ]);

    expect(() => registerConnector(definition)).toThrow(
      /disallowed field\(s\): secretDomainField/,
    );
    expect(getConnectorDefinition("crm-write-back")).toBeUndefined();
  });

  it("refuses registration when a write-back action output schema is not a z.object()", () => {
    const definition = makeConnector([
      makeWriteBackAction(z.record(z.string(), z.unknown())),
    ]);

    expect(() => registerConnector(definition)).toThrow(
      /must declare a z\.object/,
    );
    expect(getConnectorDefinition("crm-write-back")).toBeUndefined();
  });

  it("does not restrict non-write-back connector actions", () => {
    const definition = makeConnector([
      {
        id: "sync-invoice",
        name: "Sync invoice",
        description: "Regular connector action",
        input: z.object({}),
        output: z.object({ invoiceTotal: z.number() }),
        execute: async () => ({}),
      },
    ]);

    expect(() => registerConnector(definition)).not.toThrow();
    expect(getConnectorDefinition("crm-write-back")).toBe(definition);
  });

  it("ignores actions without kind=write_back in assertWriteBackOutputSchema", () => {
    expect(() =>
      assertWriteBackOutputSchema("other", {
        id: "x",
        output: z.unknown(),
      }),
    ).not.toThrow();
  });
});

describe("validateActionOutput with kind=write_back", () => {
  const writeBackAction = makeWriteBackAction(
    z.object({
      state: z.string(),
      note: z.string().nullable().optional(),
      link: z.string(),
      sequence: z.number(),
    }),
  );

  it("accepts a valid write-back payload", () => {
    const result = validateActionOutput(writeBackAction, VALID_PAYLOAD);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual(VALID_PAYLOAD);
    }
  });

  it("rejects a write-back payload carrying an extra key even when action.output would strip it", () => {
    const result = validateActionOutput(writeBackAction, {
      ...VALID_PAYLOAD,
      domainField: "should-not-leave",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(
        /write-back payload failed contract validation/,
      );
    }
  });

  it("rejects a write-back payload with an overlong note", () => {
    const result = validateActionOutput(writeBackAction, {
      ...VALID_PAYLOAD,
      note: "a".repeat(WRITE_BACK_MAX_NOTE_LENGTH + 1),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(
        /write-back payload failed contract validation/,
      );
    }
  });

  it("rejects a write-back payload with an own __proto__ key parsed from JSON", () => {
    const parsed: unknown = JSON.parse(
      '{"state":"Open","link":"https://openwind.example.com/w/1","sequence":1,"__proto__":{"polluted":true}}',
    );
    const result = validateActionOutput(writeBackAction, parsed);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(
        /write-back payload failed contract validation/,
      );
    }
  });
});

describe("assertWriteBackAction", () => {
  it("accepts an action explicitly marked kind=write_back", () => {
    expect(() =>
      assertWriteBackAction("crm-write-back", {
        id: "post-status",
        kind: "write_back",
      }),
    ).not.toThrow();
  });

  it("throws naming the connector and action when kind is omitted", () => {
    expect(() =>
      assertWriteBackAction("crm-write-back", {
        id: "post-status",
      }),
    ).toThrow(
      /Connector "crm-write-back" action "post-status" is not marked kind: "write_back"/,
    );
  });
});
