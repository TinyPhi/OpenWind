import { describe, it, expect } from "vitest";
import {
  OUTBOUND_DATA_CATEGORIES,
  OUTBOUND_DATA_CATEGORY_CATALOG,
  OUTBOUND_EVENT_PERSONAL_DATA_FIELDS,
  CONNECTOR_WRITEBACK_PERSONAL_DATA_FIELDS,
  categoriesForEventTypes,
  categoriesForConnectorOutputs,
  dataSubjectsForCategories,
  isOutboundDataCategory,
  purposeForCategories,
} from "./outbound-data-categories.js";

describe("outbound data category catalog (RG3 / V3)", () => {
  it("defines purpose and data subjects for every category", () => {
    for (const category of OUTBOUND_DATA_CATEGORIES) {
      const def = OUTBOUND_DATA_CATEGORY_CATALOG[category];
      expect(def.id).toBe(category);
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.defaultPurpose.length).toBeGreaterThan(0);
      expect(def.dataSubjects.length).toBeGreaterThan(0);
      expect(isOutboundDataCategory(category)).toBe(true);
    }
    expect(isOutboundDataCategory("unknown_category")).toBe(false);
  });

  it("maps only valid catalog categories on every outbound event type and write-back field", () => {
    for (const [eventType, fields] of Object.entries(
      OUTBOUND_EVENT_PERSONAL_DATA_FIELDS,
    )) {
      expect(eventType.length).toBeGreaterThan(0);
      for (const category of Object.values(fields)) {
        expect(isOutboundDataCategory(category)).toBe(true);
      }
    }
    for (const category of Object.values(
      CONNECTOR_WRITEBACK_PERSONAL_DATA_FIELDS,
    )) {
      expect(isOutboundDataCategory(category)).toBe(true);
    }
  });

  it("resolves categories for event types including work_item.created match outcome (Q-8)", () => {
    expect(categoriesForEventTypes(["work_item.created"])).toEqual([
      "work_contact_email",
    ]);
    expect(categoriesForEventTypes(["work_item.assigned"])).toEqual([
      "work_contact_email",
    ]);
    expect(categoriesForEventTypes(["work_item.transitioned"])).toEqual([
      "evidence_link_url",
      "evidence_reference",
    ]);
    expect(
      categoriesForEventTypes(["work_item.sla_breached", "subscription.test"]),
    ).toEqual([]);
  });

  it("resolves categories for connector write-back output keys", () => {
    expect(
      categoriesForConnectorOutputs(["state", "link", "sequence"]),
    ).toEqual([]);
    expect(categoriesForConnectorOutputs(["state", "note"])).toEqual([
      "free_text_note",
    ]);
  });

  it("includes third-party wording in data subjects for free_text_note and evidence categories", () => {
    const noteSubjects = dataSubjectsForCategories(["free_text_note"]);
    expect(noteSubjects[0]).toMatch(/anyone the text names/i);
    const linkSubjects = dataSubjectsForCategories(["evidence_link_url"]);
    expect(linkSubjects[0]).toMatch(/third parties/i);
    expect(purposeForCategories(["work_contact_email"])).toBe(
      "Routing work back to the source system",
    );
  });
});
