import { and, desc, eq } from "drizzle-orm";
import {
  type DbOrTx,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  OUTBOUND_PAYLOAD_FIELD_CATEGORIES,
  type OutboundDataCategoryId,
} from "@platform/db";
import {
  DataRegisterError,
  versionRegisterEntry,
  writeRegisterEntry,
  type RegisterEntryRow,
  type RegisterFlowKind,
} from "./service.js";

export interface WithheldRecord {
  category: OutboundDataCategoryId;
  count: number;
  label: string;
}

export interface CoverageCheckResult {
  payload: Record<string, unknown>;
  withheld: WithheldRecord[];
  newlyNotifiedCategories: OutboundDataCategoryId[];
}

export interface CheckPayloadCoverageInput {
  tenantId: string;
  flowKind: RegisterFlowKind;
  flowId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

/**
 * Send-time coverage check (spec R1, R3, Q-2).
 *
 * Runs before EVERY delivery attempt (not only at enqueue time).
 * Any payload field whose catalog category is not covered by the flow's current
 * active register entry is nulled out, recorded for connection health
 * (`withheld: <category>`), and emits at most one `outbound_data_register_notices`
 * marker row per `(tenant, flow, category)`.
 */
export async function checkPayloadCoverage(
  tx: DbOrTx,
  input: CheckPayloadCoverageInput,
): Promise<CoverageCheckResult> {
  const fieldMap = OUTBOUND_PAYLOAD_FIELD_CATEGORIES[input.eventType];
  if (!fieldMap) {
    return {
      payload: { ...input.payload },
      withheld: [],
      newlyNotifiedCategories: [],
    };
  }

  const [activeEntry] = await tx
    .select({ categories: outboundDataRegisterEntries.categories })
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

  const covered = new Set<string>(activeEntry?.categories ?? []);
  const sanitized: Record<string, unknown> = { ...input.payload };
  const withheldCounts = new Map<OutboundDataCategoryId, number>();
  const newlyNotifiedCategories: OutboundDataCategoryId[] = [];

  for (const [fieldName, category] of Object.entries(fieldMap)) {
    if (
      !(fieldName in sanitized) ||
      sanitized[fieldName] === null ||
      sanitized[fieldName] === undefined
    ) {
      continue;
    }
    if (covered.has(category)) continue;

    sanitized[fieldName] = null;
    withheldCounts.set(category, (withheldCounts.get(category) ?? 0) + 1);
  }

  for (const category of withheldCounts.keys()) {
    const inserted = await tx
      .insert(outboundDataRegisterNotices)
      .values({
        tenantId: input.tenantId,
        flowKind: input.flowKind,
        flowId: input.flowId,
        category,
      })
      .onConflictDoNothing({
        target: [
          outboundDataRegisterNotices.tenantId,
          outboundDataRegisterNotices.flowKind,
          outboundDataRegisterNotices.flowId,
          outboundDataRegisterNotices.category,
        ],
      })
      .returning({ id: outboundDataRegisterNotices.id });

    if (inserted.length > 0) {
      newlyNotifiedCategories.push(category);
    }
  }

  const withheld: WithheldRecord[] = [...withheldCounts.entries()].map(
    ([category, count]) => ({
      category,
      count,
      label: `withheld: ${category}`,
    }),
  );

  return {
    payload: sanitized,
    withheld,
    newlyNotifiedCategories,
  };
}

export interface OpenNoticeView {
  id: string;
  flowKind: RegisterFlowKind;
  flowId: string;
  category: string;
  notifiedAt: string;
}

export async function listOpenNotices(
  tx: DbOrTx,
  tenantId: string,
): Promise<OpenNoticeView[]> {
  const rows = await tx
    .select({
      id: outboundDataRegisterNotices.id,
      flowKind: outboundDataRegisterNotices.flowKind,
      flowId: outboundDataRegisterNotices.flowId,
      category: outboundDataRegisterNotices.category,
      notifiedAt: outboundDataRegisterNotices.notifiedAt,
    })
    .from(outboundDataRegisterNotices)
    .where(eq(outboundDataRegisterNotices.tenantId, tenantId))
    .orderBy(desc(outboundDataRegisterNotices.notifiedAt));

  return rows.map((r) => ({
    id: r.id,
    flowKind: r.flowKind,
    flowId: r.flowId,
    category: r.category,
    notifiedAt: r.notifiedAt.toISOString(),
  }));
}

export interface IncludeNoticeInput {
  tenantId: string;
  noticeId: string;
  actorUserId: string;
  /** Required only when the flow has no existing active entry (spec R3 first-entry flow). */
  flowSnapshot?:
    | {
        recipientName: string;
        recipientHosts: readonly string[];
        connectorInstallationId?: string | null;
        registeredServiceId?: string | null;
        automationRuleId?: string | null;
      }
    | undefined;
}

/**
 * Admin "include" action (spec R3, V5): atomically adds the notice's category
 * to the flow's register entry (writing a new version, or the flow's first entry
 * when none exists) and deletes that notice row in the same transaction.
 */
export async function includeNoticeCategory(
  tx: DbOrTx,
  input: IncludeNoticeInput,
): Promise<RegisterEntryRow> {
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
    throw new DataRegisterError("NOTICE_NOT_FOUND", "Notice not found");
  }

  const [activeEntry] = await tx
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

  let updatedEntry: RegisterEntryRow;
  if (activeEntry) {
    const nextCategories = activeEntry.categories.includes(notice.category)
      ? activeEntry.categories
      : [...activeEntry.categories, notice.category];

    updatedEntry = await versionRegisterEntry(tx, {
      tenantId: input.tenantId,
      flowKind: notice.flowKind,
      flowId: notice.flowId,
      expectedCurrentId: activeEntry.id,
      categories: nextCategories,
      actorId: input.actorUserId,
      actorKind: "user",
    });
  } else {
    if (!input.flowSnapshot) {
      throw new DataRegisterError(
        "ENTRY_NOT_FOUND",
        "Flow has no active register entry; recipient details must be resolved from the flow record",
      );
    }
    updatedEntry = await writeRegisterEntry(tx, {
      tenantId: input.tenantId,
      flowKind: notice.flowKind,
      flowId: notice.flowId,
      connectorInstallationId:
        input.flowSnapshot.connectorInstallationId ?? null,
      registeredServiceId: input.flowSnapshot.registeredServiceId ?? null,
      automationRuleId: input.flowSnapshot.automationRuleId ?? null,
      recipientName: input.flowSnapshot.recipientName,
      recipientHosts: input.flowSnapshot.recipientHosts,
      categories: [notice.category],
      actorId: input.actorUserId,
      actorKind: "user",
    });
  }

  const deleted = await tx
    .delete(outboundDataRegisterNotices)
    .where(
      and(
        eq(outboundDataRegisterNotices.tenantId, input.tenantId),
        eq(outboundDataRegisterNotices.id, notice.id),
      ),
    )
    .returning({ id: outboundDataRegisterNotices.id });

  if (deleted.length === 0) {
    throw new DataRegisterError(
      "REGISTER_CONFLICT",
      "Notice was already consumed by a concurrent request",
    );
  }

  return updatedEntry;
}
