import { describe, it, expect } from "vitest";
import {
  buildRegisterExportCsv,
  extractRecipientHost,
  filterPayloadByRegisterCoverage,
  neutraliseCsvCell,
  normalizeRecipientHosts,
  type RegisterEntryRow,
} from "./outbound-data-register.js";

describe("outbound-data-register helpers (RG4 / RG5 / R6)", () => {
  it("extracts hostnames only and strips paths, query strings, and userinfo", () => {
    expect(
      extractRecipientHost(
        "https://user:pass@Hooks.Example.COM:8443/v1/events?token=secret#frag",
      ),
    ).toBe("hooks.example.com");
    expect(
      normalizeRecipientHosts([
        "https://hooks.example.com/a?x=1",
        "hooks.example.com",
      ]),
    ).toEqual(["hooks.example.com"]);
  });

  it("withholds uncovered categories by setting their payload fields to null", () => {
    const payload = {
      event: {
        assignee: { email: "alice@example.com", matched: true },
        evidence: { url: "https://example.com/doc", reference: "INV-1" },
      },
    };
    const result = filterPayloadByRegisterCoverage(
      payload,
      {
        "event.assignee.email": "work_contact_email",
        "event.evidence.url": "evidence_link_url",
        "event.evidence.reference": "evidence_reference",
      },
      ["work_contact_email"],
    );

    expect(result.withheldCategories).toEqual([
      "evidence_link_url",
      "evidence_reference",
    ]);
    expect(result.payload).toEqual({
      event: {
        assignee: { email: "alice@example.com", matched: true },
        evidence: { url: null, reference: null },
      },
    });
    // Original payload must not be mutated.
    expect(payload.event.evidence.url).toBe("https://example.com/doc");
  });

  it("withholds every categorized field when there is no active register entry", () => {
    const result = filterPayloadByRegisterCoverage(
      { event: { assignee: { email: "alice@example.com" } } },
      { "event.assignee.email": "work_contact_email" },
      null,
    );
    expect(result.withheldCategories).toEqual(["work_contact_email"]);
    expect(
      (result.payload.event as { assignee: { email: string | null } }).assignee
        .email,
    ).toBeNull();
  });

  it("neutralises CSV formula triggers and prefixes UTF-8 BOM", () => {
    expect(neutraliseCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
    expect(neutraliseCsvCell("+1+1")).toBe("'+1+1");
    expect(neutraliseCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(neutraliseCsvCell("-5")).toBe("'-5");
    expect(neutraliseCsvCell("a,b")).toBe('"a,b"');

    const row: RegisterEntryRow = {
      id: "00000000-0000-0000-0000-000000000001",
      tenantId: "00000000-0000-0000-0000-000000000002",
      flowKind: "connector",
      flowId: "00000000-0000-0000-0000-000000000003",
      connectorInstallationId: null,
      registeredServiceId: null,
      recipientName: "=EVIL()",
      recipientHosts: ["example.com"],
      categories: ["free_text_note"],
      dataSubjects: ["Tenant users; may include anyone the text names"],
      purpose: "Writing status notes back to the source system",
      receiverKeepsCopy: true,
      legalBasis: null,
      legalBasisNote: null,
      transferCountry: null,
      transferSafeguard: null,
      adminNote: null,
      status: "active",
      supersedesId: null,
      createdBy: "[REDACTED]",
      createdByKind: "user",
      createdAt: new Date("2026-12-26T00:00:00.000Z"),
      retiredBy: null,
      retiredByKind: null,
      retiredAt: null,
      retireReason: null,
    };

    const csv = buildRegisterExportCsv([row]);
    expect(csv.startsWith("\uFEFFentryId,")).toBe(true);
    expect(csv).toContain("'=EVIL()");
    expect(csv).toContain("erased user");
  });
});
