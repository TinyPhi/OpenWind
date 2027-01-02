import { describe, it, expect } from "vitest";
import {
  detectWebhookFreeTextFields,
  detectConnectorActionFreeTextFields,
  enforceWebhookFreeTextRegister,
  loadTenantFieldTypes,
  FREE_TEXT_FIELD_TYPES,
} from "./free-text-register.js";
import { FIELD_TYPES } from "@platform/entity-engine";
import type { TriggerEvent } from "./event-schemas.js";

describe("free-text-register (R10, Q-11 to Q-13)", () => {
  const fieldTypes = new Map<string, string>([
    ["summary", "text"],
    ["details", "longtext"],
    ["status_choice", "choice"],
    ["amount", "number"],
    ["due", "date"],
    ["urgent", "boolean"],
  ]);

  it("Q-11: detects text, longtext, comment/note, and templates; ignores choice/number/date/boolean", () => {
    for (const ft of FREE_TEXT_FIELD_TYPES) {
      expect(FIELD_TYPES).toContain(ft);
    }
    expect(
      detectWebhookFreeTextFields(
        {
          url: "https://example.com/hook",
          includePayload: true,
          sendFields: ["summary", "status_choice", "amount", "due", "urgent"],
        },
        fieldTypes,
      ),
    ).toEqual(["summary"]);

    expect(
      detectWebhookFreeTextFields(
        {
          url: "https://example.com/hook",
          includePayload: true,
          sendFields: ["status_choice", "amount"],
        },
        fieldTypes,
      ),
    ).toEqual([]);

    expect(
      detectConnectorActionFreeTextFields(
        {
          deliveryKind: "outbound",
          template: "Note: {{details}} (amount: {{amount}})",
        },
        fieldTypes,
      ),
    ).toEqual(["details"]);

    expect(
      detectConnectorActionFreeTextFields(
        {
          deliveryKind: "write_back",
          template: "{{details}}",
        },
        fieldTypes,
      ),
    ).toEqual([]);
  });

  it("Q-13 / R1: withholds free-text fields and inserts a notice when no active register entry exists", async () => {
    const insertedNotices: unknown[] = [];
    let selectIndex = 0;
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectIndex++;
            if (selectIndex === 1) {
              return Promise.resolve([
                { name: "summary", fieldType: "text" },
                { name: "amount", fieldType: "number" },
              ]);
            }
            // No active register entry
            return {
              limit: () => Promise.resolve([]),
            };
          },
        }),
      }),
      insert: () => ({
        values: (val: unknown) => {
          insertedNotices.push(val);
          return {
            onConflictDoNothing: () => ({
              returning: () => Promise.resolve([{ id: "notice-1" }]),
            }),
          };
        },
      }),
    };

    const event: TriggerEvent = {
      eventType: "entity.created",
      tenantId: "t-1",
      entityTypeId: "et-1",
      instanceId: "inst-1",
      fields: { summary: "Customer John Doe called", amount: 42 },
    };

    const result = await enforceWebhookFreeTextRegister(
      mockTx as never,
      "t-1",
      "rule-1",
      event,
      {
        url: "https://example.com/hook",
        includePayload: true,
        sendFields: ["summary", "amount"],
      },
      {
        eventType: "entity.created",
        fields: { summary: "Customer John Doe called", amount: 42 },
      },
    );

    expect(result.withheldCount).toBe(1);
    expect(result.notified).toBe(true);
    expect(result.payload.fields).toEqual({ summary: null, amount: 42 });
    expect(insertedNotices).toHaveLength(1);
  });

  it("Q-13 / R1: allows free-text fields through when an active register entry covers free_text_note", async () => {
    let selectIndex = 0;
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectIndex++;
            if (selectIndex === 1) {
              return Promise.resolve([{ name: "summary", fieldType: "text" }]);
            }
            return {
              limit: () =>
                Promise.resolve([
                  {
                    categories: ["free_text_note"],
                    recipientHosts: ["example.com"],
                  },
                ]),
            };
          },
        }),
      }),
    };

    const event: TriggerEvent = {
      eventType: "entity.created",
      tenantId: "t-1",
      entityTypeId: "et-1",
      instanceId: "inst-1",
      fields: { summary: "Allowed note" },
    };

    const result = await enforceWebhookFreeTextRegister(
      mockTx as never,
      "t-1",
      "rule-1",
      event,
      {
        url: "https://example.com/hook",
        includePayload: true,
        sendFields: ["summary"],
      },
      {
        eventType: "entity.created",
        fields: { summary: "Allowed note" },
      },
    );

    expect(result.withheldCount).toBe(0);
    expect(result.notified).toBe(false);
    expect(result.payload.fields).toEqual({ summary: "Allowed note" });
  });

  it("M-1: withholds both old and new values of changed longtext fields on entity.updated when uncovered", async () => {
    const insertedNotices: unknown[] = [];
    let selectIndex = 0;
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectIndex++;
            if (selectIndex === 1) {
              return Promise.resolve([
                { name: "description", fieldType: "longtext" },
                { name: "amount", fieldType: "number" },
              ]);
            }
            return { limit: () => Promise.resolve([]) };
          },
        }),
      }),
      insert: () => ({
        values: (val: unknown) => {
          insertedNotices.push(val);
          return {
            onConflictDoNothing: () => ({
              returning: () => Promise.resolve([{ id: "notice-upd" }]),
            }),
          };
        },
      }),
    };

    const event: TriggerEvent = {
      eventType: "entity.updated",
      version: 1,
      tenantId: "t-1",
      entityTypeId: "et-1",
      instanceId: "inst-1",
      changed: {
        description: { old: "Old secret note", new: "New secret note" },
        amount: { old: 10, new: 20 },
      },
      actorId: "u-1",
      occurredAt: "2026-01-01T00:00:00.000Z",
    };

    const result = await enforceWebhookFreeTextRegister(
      mockTx as never,
      "t-1",
      "rule-1",
      event,
      { url: "https://example.com/hook", includePayload: true },
      event as unknown as Record<string, unknown>,
    );

    expect(result.withheldCount).toBe(1);
    expect(result.notified).toBe(true);
    expect(result.payload.changed).toEqual({
      description: { old: null, new: null },
      amount: { old: 10, new: 20 },
    });
    expect(insertedNotices).toHaveLength(1);
  });

  it("M-2: withholds free text and notifies when active entry recipientHosts does not include the target webhook host", async () => {
    const insertedNotices: unknown[] = [];
    let selectIndex = 0;
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectIndex++;
            if (selectIndex === 1) {
              return Promise.resolve([{ name: "summary", fieldType: "text" }]);
            }
            return {
              limit: () =>
                Promise.resolve([
                  {
                    categories: ["free_text_note"],
                    recipientHosts: ["approved.example.com"],
                  },
                ]),
            };
          },
        }),
      }),
      insert: () => ({
        values: (val: unknown) => {
          insertedNotices.push(val);
          return {
            onConflictDoNothing: () => ({
              returning: () => Promise.resolve([{ id: "notice-host-1" }]),
            }),
          };
        },
      }),
    };

    const event: TriggerEvent = {
      eventType: "entity.created",
      tenantId: "t-1",
      entityTypeId: "et-1",
      instanceId: "inst-1",
      fields: { summary: "Secret note" },
    };

    const result = await enforceWebhookFreeTextRegister(
      mockTx as never,
      "t-1",
      "rule-1",
      event,
      {
        url: "https://unlisted.example.net/hook",
        includePayload: true,
        sendFields: ["summary"],
      },
      {
        eventType: "entity.created",
        fields: { summary: "Secret note" },
      },
    );

    expect(result.withheldCount).toBe(1);
    expect(result.notified).toBe(true);
    expect(result.payload.fields).toEqual({ summary: null });
    expect(insertedNotices).toHaveLength(1);
  });

  it("M-3: loadTenantFieldTypes never lets a non-free-text field overwrite a free-text field of the same name across entity types", async () => {
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () =>
            Promise.resolve([
              { name: "details", fieldType: "longtext" },
              { name: "details", fieldType: "number" },
            ]),
        }),
      }),
    };

    const map = await loadTenantFieldTypes(mockTx as never, "t-1");
    expect(map.get("details")).toBe("longtext");
  });

  it("M-3 (custom port): allows free text when active entry recipientHosts matches webhook host:port", async () => {
    let selectIndex = 0;
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectIndex++;
            if (selectIndex === 1) {
              return Promise.resolve([{ name: "summary", fieldType: "text" }]);
            }
            return {
              limit: () =>
                Promise.resolve([
                  {
                    categories: ["free_text_note"],
                    recipientHosts: ["hooks.example.com:8443"],
                  },
                ]),
            };
          },
        }),
      }),
    };

    const event: TriggerEvent = {
      eventType: "entity.created",
      tenantId: "t-1",
      entityTypeId: "et-1",
      instanceId: "inst-1",
      fields: { summary: "Custom port note" },
    };

    const result = await enforceWebhookFreeTextRegister(
      mockTx as never,
      "t-1",
      "rule-1",
      event,
      {
        url: "https://hooks.example.com:8443/hook",
        includePayload: true,
        sendFields: ["summary"],
      },
      {
        eventType: "entity.created",
        fields: { summary: "Custom port note" },
      },
    );

    expect(result.withheldCount).toBe(0);
    expect(result.notified).toBe(false);
    expect(result.payload.fields).toEqual({ summary: "Custom port note" });
  });
});
