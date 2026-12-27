import { describe, expect, it } from "vitest";
import { buildRegisterCsv, neutralizeCsvCell } from "./csv.js";
import type { RegisterEntryView } from "./service.js";

function sampleEntry(
  overrides: Partial<RegisterEntryView> = {},
): RegisterEntryView {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    tenantId: "22222222-2222-4222-8222-222222222222",
    flowKind: "event_subscription",
    flowId: "33333333-3333-4333-8333-333333333333",
    connectorInstallationId: null,
    registeredServiceId: null,
    recipientName: "Acme Sync",
    recipientHosts: ["hooks.acme.example"],
    categories: ["work_contact_email"],
    deprecatedCategories: [],
    dataSubjects: ["The tenant's users"],
    purpose: "Routing work back to the source system",
    receiverKeepsCopy: true,
    legalBasis: null,
    legalBasisRecorded: false,
    legalBasisNote: null,
    transferCountry: null,
    transferSafeguard: null,
    adminNote: null,
    status: "active",
    supersedesId: null,
    createdBy: "user-1",
    createdByKind: "user",
    createdByDisplayName: "Alice Admin",
    createdAt: "2026-12-26T10:00:00.000Z",
    retiredBy: null,
    retiredByKind: null,
    retiredAt: null,
    retireReason: null,
    ...overrides,
  };
}

describe("neutralizeCsvCell", () => {
  it("prefixes every Excel/Sheets formula trigger with a single quote", () => {
    for (const prefix of ["=", "+", "-", "@", "\t", "\r"]) {
      const result = neutralizeCsvCell(`${prefix}cmd|'/C calc'!A0`);
      expect(
        result.startsWith(`'${prefix}`) || result.startsWith(`"'${prefix}`),
      ).toBe(true);
    }
  });

  it("quotes cells containing commas, quotes, or newlines per RFC 4180", () => {
    expect(neutralizeCsvCell('Acme, "Inc"')).toBe('"Acme, ""Inc"""');
    expect(neutralizeCsvCell("plain value")).toBe("plain value");
  });
});

describe("buildRegisterCsv", () => {
  it("prepends a UTF-8 BOM, includes expected columns, and neutralizes dangerous cells", () => {
    const csv = buildRegisterCsv([
      sampleEntry({
        recipientName: '=HYPERLINK("https://evil.example")',
        createdByDisplayName: "erased user",
        dataSubjects: [
          "The tenant's users; may include anyone the text names (customers, vendors, other third parties)",
        ],
      }),
    ]);

    expect(csv.startsWith("\uFEFF")).toBe(true);
    const [headerLine, rowLine] = csv.slice(1).split("\r\n");
    expect(headerLine).toContain("Entry ID,Flow Kind,Flow ID,Recipient Name");
    expect(headerLine).toContain(
      "Data Subjects,Receiver Keeps Copy,Legal Basis",
    );
    expect(rowLine).toContain('"\'=HYPERLINK(""https://evil.example"")"');
    expect(rowLine).toContain("legal basis not recorded");
    expect(rowLine).toContain("erased user");
    expect(rowLine).toContain("third parties");
  });
});
