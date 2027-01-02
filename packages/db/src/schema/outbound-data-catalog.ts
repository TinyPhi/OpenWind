/**
 * Code-owned catalog of outbound personal-data categories (integration contract T21,
 * #1599, docs/specs/outbound-personal-data-register.md §I, R2, R3, V3).
 *
 * Single source of truth for both `apps/api` and `apps/worker` (event-subscriptions R9
 * and evidence-on-close R2 point here rather than keeping their own lists).
 */

export const OUTBOUND_DATA_CATEGORY_IDS = [
  "work_contact_email",
  "evidence_link_url",
  "evidence_reference",
  "free_text_note",
] as const;

export type OutboundDataCategoryId =
  (typeof OUTBOUND_DATA_CATEGORY_IDS)[number];

export interface OutboundDataCategoryDef {
  readonly id: OutboundDataCategoryId;
  readonly description: string;
  readonly sentIn: readonly string[];
  readonly defaultPurpose: string;
  readonly dataSubjects: string;
}

export const OUTBOUND_DATA_CATEGORIES: Readonly<
  Record<OutboundDataCategoryId, OutboundDataCategoryDef>
> = {
  work_contact_email: {
    id: "work_contact_email",
    description:
      "A work item assignee's email, and whether an email the service sent matched a person",
    sentIn: ["work_item.assigned", "work_item.created"],
    defaultPurpose: "Routing work back to the source system",
    dataSubjects: "The tenant's users",
  },
  evidence_link_url: {
    id: "evidence_link_url",
    description: "The URL given as evidence on a closing transition",
    sentIn: ["work_item.transitioned"],
    defaultPurpose: "Recording closing evidence in the source system",
    dataSubjects:
      "The tenant's users; may include anyone the link or its page names (customers, vendors, other third parties)",
  },
  evidence_reference: {
    id: "evidence_reference",
    description: "The reference string given as evidence",
    sentIn: ["work_item.transitioned"],
    defaultPurpose: "Recording closing evidence in the source system",
    dataSubjects:
      "The tenant's users; may include anyone the text names (customers, vendors, other third parties)",
  },
  free_text_note: {
    id: "free_text_note",
    description:
      "A note or free-text field written back to a source tool or sent via an outbound webhook/connector",
    sentIn: [
      "work_item.transitioned",
      "connector.write_back",
      "automation.webhook",
      "connector.outbound",
    ],
    defaultPurpose: "Syncing work-item notes back to the source system",
    dataSubjects:
      "The tenant's users; may include anyone the text names (customers, vendors, other third parties)",
  },
};

export const OUTBOUND_DATA_CATEGORY_SET: ReadonlySet<string> = new Set(
  OUTBOUND_DATA_CATEGORY_IDS,
);

/**
 * Maps each outbound event / connector-output name to its personal-data fields
 * and their catalog category (spec V3).
 */
export const OUTBOUND_PAYLOAD_FIELD_CATEGORIES: Readonly<
  Record<string, Readonly<Record<string, OutboundDataCategoryId>>>
> = {
  "work_item.assigned": {
    assigneeEmail: "work_contact_email",
  },
  "work_item.created": {
    emailMatched: "work_contact_email",
  },
  "work_item.transitioned": {
    comment: "free_text_note",
    evidenceLinkUrl: "evidence_link_url",
    evidenceReference: "evidence_reference",
  },
  "connector.write_back": {
    note: "free_text_note",
  },
  "automation.webhook": {
    note: "free_text_note",
  },
  "connector.outbound": {
    note: "free_text_note",
  },
};

export const LEGAL_BASIS_CODES = [
  "6(1)(a)",
  "6(1)(b)",
  "6(1)(c)",
  "6(1)(d)",
  "6(1)(e)",
  "6(1)(f)",
] as const;

export type LegalBasisCode = (typeof LEGAL_BASIS_CODES)[number];

export function isOutboundDataCategory(
  value: string,
): value is OutboundDataCategoryId {
  return OUTBOUND_DATA_CATEGORY_SET.has(value);
}

/**
 * Deduplicated, stable-order list of catalog categories carried by the given
 * outbound event types or connector output keys.
 */
export function categoriesForEventTypes(
  eventTypes: readonly string[],
): OutboundDataCategoryId[] {
  const seen = new Set<OutboundDataCategoryId>();
  for (const eventType of eventTypes) {
    const fields = OUTBOUND_PAYLOAD_FIELD_CATEGORIES[eventType];
    if (!fields) continue;
    for (const category of Object.values(fields)) {
      seen.add(category);
    }
  }
  return [...seen];
}

/**
 * Catalog data subjects for the given categories, deduplicated.
 */
export function dataSubjectsForCategories(
  categories: readonly OutboundDataCategoryId[],
): string[] {
  const seen = new Set<string>();
  for (const cat of categories) {
    seen.add(OUTBOUND_DATA_CATEGORIES[cat].dataSubjects);
  }
  return [...seen];
}

/**
 * Combined default purpose text from the catalog for the given categories.
 * Never accepts free text from a caller.
 */
export function purposeForCategories(
  categories: readonly OutboundDataCategoryId[],
): string {
  const seen = new Set<string>();
  for (const cat of categories) {
    seen.add(OUTBOUND_DATA_CATEGORIES[cat].defaultPurpose);
  }
  return [...seen].join("; ");
}

/**
 * Returns categories recorded on an entry that are no longer emitted by any
 * known outbound event type in the current catalog (spec R4).
 */
export function deprecatedCategoriesForEntry(
  entryCategories: readonly string[],
): string[] {
  const live = new Set<string>();
  for (const fields of Object.values(OUTBOUND_PAYLOAD_FIELD_CATEGORIES)) {
    for (const cat of Object.values(fields)) {
      live.add(cat);
    }
  }
  return entryCategories.filter((cat) => !live.has(cat));
}

/**
 * Extracts only the lowercase hostname (with non-default port if present) from
 * a URL or bare host string, stripping user-info, path, query string and fragment
 * so tokens can never be stored in `recipient_hosts` (spec §I, STRIDE).
 */
export function extractHostOnly(rawUrlOrHost: string): string {
  const trimmed = rawUrlOrHost.trim();
  if (!trimmed) {
    throw new Error("Empty endpoint URL or host");
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  if (!parsed.hostname) {
    throw new Error("Endpoint URL has no hostname");
  }
  const host = parsed.hostname.toLowerCase();
  return parsed.port ? `${host}:${parsed.port}` : host;
}
