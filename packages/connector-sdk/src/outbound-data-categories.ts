/**
 * Single code-owned catalog of personal-data categories carried in outbound
 * payloads (docs/specs/outbound-personal-data-register.md §I, RG3, V3).
 *
 * Other specs (event-subscriptions R9, evidence-on-close R2) point here
 * instead of maintaining separate lists. Adding or removing a personal-data
 * field in an outbound event schema or connector write-back output MUST
 * update this catalog in the same PR.
 */

export const OUTBOUND_DATA_CATEGORIES = [
  "work_contact_email",
  "evidence_link_url",
  "evidence_reference",
  "free_text_note",
] as const;

export type OutboundDataCategory = (typeof OUTBOUND_DATA_CATEGORIES)[number];

export interface OutboundDataCategoryDefinition {
  readonly id: OutboundDataCategory;
  readonly label: string;
  readonly defaultPurpose: string;
  readonly dataSubjects: string;
}

export const OUTBOUND_DATA_CATEGORY_CATALOG: Readonly<
  Record<OutboundDataCategory, OutboundDataCategoryDefinition>
> = {
  work_contact_email: {
    id: "work_contact_email",
    label: "Work contact email",
    defaultPurpose: "Routing work back to the source system",
    dataSubjects: "Tenant users",
  },
  evidence_link_url: {
    id: "evidence_link_url",
    label: "Evidence link URL",
    defaultPurpose: "Recording evidence submitted on a closing transition",
    dataSubjects:
      "Tenant users; may include anyone the link or its page names (customers, vendors, other third parties)",
  },
  evidence_reference: {
    id: "evidence_reference",
    label: "Evidence reference",
    defaultPurpose: "Recording evidence submitted on a closing transition",
    dataSubjects: "Tenant users; may include anyone the text names",
  },
  free_text_note: {
    id: "free_text_note",
    label: "Free-text note",
    defaultPurpose: "Writing status notes back to the source system",
    dataSubjects: "Tenant users; may include anyone the text names",
  },
};

const OUTBOUND_DATA_CATEGORY_SET: ReadonlySet<string> = new Set(
  OUTBOUND_DATA_CATEGORIES,
);

export function isOutboundDataCategory(
  value: string,
): value is OutboundDataCategory {
  return OUTBOUND_DATA_CATEGORY_SET.has(value);
}

/**
 * Known personal-data fields per outbound event type (`eventType` -> field path -> category).
 * Event types with no personal-data fields map to `{}`.
 */
export const OUTBOUND_EVENT_PERSONAL_DATA_FIELDS: Readonly<
  Record<string, Readonly<Record<string, OutboundDataCategory>>>
> = {
  "work_item.created": {
    "event.assigneeMatched": "work_contact_email",
  },
  "work_item.assigned": {
    "event.assignee.email": "work_contact_email",
  },
  "work_item.transitioned": {
    "event.evidence.url": "evidence_link_url",
    "event.evidence.reference": "evidence_reference",
  },
  "work_item.sla_breached": {},
  "work_item.source_changed_after_decision": {},
  "subscription.test": {},
};

/**
 * Known personal-data fields per connector write-back output key (integration contract C8).
 */
export const CONNECTOR_WRITEBACK_PERSONAL_DATA_FIELDS: Readonly<
  Record<string, OutboundDataCategory>
> = {
  note: "free_text_note",
};

/** Deduplicated, sorted categories declared for a set of event types. */
export function categoriesForEventTypes(
  eventTypes: readonly string[],
): OutboundDataCategory[] {
  const out = new Set<OutboundDataCategory>();
  for (const eventType of eventTypes) {
    const fields = OUTBOUND_EVENT_PERSONAL_DATA_FIELDS[eventType];
    if (!fields) continue;
    for (const category of Object.values(fields)) {
      out.add(category);
    }
  }
  return [...out].sort();
}

/** Deduplicated, sorted categories declared for a set of connector output keys. */
export function categoriesForConnectorOutputs(
  outputKeys: readonly string[],
): OutboundDataCategory[] {
  const out = new Set<OutboundDataCategory>();
  for (const key of outputKeys) {
    const category = CONNECTOR_WRITEBACK_PERSONAL_DATA_FIELDS[key];
    if (category) out.add(category);
  }
  return [...out].sort();
}

/** Unique catalog data-subjects descriptions for the given categories. */
export function dataSubjectsForCategories(
  categories: readonly OutboundDataCategory[],
): string[] {
  const out = new Set<string>();
  for (const cat of categories) {
    out.add(OUTBOUND_DATA_CATEGORY_CATALOG[cat].dataSubjects);
  }
  return [...out];
}

/** Fixed catalog purpose text derived from the given categories (never caller free text). */
export function purposeForCategories(
  categories: readonly OutboundDataCategory[],
): string {
  const purposes = new Set<string>();
  for (const cat of categories) {
    purposes.add(OUTBOUND_DATA_CATEGORY_CATALOG[cat].defaultPurpose);
  }
  return [...purposes].join("; ");
}
