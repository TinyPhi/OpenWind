import { describe, expect, it } from "vitest";
import {
  OUTBOUND_DATA_CATEGORIES,
  OUTBOUND_DATA_CATEGORY_IDS,
  OUTBOUND_DATA_CATEGORY_SET,
  OUTBOUND_PAYLOAD_FIELD_CATEGORIES,
  categoriesForEventTypes,
  dataSubjectsForCategories,
  deprecatedCategoriesForEntry,
  extractHostOnly,
  isOutboundDataCategory,
  purposeForCategories,
} from "./outbound-data-catalog.js";

describe("outbound-data-catalog (contract V3)", () => {
  it("maps every outbound payload field to a known catalog category", () => {
    for (const [eventType, fieldMap] of Object.entries(
      OUTBOUND_PAYLOAD_FIELD_CATEGORIES,
    )) {
      const entries = Object.entries(fieldMap);
      expect(entries.length, `${eventType} should map fields`).toBeGreaterThan(
        0,
      );
      for (const [field, category] of entries) {
        expect(
          OUTBOUND_DATA_CATEGORY_SET.has(category),
          `${eventType}.${field} -> ${category} must exist in catalog`,
        ).toBe(true);
      }
    }
  });

  it("includes third-party data-subject wording for free text and evidence categories", () => {
    for (const id of [
      "evidence_link_url",
      "evidence_reference",
      "free_text_note",
    ] as const) {
      expect(OUTBOUND_DATA_CATEGORIES[id].dataSubjects).toMatch(
        /third parties/i,
      );
    }
  });

  it("recognizes valid and invalid category ids", () => {
    for (const id of OUTBOUND_DATA_CATEGORY_IDS) {
      expect(isOutboundDataCategory(id)).toBe(true);
    }
    expect(isOutboundDataCategory("unknown_category")).toBe(false);
  });

  it("computes deduplicated categories, data subjects, and purposes for event types", () => {
    const cats = categoriesForEventTypes([
      "work_item.assigned",
      "work_item.created",
      "work_item.sla_breached",
      "connector.write_back",
    ]);
    expect(cats).toEqual(["work_contact_email", "free_text_note"]);
    expect(dataSubjectsForCategories(cats)).toHaveLength(2);
    expect(purposeForCategories(cats)).toContain(
      OUTBOUND_DATA_CATEGORIES.work_contact_email.defaultPurpose,
    );
    expect(purposeForCategories(cats)).toContain(
      OUTBOUND_DATA_CATEGORIES.free_text_note.defaultPurpose,
    );
  });

  it("maps work_item.transitioned comment to free_text_note (M-2)", () => {
    expect(
      OUTBOUND_PAYLOAD_FIELD_CATEGORIES["work_item.transitioned"]?.["comment"],
    ).toBe("free_text_note");
    expect(categoriesForEventTypes(["work_item.transitioned"])).toEqual(
      expect.arrayContaining([
        "free_text_note",
        "evidence_link_url",
        "evidence_reference",
      ]),
    );
  });

  it("flags categories no longer emitted by any known outbound event", () => {
    expect(
      deprecatedCategoriesForEntry(["work_contact_email", "legacy_removed"]),
    ).toEqual(["legacy_removed"]);
  });

  it("extracts host only and strips user-info, path, query string, and fragment", () => {
    expect(
      extractHostOnly(
        "https://user:pass@Hooks.Example.COM/path?token=secret#x",
      ),
    ).toBe("hooks.example.com");
    expect(extractHostOnly("https://api.example.com:8443/v1/events")).toBe(
      "api.example.com:8443",
    );
    expect(extractHostOnly("example.org/some/path?key=123")).toBe(
      "example.org",
    );
    expect(() => extractHostOnly("   ")).toThrow();
  });
});
