import { and, desc, eq, inArray } from "drizzle-orm";
import {
  type DbOrTx,
  isRegisterConflictViolation,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import {
  type OutboundDataCategory,
  dataSubjectsForCategories,
  purposeForCategories,
} from "@platform/connector-sdk";

export type RegisterFlowKind = "event_subscription" | "connector";
export type RegisterActorKind = "user" | "service";
export type RegisterRetireReason =
  | "superseded"
  | "flow_deleted"
  | "no_personal_data";
export type LegalBasis =
  | "consent"
  | "contract"
  | "legal_obligation"
  | "vital_interests"
  | "public_task"
  | "legitimate_interests";

export type RegisterEntryRow = typeof outboundDataRegisterEntries.$inferSelect;
export type RegisterNoticeRow = typeof outboundDataRegisterNotices.$inferSelect;

export interface RegisterControllerDetails {
  legalBasis?: LegalBasis | null | undefined;
  legalBasisNote?: string | null | undefined;
  transferCountry?: string | null | undefined;
  transferSafeguard?: string | null | undefined;
  adminNote?: string | null | undefined;
}

export interface RegisterActor {
  id: string;
  kind: RegisterActorKind;
}

export class RegisterConflictError extends Error {
  readonly code = "REGISTER_CONFLICT";
  constructor(message = "Concurrent update to outbound data register entry") {
    super(message);
    this.name = "RegisterConflictError";
  }
}

export class RegisterNotFoundError extends Error {
  readonly code = "REGISTER_ENTRY_NOT_FOUND";
  constructor(message = "Outbound data register entry not found") {
    super(message);
    this.name = "RegisterNotFoundError";
  }
}

export class RegisterEntryRetiredError extends Error {
  readonly code = "REGISTER_ENTRY_NOT_ACTIVE";
  constructor(
    message = "Only the active version of a flow can be updated with new details",
  ) {
    super(message);
    this.name = "RegisterEntryRetiredError";
  }
}

/**
 * Strips scheme, path, query string, fragment, and user-info so only the host
 * is ever stored in the register or exported (spec §I: tokens often ride in URL query strings).
 */
export function extractRecipientHost(rawUrlOrHost: string): string {
  const trimmed = rawUrlOrHost.trim();
  if (!trimmed) {
    throw new Error("Recipient host must not be empty");
  }
  try {
    const parsed = new URL(
      trimmed.includes("://") ? trimmed : `https://${trimmed}`,
    );
    return parsed.hostname.toLowerCase();
  } catch {
    throw new Error(`Invalid recipient host: ${trimmed}`);
  }
}

export function normalizeRecipientHosts(hosts: readonly string[]): string[] {
  const out = [...new Set(hosts.map(extractRecipientHost))];
  if (out.length === 0) {
    throw new Error("At least one recipient host is required");
  }
  return out;
}

export interface WriteRegisterVersionInput {
  tenantId: string;
  flowKind: RegisterFlowKind;
  flowId: string;
  connectorInstallationId?: string | null | undefined;
  registeredServiceId?: string | null | undefined;
  recipientName: string;
  recipientHosts: readonly string[];
  categories: readonly OutboundDataCategory[];
  actor: RegisterActor;
  details?: RegisterControllerDetails | undefined;
}

/**
 * Writes a new active register version for a flow, retiring any existing active version
 * with reason `superseded` and carrying forward controller details unless overridden.
 * Always called inside the caller's transaction so the change is atomic (spec R2, R4).
 */
export async function writeRegisterVersion(
  tx: DbOrTx,
  input: WriteRegisterVersionInput,
): Promise<{ entry: RegisterEntryRow; retired: RegisterEntryRow | null }> {
  const categories = [...new Set(input.categories)].sort();
  if (categories.length === 0) {
    throw new Error(
      "Cannot write a register entry with zero personal-data categories",
    );
  }
  const recipientHosts = normalizeRecipientHosts(input.recipientHosts);
  const purpose = purposeForCategories(categories);
  const dataSubjects = dataSubjectsForCategories(categories);
  const now = new Date();

  const [previous] = await tx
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

  let retired: RegisterEntryRow | null = null;
  if (previous) {
    const [updated] = await tx
      .update(outboundDataRegisterEntries)
      .set({
        status: "retired",
        retiredBy: input.actor.id,
        retiredByKind: input.actor.kind,
        retiredAt: now,
        retireReason: "superseded",
      })
      .where(
        and(
          eq(outboundDataRegisterEntries.tenantId, input.tenantId),
          eq(outboundDataRegisterEntries.id, previous.id),
          eq(outboundDataRegisterEntries.status, "active"),
        ),
      )
      .returning();

    if (!updated) {
      throw new RegisterConflictError();
    }
    retired = updated;

    await writeAuditEntry(tx, {
      tenantId: input.tenantId,
      actorId: input.actor.id,
      actorType: input.actor.kind === "service" ? "service" : "user",
      resourceType: "outbound_data_register",
      resourceId: retired.id,
      action: "data_register.entry_retired",
      metadata: {
        actorKind: input.actor.kind,
        flowKind: input.flowKind,
        flowId: input.flowId,
        categories: retired.categories,
        retireReason: "superseded",
      },
    });
  }

  const legalBasis =
    input.details?.legalBasis !== undefined
      ? input.details.legalBasis
      : (previous?.legalBasis ?? null);
  const legalBasisNote =
    input.details?.legalBasisNote !== undefined
      ? input.details.legalBasisNote
      : (previous?.legalBasisNote ?? null);
  const transferCountry =
    input.details?.transferCountry !== undefined
      ? input.details.transferCountry
      : (previous?.transferCountry ?? null);
  const transferSafeguard =
    input.details?.transferSafeguard !== undefined
      ? input.details.transferSafeguard
      : (previous?.transferSafeguard ?? null);
  const adminNote =
    input.details?.adminNote !== undefined
      ? input.details.adminNote
      : (previous?.adminNote ?? null);

  let inserted: RegisterEntryRow | undefined;
  try {
    [inserted] = await tx
      .insert(outboundDataRegisterEntries)
      .values({
        tenantId: input.tenantId,
        flowKind: input.flowKind,
        flowId: input.flowId,
        connectorInstallationId:
          input.flowKind === "connector"
            ? (input.connectorInstallationId ??
              previous?.connectorInstallationId ??
              null)
            : null,
        registeredServiceId:
          input.registeredServiceId ?? previous?.registeredServiceId ?? null,
        recipientName: input.recipientName,
        recipientHosts,
        categories,
        dataSubjects,
        purpose,
        receiverKeepsCopy: true,
        legalBasis,
        legalBasisNote,
        transferCountry,
        transferSafeguard,
        adminNote,
        status: "active",
        supersedesId: previous?.id ?? null,
        createdBy: input.actor.id,
        createdByKind: input.actor.kind,
      })
      .returning();
  } catch (err) {
    if (isRegisterConflictViolation(err)) {
      throw new RegisterConflictError();
    }
    throw err;
  }

  if (!inserted) {
    throw new Error("Failed to insert outbound data register entry");
  }

  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actor.id,
    actorType: input.actor.kind === "service" ? "service" : "user",
    resourceType: "outbound_data_register",
    resourceId: inserted.id,
    action: "data_register.entry_written",
    metadata: {
      actorKind: input.actor.kind,
      flowKind: input.flowKind,
      flowId: input.flowId,
      categories: inserted.categories,
      supersedesId: inserted.supersedesId,
    },
  });

  return { entry: inserted, retired };
}

/**
 * Retires the active register entry for a flow (e.g. flow deleted or no longer carries
 * personal data) and removes any open notice markers for that flow (spec R3, R4).
 */
export async function retireRegisterEntry(
  tx: DbOrTx,
  input: {
    tenantId: string;
    flowKind: RegisterFlowKind;
    flowId: string;
    reason: Exclude<RegisterRetireReason, "superseded">;
    actor: RegisterActor;
  },
): Promise<RegisterEntryRow | null> {
  const [retired] = await tx
    .update(outboundDataRegisterEntries)
    .set({
      status: "retired",
      retiredBy: input.actor.id,
      retiredByKind: input.actor.kind,
      retiredAt: new Date(),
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

  if (!retired) {
    return null;
  }

  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actor.id,
    actorType: input.actor.kind === "service" ? "service" : "user",
    resourceType: "outbound_data_register",
    resourceId: retired.id,
    action: "data_register.entry_retired",
    metadata: {
      actorKind: input.actor.kind,
      flowKind: input.flowKind,
      flowId: input.flowId,
      categories: retired.categories,
      retireReason: input.reason,
    },
  });

  return retired;
}

/**
 * Deletes open notice markers when a flow with no register entry is deleted (spec R3).
 */
export async function deleteRegisterNoticesForFlow(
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

/**
 * Updates controller-only details on an active entry by writing a new version (spec R5).
 */
export async function updateRegisterEntryDetails(
  tx: DbOrTx,
  input: {
    tenantId: string;
    entryId: string;
    actor: RegisterActor;
    details: RegisterControllerDetails;
  },
): Promise<{ entry: RegisterEntryRow; retired: RegisterEntryRow | null }> {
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
    throw new RegisterNotFoundError();
  }
  if (existing.status !== "active") {
    throw new RegisterEntryRetiredError();
  }

  return writeRegisterVersion(tx, {
    tenantId: input.tenantId,
    flowKind: existing.flowKind as RegisterFlowKind,
    flowId: existing.flowId,
    connectorInstallationId: existing.connectorInstallationId,
    registeredServiceId: existing.registeredServiceId,
    recipientName: existing.recipientName,
    recipientHosts: existing.recipientHosts,
    categories: existing.categories as OutboundDataCategory[],
    actor: input.actor,
    details: input.details,
  });
}

/**
 * Pure send-time coverage check (spec R1, RG5).
 * Redacts (sets to `null`) any field whose category is not covered by the flow's active
 * entry categories, returning the filtered payload and withheld categories.
 */
export function filterPayloadByRegisterCoverage(
  payload: Record<string, unknown>,
  fieldCategories: Readonly<Record<string, OutboundDataCategory>>,
  coveredCategories: readonly string[] | null,
): {
  payload: Record<string, unknown>;
  withheldCategories: OutboundDataCategory[];
} {
  const covered = new Set(coveredCategories ?? []);
  const withheld = new Set<OutboundDataCategory>();
  const cloned = structuredClone(payload);

  for (const [path, category] of Object.entries(fieldCategories)) {
    if (covered.has(category)) continue;
    if (nullOutPathIfPresent(cloned, path)) {
      withheld.add(category);
    }
  }

  return {
    payload: cloned,
    withheldCategories: [...withheld].sort(),
  };
}

function nullOutPathIfPresent(
  obj: Record<string, unknown>,
  dottedPath: string,
): boolean {
  const parts = dottedPath.split(".");
  let current: unknown = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (
      key === undefined ||
      typeof current !== "object" ||
      current === null ||
      !(key in current)
    ) {
      return false;
    }
    current = (current as Record<string, unknown>)[key];
  }
  const leaf = parts[parts.length - 1];
  if (
    leaf === undefined ||
    typeof current !== "object" ||
    current === null ||
    !(leaf in current)
  ) {
    return false;
  }
  const record = current as Record<string, unknown>;
  if (record[leaf] === null || record[leaf] === undefined) {
    return false;
  }
  record[leaf] = null;
  return true;
}

/**
 * Records one-time "new data available" notice markers for uncovered categories on a flow
 * (spec R3, RG5). Returns only the categories that were newly inserted (not yet notified).
 */
export async function recordRegisterNotices(
  tx: DbOrTx,
  input: {
    tenantId: string;
    flowKind: RegisterFlowKind;
    flowId: string;
    categories: readonly OutboundDataCategory[];
  },
): Promise<OutboundDataCategory[]> {
  const unique = [...new Set(input.categories)].sort();
  if (unique.length === 0) return [];

  const inserted = await tx
    .insert(outboundDataRegisterNotices)
    .values(
      unique.map((category) => ({
        tenantId: input.tenantId,
        flowKind: input.flowKind,
        flowId: input.flowId,
        category,
      })),
    )
    .onConflictDoNothing()
    .returning({ category: outboundDataRegisterNotices.category });

  return inserted.map((r) => r.category as OutboundDataCategory);
}

/**
 * Consumes a notice marker by writing a new version (or first entry) that includes the
 * notice's category, deleting the notice in the same transaction (spec R3, RG5).
 */
export async function includeRegisterNotice(
  tx: DbOrTx,
  input: {
    tenantId: string;
    noticeId: string;
    actor: RegisterActor;
    fallbackRecipient?: {
      recipientName: string;
      recipientHosts: readonly string[];
      connectorInstallationId?: string | null;
      registeredServiceId?: string | null;
    };
  },
): Promise<{ entry: RegisterEntryRow; retired: RegisterEntryRow | null }> {
  const [notice] = await tx
    .select()
    .from(outboundDataRegisterNotices)
    .where(
      and(
        eq(outboundDataRegisterNotices.tenantId, input.tenantId),
        eq(outboundDataRegisterNotices.id, input.noticeId),
      ),
    )
    .limit(1);

  if (!notice) {
    throw new RegisterNotFoundError("Outbound data register notice not found");
  }

  const [active] = await tx
    .select()
    .from(outboundDataRegisterEntries)
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, input.tenantId),
        eq(outboundDataRegisterEntries.flowKind, notice.flowKind),
        eq(outboundDataRegisterEntries.flowId, notice.flowId),
        eq(outboundDataRegisterEntries.status, "active"),
      ),
    )
    .limit(1);

  const recipientName =
    active?.recipientName ?? input.fallbackRecipient?.recipientName;
  const recipientHosts =
    active?.recipientHosts ?? input.fallbackRecipient?.recipientHosts;
  if (!recipientName || !recipientHosts || recipientHosts.length === 0) {
    throw new RegisterNotFoundError(
      "Flow no longer exists to create a register entry",
    );
  }

  const nextCategories = [
    ...new Set([
      ...((active?.categories ?? []) as OutboundDataCategory[]),
      notice.category as OutboundDataCategory,
    ]),
  ];

  const written = await writeRegisterVersion(tx, {
    tenantId: input.tenantId,
    flowKind: notice.flowKind as RegisterFlowKind,
    flowId: notice.flowId,
    connectorInstallationId:
      active?.connectorInstallationId ??
      input.fallbackRecipient?.connectorInstallationId ??
      null,
    registeredServiceId:
      active?.registeredServiceId ??
      input.fallbackRecipient?.registeredServiceId ??
      null,
    recipientName,
    recipientHosts,
    categories: nextCategories,
    actor: input.actor,
  });

  await tx
    .delete(outboundDataRegisterNotices)
    .where(
      and(
        eq(outboundDataRegisterNotices.tenantId, input.tenantId),
        eq(outboundDataRegisterNotices.id, notice.id),
      ),
    );

  return written;
}

/**
 * Lists register entries for a tenant with optional status and flow-kind filters.
 */
export async function listRegisterEntries(
  tx: DbOrTx,
  input: {
    tenantId: string;
    status?: "active" | "retired" | "all" | undefined;
    flowKind?: RegisterFlowKind | undefined;
  },
): Promise<RegisterEntryRow[]> {
  const conditions = [eq(outboundDataRegisterEntries.tenantId, input.tenantId)];
  const status = input.status ?? "active";
  if (status !== "all") {
    conditions.push(eq(outboundDataRegisterEntries.status, status));
  }
  if (input.flowKind) {
    conditions.push(eq(outboundDataRegisterEntries.flowKind, input.flowKind));
  }
  return tx
    .select()
    .from(outboundDataRegisterEntries)
    .where(and(...conditions))
    .orderBy(desc(outboundDataRegisterEntries.createdAt));
}

/**
 * Loads one entry and its full `supersedes_id` ancestor chain within the same tenant.
 */
export async function getRegisterEntryWithChain(
  tx: DbOrTx,
  tenantId: string,
  entryId: string,
): Promise<{ entry: RegisterEntryRow; chain: RegisterEntryRow[] } | null> {
  const [entry] = await tx
    .select()
    .from(outboundDataRegisterEntries)
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, tenantId),
        eq(outboundDataRegisterEntries.id, entryId),
      ),
    )
    .limit(1);

  if (!entry) return null;

  const chain: RegisterEntryRow[] = [entry];
  let cursorId = entry.supersedesId;
  const seen = new Set<string>([entry.id]);

  while (cursorId && !seen.has(cursorId)) {
    seen.add(cursorId);
    const [prev] = await tx
      .select()
      .from(outboundDataRegisterEntries)
      .where(
        and(
          eq(outboundDataRegisterEntries.tenantId, tenantId),
          eq(outboundDataRegisterEntries.id, cursorId),
        ),
      )
      .limit(1);
    if (!prev) break;
    chain.push(prev);
    cursorId = prev.supersedesId;
  }

  return { entry, chain };
}

/**
 * Lists open notices for a tenant, enriched with the active entry's recipient name when present.
 */
export async function listRegisterNotices(
  tx: DbOrTx,
  tenantId: string,
): Promise<Array<RegisterNoticeRow & { recipientName: string | null }>> {
  const notices = await tx
    .select()
    .from(outboundDataRegisterNotices)
    .where(eq(outboundDataRegisterNotices.tenantId, tenantId))
    .orderBy(desc(outboundDataRegisterNotices.notifiedAt));

  if (notices.length === 0) return [];

  const flowIds = [...new Set(notices.map((n) => n.flowId))];
  const entries = await tx
    .select({
      flowKind: outboundDataRegisterEntries.flowKind,
      flowId: outboundDataRegisterEntries.flowId,
      recipientName: outboundDataRegisterEntries.recipientName,
    })
    .from(outboundDataRegisterEntries)
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, tenantId),
        eq(outboundDataRegisterEntries.status, "active"),
        inArray(outboundDataRegisterEntries.flowId, flowIds),
      ),
    );

  const nameByFlow = new Map<string, string>();
  for (const e of entries) {
    nameByFlow.set(`${e.flowKind}:${e.flowId}`, e.recipientName);
  }

  return notices.map((n) => ({
    ...n,
    recipientName: nameByFlow.get(`${n.flowKind}:${n.flowId}`) ?? null,
  }));
}

// A cell starting with one of these is run as a formula by Excel/Sheets (CSV injection).
// Mirrors apps/admin-ui/src/pages/platform-admin/sandbox-handover-csv.ts.
const FORMULA_TRIGGERS = ["=", "+", "-", "@", "\t", "\r"];

export function neutraliseCsvCell(raw: string): string {
  const safe = FORMULA_TRIGGERS.some((c) => raw.startsWith(c))
    ? `'${raw}`
    : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const REGISTER_CSV_HEADERS = [
  "entryId",
  "flowKind",
  "flowId",
  "recipientName",
  "recipientHosts",
  "categories",
  "purpose",
  "dataSubjects",
  "receiverKeepsCopy",
  "legalBasis",
  "legalBasisNote",
  "transferCountry",
  "transferSafeguard",
  "adminNote",
  "status",
  "createdAt",
  "createdBy",
  "retiredAt",
  "retireReason",
  "supersedesId",
] as const;

export function buildRegisterExportCsv(
  entries: readonly RegisterEntryRow[],
): string {
  const lines = [
    REGISTER_CSV_HEADERS.join(","),
    ...entries.map((e) => {
      const createdBy =
        e.createdBy === "[REDACTED]" ? "erased user" : e.createdBy;
      const cells = [
        e.id,
        e.flowKind,
        e.flowId,
        e.recipientName,
        e.recipientHosts.join("; "),
        e.categories.join("; "),
        e.purpose,
        e.dataSubjects.join("; "),
        String(e.receiverKeepsCopy),
        e.legalBasis ?? "",
        e.legalBasisNote ?? "",
        e.transferCountry ?? "",
        e.transferSafeguard ?? "",
        e.adminNote ?? "",
        e.status,
        e.createdAt.toISOString(),
        createdBy,
        e.retiredAt ? e.retiredAt.toISOString() : "",
        e.retireReason ?? "",
        e.supersedesId ?? "",
      ];
      return cells.map(neutraliseCsvCell).join(",");
    }),
  ];
  return "\uFEFF" + lines.join("\r\n");
}
