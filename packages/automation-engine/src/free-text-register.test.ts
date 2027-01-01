import { describe, it, expect } from "vitest";
import {
  detectWebhookFreeTextFields,
  detectConnectorActionFreeTextFields,
  enforceWebhookFreeTextRegister,
  loadTenantFieldTypes,
} from "./free-text-register.js";
import type { TriggerEvent } from "./event-schemas.js";

describe("free-text-register (R10, Q-11 to Q-13)", () => {
  const fieldTypes = new Map<string, string>([
    ["summary", "text"],
    ["details", "long_text"],
    ["status_choice", "choice"],
    ["amount", "number"],
    ["due", "date"],
    ["urgent", "boolean"],
  ]);

  it("Q-11: detects text, long_text, comment/note, and templates; ignores choice/number/date/boolean", () => {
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

  it("M-1: withholds both old and new values of changed long_text fields on entity.updated when uncovered", async () => {
    const insertedNotices: unknown[] = [];
    let selectIndex = 0;
    const mockTx = {
      select: () => ({
        from: () => ({
          where: () => {
            selectIndex++;
            if (selectIndex === 1) {
              return Promise.resolve([
                { name: "description", fieldType: "long_text" },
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
              { name: "details", fieldType: "long_text" },
              { name: "details", fieldType: "number" },
            ]),
        }),
      }),
    };

    const map = await loadTenantFieldTypes(mockTx as never, "t-1");
    expect(map.get("details")).toBe("long_text");
  });
});
