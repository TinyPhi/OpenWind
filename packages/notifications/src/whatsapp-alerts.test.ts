import { describe, it, expect } from "vitest";
import type { WhatsAppTemplates } from "@platform/config";
import {
  WhatsAppTemplateError,
  getNmsWhatsAppClient,
  resolveWhatsAppTemplate,
} from "./whatsapp-alerts.js";

const TEMPLATES: WhatsAppTemplates = {
  "test.hello": { templateId: "hello_world", language: "en_US", variables: [] },
  "ticket.activity": {
    templateId: "openwind_ticket_activity",
    language: "en",
    variables: ["ticket.name"],
  },
  "ticket.assigned": {
    templateId: "ticket_assigned_v2",
    language: "en",
    variables: ["ticket.name", "ticket.short_id"],
    button: "ticket.link",
  },
};

describe("getNmsWhatsAppClient", () => {
  it("returns null while WhatsApp alerts are off (the default)", () => {
    expect(getNmsWhatsAppClient()).toBeNull();
  });
});

describe("resolveWhatsAppTemplate", () => {
  it("uses the configured template with no variables", () => {
    expect(resolveWhatsAppTemplate("test.hello", {}, TEMPLATES)).toEqual({
      templateId: "hello_world",
      language: "en_US",
      components: undefined,
    });
  });

  it("fills {{1}} with the ticket name", () => {
    expect(
      resolveWhatsAppTemplate(
        "ticket.activity",
        { "ticket.name": "TCK-123 Printer not working" },
        TEMPLATES,
      ),
    ).toEqual({
      templateId: "openwind_ticket_activity",
      language: "en",
      components: [
        {
          type: "body",
          parameters: [{ type: "text", text: "TCK-123 Printer not working" }],
        },
      ],
    });
  });

  it("fills the URL button's {{1}} when the template names a button value", () => {
    expect(
      resolveWhatsAppTemplate(
        "ticket.assigned",
        {
          "ticket.name": "Printer not working",
          "ticket.short_id": "#e60c8865",
          "ticket.link": "records/ticket/e60c8865-f9ad-4b42-9582-baba969eb37d",
        },
        TEMPLATES,
      ).components,
    ).toEqual([
      {
        type: "body",
        parameters: [
          { type: "text", text: "Printer not working" },
          { type: "text", text: "#e60c8865" },
        ],
      },
      {
        type: "button",
        sub_type: "url",
        index: "0",
        parameters: [
          {
            type: "text",
            text: "records/ticket/e60c8865-f9ad-4b42-9582-baba969eb37d",
          },
        ],
      },
    ]);
  });

  it("fails clearly when the button value is missing", () => {
    expect(() =>
      resolveWhatsAppTemplate(
        "ticket.assigned",
        {
          "ticket.name": "Printer not working",
          "ticket.short_id": "#e60c8865",
        },
        TEMPLATES,
      ),
    ).toThrow('needs a value for "ticket.link"');
  });

  it("collapses new lines and tabs, which WhatsApp rejects", () => {
    const resolved = resolveWhatsAppTemplate(
      "ticket.activity",
      { "ticket.name": "  Printer\n\tnot   working " },
      TEMPLATES,
    );
    expect(resolved.components?.[0]?.parameters[0]?.text).toBe(
      "Printer not working",
    );
  });

  it("caps a very long value", () => {
    const resolved = resolveWhatsAppTemplate(
      "ticket.activity",
      { "ticket.name": "x".repeat(5000) },
      TEMPLATES,
    );
    expect(resolved.components?.[0]?.parameters[0]?.text).toHaveLength(1024);
  });

  it("fails clearly for an alert with no template", () => {
    expect(() =>
      resolveWhatsAppTemplate("ticket.closed", {}, TEMPLATES),
    ).toThrow(WhatsAppTemplateError);
  });

  it.each([{}, { "ticket.name": "   " }])(
    "fails clearly when a variable is missing or blank (%o)",
    (values) => {
      expect(() =>
        resolveWhatsAppTemplate("ticket.activity", values, TEMPLATES),
      ).toThrow('needs a value for "ticket.name"');
    },
  );
});
