import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  type DbOrTx,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  tenantUsers,
  OUTBOUND_DATA_CATEGORY_SET,
  dataSubjectsForCategories,
  purposeForCategories,
  deprecatedCategoriesForEntry,
  extractHostOnly,
  type OutboundDataCategoryId,
  type LegalBasisCode,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";

export type RegisterFlowKind =
  | "event_subscription"
  | "connector"
  | "automation_rule";
export type RegisterActorKind = "user" | "service";
export type RegisterRetireReason =
  | "superseded"
  | "flow_deleted"
  | "no_personal_data";
export type RegisterStatus = "active" | "retired";

export type DataRegisterErrorCode =
  | "REGISTER_CONFLICT"
  | "ENTRY_NOT_FOUND"
  | "NOTICE_NOT_FOUND"
  | "INVALID_CATEGORY"
  | "ENTRY_NOT_ACTIVE";

export class DataRegisterError extends Error {
  public readonly code: DataRegisterErrorCode;
  public readonly details?: Record<string, unknown> | undefined;

  constructor(
    code: DataRegisterErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DataRegisterError";
    this.code = code;
    this.details = details;
  }
}

export type RegisterEntryRow = typeof outboundDataRegisterEntries.$inferSelect;

export interface RegisterEntryView {
  id: string;
  tenantId: string;
  flowKind: RegisterFlowKind;
  flowId: string;
  eventSubscriptionId: string | null;
  connectorInstallationId: string | null;
  registeredServiceId: string | null;
  automationRuleId: string | null;
  recipientName: string;
  recipientHosts: string[];
  categories: string[];
  deprecatedCategories: string[];
  dataSubjects: string[];
  purpose: string;
  receiverKeepsCopy: boolean;
  legalBasis: LegalBasisCode | null;
  legalBasisRecorded: boolean;
  legalBasisNote: string | null;
  transferCountry: string | null;
  transferSafeguard: string | null;
  adminNote: string | null;
  status: RegisterStatus;
  supersedesId: string | null;
  createdBy: string;
  createdByKind: RegisterActorKind;
  createdByDisplayName: string;
  createdAt: string;
  retiredBy: string | null;
  retiredByKind: RegisterActorKind | null;
  retiredAt: string | null;
  retireReason: RegisterRetireReason | null;
}

export const REDACTED_ACTOR_MARKER = "[REDACTED]";
export const ERASED_USER_DISPLAY_NAME = "erased user";

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const direct = (err as { code?: unknown }).code;
  const nested = (err as { cause?: { code?: unknown } }).cause?.code;
  const code = direct ?? nested;
  if (code !== "23505") return false;
  const message =
    err instanceof Error
      ? `${err.message} ${err.cause instanceof Error ? err.cause.message : ""}`
      : "";
  return (
    message.includes("outbound_data_register_one_active") ||
    message.length === 0
  );
}

function validateAndNormalizeCategories(
  categories: readonly string[],
): OutboundDataCategoryId[] {
  const unique = [...new Set(categories)];
  if (unique.length === 0) {
    throw new DataRegisterError(
      "INVALID_CATEGORY",
      "At least one personal-data category is required",
    );
  }
  for (const cat of unique) {
    if (!OUTBOUND_DATA_CATEGORY_SET.has(cat)) {
      throw new DataRegisterError(
        "INVALID_CATEGORY",
        `Unknown outbound personal-data category: ${cat}`,
        { category: cat },
      );
    }
  }
  return unique as OutboundDataCategoryId[];
}

function normalizeHosts(hosts: readonly string[]): string[] {
  const normalized: string[] = [];
  for (const raw of hosts) {
    try {
      normalized.push(extractHostOnly(raw));
    } catch {
      throw new DataRegisterError(
        "INVALID_CATEGORY",
        "Recipient host must be a valid hostname or URL",
      );
    }
  }
  const unique = [...new Set(normalized)];
  if (unique.length === 0) {
    throw new DataRegisterError(
      "INVALID_CATEGORY",
      "At least one recipient host is required",
    );
  }
  return unique;
}

function displayNameForActor(
  actorId: string,
  actorKind: RegisterActorKind,
  userNames: ReadonlyMap<string, string>,
): string {
  if (actorKind === "service") return actorId;
  if (actorId === REDACTED_ACTOR_MARKER) return ERASED_USER_DISPLAY_NAME;
  return userNames.get(actorId) ?? actorId;
}

function toEntryView(
  row: RegisterEntryRow,
  userNames: ReadonlyMap<string, string>,
): RegisterEntryView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    flowKind: row.flowKind,
    flowId: row.flowId,
    eventSubscriptionId: row.eventSubscriptionId,
    connectorInstallationId: row.connectorInstallationId,
    registeredServiceId: row.registeredServiceId,
    automationRuleId: row.automationRuleId,
    recipientName: row.recipientName,
    recipientHosts: row.recipientHosts,
    categories: row.categories,
    deprecatedCategories: deprecatedCategoriesForEntry(row.categories),
    dataSubjects: row.dataSubjects,
    purpose: row.purpose,
    receiverKeepsCopy: row.receiverKeepsCopy,
    legalBasis: row.legalBasis,
    legalBasisRecorded: row.legalBasis !== null,
    legalBasisNote: row.legalBasisNote,
    transferCountry: row.transferCountry,
    transferSafeguard: row.transferSafeguard,
    adminNote: row.adminNote,
    status: row.status,
    supersedesId: row.supersedesId,
    createdBy: row.createdBy,
    createdByKind: row.createdByKind,
    createdByDisplayName: displayNameForActor(
      row.createdBy,
      row.createdByKind,
      userNames,
    ),
    createdAt: row.createdAt.toISOString(),
    retiredBy: row.retiredBy,
    retiredByKind: row.retiredByKind,
    retiredAt: row.retiredAt ? row.retiredAt.toISOString() : null,
    retireReason: row.retireReason,
  };
}

async function loadUserDisplayNames(
  tx: DbOrTx,
  tenantId: string,
  rows: readonly RegisterEntryRow[],
): Promise<Map<string, string>> {
  const userIds = [
    ...new Set(
      rows
        .filter(
          (r) =>
            r.createdByKind === "user" && r.createdBy !== REDACTED_ACTOR_MARKER,
        )
        .map((r) => r.createdBy),
    ),
  ];
  const map = new Map<string, string>();
  if (userIds.length === 0) return map;

  const users = await tx
    .select({
      userId: tenantUsers.userId,
      displayName: tenantUsers.displayName,
    })
    .from(tenantUsers)
    .where(
      and(
        eq(tenantUsers.tenantId, tenantId),
        inArray(tenantUsers.userId, userIds),
      ),
    );
  for (const u of users) {
    if (u.displayName) {
      map.set(u.userId, u.displayName);
    }
  }
  return map;
}

export interface WriteRegisterEntryInput {
  tenantId: string;
  flowKind: RegisterFlowKind;
  flowId: string;
  eventSubscriptionId?: string | null;
  connectorInstallationId?: string | null;
  registeredServiceId?: string | null;
  automationRuleId?: string | null;
  recipientName: string;
  recipientHosts: readonly string[];
  categories: readonly string[];
  actorId: string;
  actorKind: RegisterActorKind;
  legalBasis?: LegalBasisCode | null;
  legalBasisNote?: string | null;
  transferCountry?: string | null;
  transferSafeguard?: string | null;
  adminNote?: string | null;
}

/**
 * Creates the first active register entry for a flow (spec R2).
 * Must run inside the same DB transaction as the triggering flow change.
 */
export async function writeRegisterEntry(
  tx: DbOrTx,
  input: WriteRegisterEntryInput,
): Promise<RegisterEntryRow> {
  const categories = validateAndNormalizeCategories(input.categories);
  const recipientHosts = normalizeHosts(input.recipientHosts);
  const dataSubjects = dataSubjectsForCategories(categories);
  const purpose = purposeForCategories(categories);

  let created: RegisterEntryRow;
  try {
    const [row] = await tx
      .insert(outboundDataRegisterEntries)
      .values({
        tenantId: input.tenantId,
        flowKind: input.flowKind,
        flowId: input.flowId,
        eventSubscriptionId: input.eventSubscriptionId ?? null,
        connectorInstallationId: input.connectorInstallationId ?? null,
        registeredServiceId: input.registeredServiceId ?? null,
        automationRuleId: input.automationRuleId ?? null,
        recipientName: input.recipientName.trim(),
        recipientHosts,
        categories,
        dataSubjects,
        purpose,
        receiverKeepsCopy: true,
        legalBasis: input.legalBasis ?? null,
        legalBasisNote: input.legalBasisNote ?? null,
        transferCountry: input.transferCountry ?? null,
        transferSafeguard: input.transferSafeguard ?? null,
        adminNote: input.adminNote ?? null,
        status: "active",
        supersedesId: null,
        createdBy: input.actorId,
        createdByKind: input.actorKind,
      })
      .returning();
    if (!row) {
      throw new Error("Failed to insert outbound data register entry");
    }
    created = row;
  } catch (err: unknown) {
    if (isUniqueViolation(err)) {
      throw new DataRegisterError(
        "REGISTER_CONFLICT",
        "Another concurrent change already updated this flow's register entry",
      );
    }
    throw err;
  }

  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: input.actorKind === "service" ? "service" : "user",
    resourceType: "outbound_data_register",
    resourceId: created.id,
    action: "data_register.entry_written",
    metadata: {
      actorKind: input.actorKind,
      flowKind: input.flowKind,
      flowId: input.flowId,
      categories,
      supersedesId: null,
    },
  });

  return created;
}

export interface VersionRegisterEntryInput {
  tenantId: string;
  flowKind: RegisterFlowKind;
  flowId: string;
  /** Optional optimistic-concurrency guard: fails with 409 REGISTER_CONFLICT if the active row changed. */
  expectedCurrentId?: string | undefined;
  recipientName?: string | undefined;
  recipientHosts?: readonly string[] | undefined;
  categories?: readonly string[] | undefined;
  actorId: string;
  actorKind: RegisterActorKind;
  legalBasis?: LegalBasisCode | null | undefined;
  legalBasisNote?: string | null | undefined;
  transferCountry?: string | null | undefined;
  transferSafeguard?: string | null | undefined;
  adminNote?: string | null | undefined;
  eventSubscriptionId?: string | null | undefined;
  connectorInstallationId?: string | null | undefined;
  registeredServiceId?: string | null | undefined;
  automationRuleId?: string | null | undefined;
}

/**
 * Retires the flow's current active entry (`superseded`) and writes a new active
 * version pointing at it via `supersedes_id` (spec R4, R5).
 * Controller-only details carry over automatically unless explicitly overridden.
 */
export async function versionRegisterEntry(
  tx: DbOrTx,
  input: VersionRegisterEntryInput,
): Promise<RegisterEntryRow> {
  const [current] = await tx
    .select()
    .from(outboundDataRegisterEntries)
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, input.tenantId),
        eq(outboundDataRegisterEntries.flowKind, input.flowKind),
        eq(outboundDataRegisterEntries.flowId, input.flowId),
        eq(outboundDataRegisterEntries.status, "active"),
      ),
    )
    .limit(1);

  if (!current) {
    throw new DataRegisterError(
      "ENTRY_NOT_FOUND",
      "No active outbound data register entry found for this flow",
    );
  }
  if (
    input.expectedCurrentId !== undefined &&
    current.id !== input.expectedCurrentId
  ) {
    throw new DataRegisterError(
      "REGISTER_CONFLICT",
      "Another concurrent change already superseded this entry",
    );
  }

  // Drop categories no longer emitted by the catalog on the flow's next version (spec R4),
  // unless the caller supplied an explicit list or dropping would leave zero categories.
  const deprecated = new Set(deprecatedCategoriesForEntry(current.categories));
  const kept = current.categories.filter((c) => !deprecated.has(c));
  const defaultCategories = kept.length > 0 ? kept : current.categories;

  const categories = validateAndNormalizeCategories(
    input.categories ?? defaultCategories,
  );
  const recipientHosts = normalizeHosts(
    input.recipientHosts ?? current.recipientHosts,
  );
  const dataSubjects = dataSubjectsForCategories(categories);
  const purpose = purposeForCategories(categories);
  const now = new Date();

  const retired = await tx
    .update(outboundDataRegisterEntries)
    .set({
      status: "retired",
      retiredBy: input.actorId,
      retiredByKind: input.actorKind,
      retiredAt: now,
      retireReason: "superseded",
    })
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, input.tenantId),
        eq(outboundDataRegisterEntries.id, current.id),
        eq(outboundDataRegisterEntries.status, "active"),
      ),
    )
    .returning({ id: outboundDataRegisterEntries.id });

  if (retired.length === 0) {
    throw new DataRegisterError(
      "REGISTER_CONFLICT",
      "Another concurrent change already superseded this entry",
    );
  }

  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: input.actorKind === "service" ? "service" : "user",
    resourceType: "outbound_data_register",
    resourceId: current.id,
    action: "data_register.entry_retired",
    metadata: {
      actorKind: input.actorKind,
      flowKind: current.flowKind,
      flowId: current.flowId,
      categories: current.categories,
      retireReason: "superseded",
    },
  });

  let next: RegisterEntryRow;
  try {
    const [row] = await tx
      .insert(outboundDataRegisterEntries)
      .values({
        tenantId: input.tenantId,
        flowKind: current.flowKind,
        flowId: current.flowId,
        eventSubscriptionId:
          input.eventSubscriptionId !== undefined
            ? input.eventSubscriptionId
            : current.eventSubscriptionId,
        connectorInstallationId:
          input.connectorInstallationId !== undefined
            ? input.connectorInstallationId
            : current.connectorInstallationId,
        registeredServiceId:
          input.registeredServiceId !== undefined
            ? input.registeredServiceId
            : current.registeredServiceId,
        automationRuleId:
          input.automationRuleId !== undefined
            ? input.automationRuleId
            : current.automationRuleId,
        recipientName: (input.recipientName ?? current.recipientName).trim(),
        recipientHosts,
        categories,
        dataSubjects,
        purpose,
        receiverKeepsCopy: true,
        legalBasis:
          input.legalBasis !== undefined
            ? input.legalBasis
            : current.legalBasis,
        legalBasisNote:
          input.legalBasisNote !== undefined
            ? input.legalBasisNote
            : current.legalBasisNote,
        transferCountry:
          input.transferCountry !== undefined
            ? input.transferCountry
            : current.transferCountry,
        transferSafeguard:
          input.transferSafeguard !== undefined
            ? input.transferSafeguard
            : current.transferSafeguard,
        adminNote:
          input.adminNote !== undefined ? input.adminNote : current.adminNote,
        status: "active",
        supersedesId: current.id,
        createdBy: input.actorId,
        createdByKind: input.actorKind,
      })
      .returning();
    if (!row) {
      throw new Error(
        "Failed to insert versioned outbound data register entry",
      );
    }
    next = row;
  } catch (err: unknown) {
    if (isUniqueViolation(err)) {
      throw new DataRegisterError(
        "REGISTER_CONFLICT",
        "Another concurrent change already created an active entry for this flow",
      );
    }
    throw err;
  }

  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: input.actorKind === "service" ? "service" : "user",
    resourceType: "outbound_data_register",
    resourceId: next.id,
    action: "data_register.entry_written",
    metadata: {
      actorKind: input.actorKind,
      flowKind: next.flowKind,
      flowId: next.flowId,
      categories,
      supersedesId: current.id,
    },
  });

  return next;
}

export interface RetireRegisterEntryInput {
  tenantId: string;
  flowKind: RegisterFlowKind;
  flowId: string;
  actorId: string;
  actorKind: RegisterActorKind;
  reason: Exclude<RegisterRetireReason, "superseded">;
}

/**
 * Retires a flow's active entry (`flow_deleted` or `no_personal_data`) and deletes
 * all open notice markers for that flow in the same transaction (spec R3, R4).
 */
export async function retireRegisterEntry(
  tx: DbOrTx,
  input: RetireRegisterEntryInput,
): Promise<RegisterEntryRow | null> {
  const now = new Date();
  const [retired] = await tx
    .update(outboundDataRegisterEntries)
    .set({
      status: "retired",
      retiredBy: input.actorId,
      retiredByKind: input.actorKind,
      retiredAt: now,
      retireReason: input.reason,
    })
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, input.tenantId),
        eq(outboundDataRegisterEntries.flowKind, input.flowKind),
        eq(outboundDataRegisterEntries.flowId, input.flowId),
        eq(outboundDataRegisterEntries.status, "active"),
      ),
    )
    .returning();

  await tx
    .delete(outboundDataRegisterNotices)
    .where(
      and(
        eq(outboundDataRegisterNotices.tenantId, input.tenantId),
        eq(outboundDataRegisterNotices.flowKind, input.flowKind),
        eq(outboundDataRegisterNotices.flowId, input.flowId),
      ),
    );

  if (!retired) return null;

  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: input.actorKind === "service" ? "service" : "user",
    resourceType: "outbound_data_register",
    resourceId: retired.id,
    action: "data_register.entry_retired",
    metadata: {
      actorKind: input.actorKind,
      flowKind: retired.flowKind,
      flowId: retired.flowId,
      categories: retired.categories,
      retireReason: input.reason,
    },
  });

  return retired;
}

/**
 * Notice-deletion path #3 (spec §I, R3): called when a flow that never had a
 * register entry is deleted.
 */
export async function deleteNoticesForDeletedFlow(
  tx: DbOrTx,
  tenantId: string,
  flowKind: RegisterFlowKind,
  flowId: string,
): Promise<void> {
  await tx
    .delete(outboundDataRegisterNotices)
    .where(
      and(
        eq(outboundDataRegisterNotices.tenantId, tenantId),
        eq(outboundDataRegisterNotices.flowKind, flowKind),
        eq(outboundDataRegisterNotices.flowId, flowId),
      ),
    );
}

export interface UpdateEntryDetailsInput {
  tenantId: string;
  entryId: string;
  actorUserId: string;
  legalBasis?: LegalBasisCode | null | undefined;
  legalBasisNote?: string | null | undefined;
  transferCountry?: string | null | undefined;
  transferSafeguard?: string | null | undefined;
  adminNote?: string | null | undefined;
}

/**
 * Sets controller-only metadata on an active entry by writing a new version (spec R5).
 */
export async function updateEntryDetails(
  tx: DbOrTx,
  input: UpdateEntryDetailsInput,
): Promise<RegisterEntryView> {
  const [existing] = await tx
    .select()
    .from(outboundDataRegisterEntries)
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, input.tenantId),
        eq(outboundDataRegisterEntries.id, input.entryId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new DataRegisterError("ENTRY_NOT_FOUND", "Register entry not found");
  }
  if (existing.status !== "active") {
    throw new DataRegisterError(
      "ENTRY_NOT_ACTIVE",
      "Only an active register entry can be updated",
    );
  }

  const next = await versionRegisterEntry(tx, {
    tenantId: input.tenantId,
    flowKind: existing.flowKind,
    flowId: existing.flowId,
    expectedCurrentId: existing.id,
    actorId: input.actorUserId,
    actorKind: "user",
    legalBasis: input.legalBasis,
    legalBasisNote: input.legalBasisNote,
    transferCountry: input.transferCountry,
    transferSafeguard: input.transferSafeguard,
    adminNote: input.adminNote,
  });

  const userNames = await loadUserDisplayNames(tx, input.tenantId, [next]);
  return toEntryView(next, userNames);
}

export interface ListRegisterEntriesInput {
  tenantId: string;
  status?: "active" | "retired" | "all";
  flowKind?: RegisterFlowKind | undefined;
}

export async function listRegisterEntries(
  tx: DbOrTx,
  input: ListRegisterEntriesInput,
): Promise<RegisterEntryView[]> {
  const status = input.status ?? "active";
  const conditions = [eq(outboundDataRegisterEntries.tenantId, input.tenantId)];
  if (status !== "all") {
    conditions.push(eq(outboundDataRegisterEntries.status, status));
  }
  if (input.flowKind !== undefined) {
    conditions.push(eq(outboundDataRegisterEntries.flowKind, input.flowKind));
  }

  const rows = await tx
    .select()
    .from(outboundDataRegisterEntries)
    .where(and(...conditions))
    .orderBy(desc(outboundDataRegisterEntries.createdAt));

  const userNames = await loadUserDisplayNames(tx, input.tenantId, rows);
  return rows.map((row) => toEntryView(row, userNames));
}

/**
 * Loads one entry and its full `supersedes_id` chain in a single recursive CTE
 * (no N+1 round-trips; capped at 500 hops).
 */
export async function getRegisterEntryWithChain(
  tx: DbOrTx,
  tenantId: string,
  entryId: string,
): Promise<{ entry: RegisterEntryView; chain: RegisterEntryView[] } | null> {
  const rows = await tx.execute<Record<string, unknown>>(sql`
    WITH RECURSIVE chain AS (
      SELECT e.*, 0 AS depth
      FROM outbound_data_register_entries e
      WHERE e.tenant_id = ${tenantId}::uuid
        AND e.id = ${entryId}::uuid
      UNION ALL
      SELECT prev.*, c.depth + 1
      FROM outbound_data_register_entries prev
      JOIN chain c
        ON prev.tenant_id = c.tenant_id
       AND prev.id = c.supersedes_id
      WHERE c.depth < 500
    )
    SELECT * FROM chain ORDER BY depth ASC
  `);

  if (rows.length === 0) return null;

  const asNullableString = (v: unknown): string | null =>
    v !== null && v !== undefined ? String(v) : null;

  const parsed: RegisterEntryRow[] = rows.map((r) => ({
    id: String(r["id"]),
    tenantId: String(r["tenant_id"]),
    flowKind: r["flow_kind"] as RegisterFlowKind,
    flowId: String(r["flow_id"]),
    eventSubscriptionId: asNullableString(r["event_subscription_id"]),
    connectorInstallationId: asNullableString(r["connector_installation_id"]),
    registeredServiceId: asNullableString(r["registered_service_id"]),
    automationRuleId: asNullableString(r["automation_rule_id"]),
    recipientName: String(r["recipient_name"]),
    recipientHosts: r["recipient_hosts"] as string[],
    categories: r["categories"] as string[],
    dataSubjects: r["data_subjects"] as string[],
    purpose: String(r["purpose"]),
    receiverKeepsCopy: Boolean(r["receiver_keeps_copy"]),
    legalBasis: (r["legal_basis"] as LegalBasisCode | null) ?? null,
    legalBasisNote: asNullableString(r["legal_basis_note"]),
    transferCountry: asNullableString(r["transfer_country"]),
    transferSafeguard: asNullableString(r["transfer_safeguard"]),
    adminNote: asNullableString(r["admin_note"]),
    status: r["status"] as RegisterStatus,
    supersedesId: asNullableString(r["supersedes_id"]),
    createdBy: String(r["created_by"]),
    createdByKind: r["created_by_kind"] as RegisterActorKind,
    createdAt:
      r["created_at"] instanceof Date
        ? r["created_at"]
        : new Date(String(r["created_at"])),
    retiredBy: asNullableString(r["retired_by"]),
    retiredByKind: (r["retired_by_kind"] as RegisterActorKind | null) ?? null,
    retiredAt:
      r["retired_at"] === null || r["retired_at"] === undefined
        ? null
        : r["retired_at"] instanceof Date
          ? r["retired_at"]
          : new Date(String(r["retired_at"])),
    retireReason: (r["retire_reason"] as RegisterRetireReason | null) ?? null,
  }));

  const userNames = await loadUserDisplayNames(tx, tenantId, parsed);
  const views = parsed.map((row) => toEntryView(row, userNames));
  const [entry, ...rest] = views;
  if (!entry) return null;
  return { entry, chain: [entry, ...rest] };
}
