/**
 * Solution-pack owner inspection and reassignment (#1540, ADR-022 Amendment 2 / ADR-017 Decision 5).
 *
 * When a solution pack's owner is deactivated, locked, or erased after apply, pack-managed
 * `schedule_rules` keep the old `created_by` (and `template.assignedTo` when the rule had neither
 * an explicit assignee nor a team). This module provides:
 * - `listStalePackOwners`: read-only report of live pack-managed schedule rules whose owner is no
 *   longer an active tenant admin in Zitadel (or was redacted by GDPR user erasure).
 * - `reassignPackOwner`: explicit platform-operator action that moves those rows to a validated
 *   active tenant admin, preserves `tenant_pack_versions.applied_by` as history, updates
 *   `row_hashes` atomically only for previously unmodified rows when `template.assignedTo` moves,
 *   and writes `pack.owner_reassigned` to both audit logs.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { writeAuditEntry } from "@platform/audit";
import { readUserRoles, readUserState } from "@platform/auth";
import {
  lockTenantPackWrites,
  db,
  recordPlatformAdminAction,
  scheduleRules,
  tenantPackVersions,
  tenants,
  tenantUsers,
  withTenantContext,
  type DbOrTx,
} from "@platform/db";
import { logger } from "@platform/logger";
import { PackApplyError, scheduleRuleContentHash } from "./apply-config.js";
import {
  assertApplicableTenant,
  assertOwnerIsTenantAdmin,
  isStillMember,
} from "./apply.js";

const REDACTED = "[REDACTED]";
const ACTIVE_USER_STATE = "USER_STATE_ACTIVE";
const TENANT_ADMIN_ROLE = "admin";
const SCHEDULE_RULE_KEY_PREFIX = "schedule_rule:";

export type StaleOwnerReason =
  | "erased"
  | "inactive"
  | "locked"
  | "not_found"
  | "not_admin";

export interface StalePackOwnerRow {
  packId: string;
  kind: "schedule_rule";
  name: string;
  ruleId: string;
  currentOwner: string;
  reason: StaleOwnerReason;
  assignedToMatchesOwner: boolean;
}

export interface ListStaleOwnersOptions {
  tenantId: string;
  packId?: string | undefined;
}

export interface StaleOwnerReport {
  tenantId: string;
  packId: string | null;
  staleRows: StalePackOwnerRow[];
}

export interface ReassignPackOwnerOptions {
  tenantId: string;
  packId: string;
  toUserId: string;
  actorSub: string;
  dryRun?: boolean | undefined;
  now?: Date | undefined;
}

export interface ReassignedRuleSummary {
  ruleId: string;
  name: string;
  fromOwner: string;
  reason: StaleOwnerReason;
  updatedAssignedTo: boolean;
  updatedHash: boolean;
}

export interface ReassignPackOwnerResult {
  tenantId: string;
  packId: string;
  toUserId: string;
  dryRun: boolean;
  reassignedCount: number;
  assignedToUpdatedCount: number;
  fromOwners: string[];
  rules: ReassignedRuleSummary[];
}

export interface ReassignInTxResult {
  reassignedCount: number;
  assignedToUpdatedCount: number;
  fromOwners: string[];
  rules: ReassignedRuleSummary[];
  nextRowHashes: Record<string, string>;
  hashesChanged: boolean;
}

/** Extracts managed schedule_rule names from `tenant_pack_versions.row_hashes`. */
export function parseManagedScheduleRuleNames(
  rowHashes: Readonly<Record<string, string>>,
): string[] {
  const names: string[] = [];
  for (const key of Object.keys(rowHashes)) {
    if (key.startsWith(SCHEDULE_RULE_KEY_PREFIX)) {
      const name = key.slice(SCHEDULE_RULE_KEY_PREFIX.length);
      if (name.length > 0) names.push(name);
    }
  }
  return names;
}

function classifyOwnerState(
  userId: string,
  rolesByUserId: ReadonlyMap<string, string[]>,
  statesByUserId: ReadonlyMap<string, string | null>,
): StaleOwnerReason | null {
  if (userId === REDACTED) return "erased";
  const roles = rolesByUserId.get(userId) ?? [];
  if (!roles.includes(TENANT_ADMIN_ROLE)) return "not_admin";
  const state = statesByUserId.get(userId) ?? null;
  if (state === ACTIVE_USER_STATE) return null;
  if (state === "USER_STATE_INACTIVE") return "inactive";
  if (state === "USER_STATE_LOCKED") return "locked";
  return "not_found";
}

interface TenantOwnerDirectory {
  rolesByUserId: ReadonlyMap<string, string[]>;
  statesByUserId: ReadonlyMap<string, string | null>;
}

/**
 * Fetches org-scoped Zitadel roles once and deduplicated user states once per unique owner id.
 * Fails closed whenever Zitadel returns an incomplete response.
 */
function classifyAssigneeState(
  userId: string,
  rolesByUserId: ReadonlyMap<string, string[]>,
  statesByUserId: ReadonlyMap<string, string | null>,
): StaleOwnerReason | null {
  if (userId === REDACTED) return "erased";
  if (!rolesByUserId.has(userId)) return "not_found";
  const state = statesByUserId.get(userId) ?? null;
  if (state === ACTIVE_USER_STATE) return null;
  if (state === "USER_STATE_INACTIVE") return "inactive";
  if (state === "USER_STATE_LOCKED") return "locked";
  return "not_found";
}

function collectOwnerAndAssigneeIds(
  rows: ReadonlyArray<{ createdBy: string; template: unknown }>,
): string[] {
  const ids: string[] = [];
  for (const r of rows) {
    ids.push(r.createdBy);
    const assignedTo = templateAssignedTo(r.template);
    if (assignedTo !== undefined) ids.push(assignedTo);
  }
  return ids;
}

async function loadTenantOwnerDirectory(
  tenantId: string,
  userIds: readonly string[],
): Promise<TenantOwnerDirectory> {
  const [tenant] = await db
    .select({ zitadelOrgId: tenants.zitadelOrgId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!tenant?.zitadelOrgId) {
    throw new PackApplyError([
      `tenant ${tenantId} has no Zitadel organisation, so pack owners cannot be verified`,
    ]);
  }
  const roles = await readUserRoles(tenant.zitadelOrgId);
  if (!roles.complete) {
    throw new PackApplyError([
      `could not read the tenant's roles from Zitadel for tenant ${tenantId}; try again`,
    ]);
  }

  const statesByUserId = new Map<string, string | null>();
  const uniqueIds = [...new Set(userIds)].filter((id) => id !== REDACTED);
  for (const userId of uniqueIds) {
    // Only query state for org members; users missing from the org are already stale.
    if (!roles.rolesByUserId.has(userId)) {
      continue;
    }
    const user = await readUserState(userId);
    if (!user.complete) {
      throw new PackApplyError([
        `could not read the state of user "${userId}" from Zitadel; try again`,
      ]);
    }
    statesByUserId.set(userId, user.state);
  }
  return { rolesByUserId: roles.rolesByUserId, statesByUserId };
}

function templateAssignedTo(template: unknown): string | undefined {
  if (!template || typeof template !== "object") return undefined;
  const value = (template as Record<string, unknown>)["assignedTo"];
  return typeof value === "string" ? value : undefined;
}

/**
 * Lists all live pack-managed `schedule_rules` whose `created_by` is no longer an active tenant
 * admin (including erased owners redacted to `[REDACTED]`).
 */
export async function listStalePackOwners(
  opts: ListStaleOwnersOptions,
): Promise<StaleOwnerReport> {
  const { tenantId, packId } = opts;
  await assertApplicableTenant(tenantId, [], "solution");

  const packRules = await withTenantContext(tenantId, async (tx) => {
    const conditions = [eq(tenantPackVersions.tenantId, tenantId)];
    if (packId) conditions.push(eq(tenantPackVersions.packId, packId));
    const versions = await tx
      .select({
        packId: tenantPackVersions.packId,
        rowHashes: tenantPackVersions.rowHashes,
      })
      .from(tenantPackVersions)
      .where(and(...conditions));
    if (packId && versions.length === 0) {
      throw new PackApplyError([
        `solution pack "${packId}" is not applied to tenant ${tenantId}`,
      ]);
    }

    const collected: Array<{
      packId: string;
      id: string;
      name: string;
      createdBy: string;
      template: unknown;
    }> = [];
    for (const v of versions) {
      const names = parseManagedScheduleRuleNames(v.rowHashes);
      if (names.length === 0) continue;
      const rows = await tx
        .select({
          id: scheduleRules.id,
          name: scheduleRules.name,
          createdBy: scheduleRules.createdBy,
          template: scheduleRules.template,
        })
        .from(scheduleRules)
        .where(
          and(
            eq(scheduleRules.tenantId, tenantId),
            inArray(scheduleRules.name, names),
            isNull(scheduleRules.deletedAt),
          ),
        );
      for (const r of rows) {
        collected.push({ packId: v.packId, ...r });
      }
    }
    return collected;
  });

  if (packRules.length === 0) {
    return { tenantId, packId: packId ?? null, staleRows: [] };
  }

  const directory = await loadTenantOwnerDirectory(
    tenantId,
    collectOwnerAndAssigneeIds(packRules),
  );

  const staleRows: StalePackOwnerRow[] = [];
  for (const r of packRules) {
    const ownerReason = classifyOwnerState(
      r.createdBy,
      directory.rolesByUserId,
      directory.statesByUserId,
    );
    const assignedTo = templateAssignedTo(r.template);
    const assigneeReason =
      assignedTo !== undefined
        ? classifyAssigneeState(
            assignedTo,
            directory.rolesByUserId,
            directory.statesByUserId,
          )
        : null;
    const reason = ownerReason ?? assigneeReason;
    if (!reason) continue;
    staleRows.push({
      packId: r.packId,
      kind: "schedule_rule",
      name: r.name,
      ruleId: r.id,
      currentOwner: r.createdBy,
      reason,
      assignedToMatchesOwner:
        assignedTo === r.createdBy || assigneeReason !== null,
    });
  }

  return { tenantId, packId: packId ?? null, staleRows };
}

/**
 * Reassigns stale-owner (or stale-assignee) pack-managed `schedule_rules` inside an existing
 * tenant transaction. Used by `reassignPackOwner`.
 */
export async function reassignStaleScheduleRulesInTx(
  tx: DbOrTx,
  input: {
    tenantId: string;
    packId: string;
    rowHashes: Readonly<Record<string, string>>;
    toUserId: string;
    actorSub: string;
    directory: TenantOwnerDirectory;
    now: Date;
    dryRun: boolean;
  },
): Promise<ReassignInTxResult> {
  const {
    tenantId,
    packId,
    rowHashes,
    toUserId,
    actorSub,
    directory,
    now,
    dryRun,
  } = input;
  const names = parseManagedScheduleRuleNames(rowHashes);
  const nextRowHashes: Record<string, string> = { ...rowHashes };
  if (names.length === 0) {
    return {
      reassignedCount: 0,
      assignedToUpdatedCount: 0,
      fromOwners: [],
      rules: [],
      nextRowHashes,
      hashesChanged: false,
    };
  }

  const liveRules = await tx
    .select({
      id: scheduleRules.id,
      name: scheduleRules.name,
      description: scheduleRules.description,
      cronExpr: scheduleRules.cronExpr,
      timezone: scheduleRules.timezone,
      entityTypeId: scheduleRules.entityTypeId,
      workflowId: scheduleRules.workflowId,
      template: scheduleRules.template,
      status: scheduleRules.status,
      catchUp: scheduleRules.catchUp,
      createdBy: scheduleRules.createdBy,
    })
    .from(scheduleRules)
    .where(
      and(
        eq(scheduleRules.tenantId, tenantId),
        inArray(scheduleRules.name, names),
        isNull(scheduleRules.deletedAt),
      ),
    )
    .for("update");

  const rules: ReassignedRuleSummary[] = [];
  const fromOwnersSet = new Set<string>();
  let assignedToUpdatedCount = 0;
  let hashesChanged = false;

  for (const row of liveRules) {
    const ownerReason =
      row.createdBy === toUserId
        ? null
        : classifyOwnerState(
            row.createdBy,
            directory.rolesByUserId,
            directory.statesByUserId,
          );
    const assignedTo = templateAssignedTo(row.template);
    const assigneeReason =
      assignedTo === undefined || assignedTo === toUserId
        ? null
        : classifyAssigneeState(
            assignedTo,
            directory.rolesByUserId,
            directory.statesByUserId,
          );
    // Move template.assignedTo when it matches the old owner OR when it is itself stale (e.g.
    // after user erasure redacted created_by to "[REDACTED]" while leaving the old sub in template).
    const shouldUpdateAssignedTo =
      assignedTo !== undefined &&
      assignedTo !== toUserId &&
      ((ownerReason !== null && assignedTo === row.createdBy) ||
        assigneeReason !== null);
    const shouldUpdateCreatedBy = ownerReason !== null;
    if (!shouldUpdateCreatedBy && !shouldUpdateAssignedTo) continue;

    const reason = (ownerReason ?? assigneeReason) as StaleOwnerReason;
    const hashKey = `${SCHEDULE_RULE_KEY_PREFIX}${row.name}`;
    const expectedHash = rowHashes[hashKey];
    const currentHash = scheduleRuleContentHash(row);
    const matchesStoredHash =
      expectedHash !== undefined && currentHash === expectedHash;

    const nextTemplate = shouldUpdateAssignedTo
      ? { ...(row.template as Record<string, unknown>), assignedTo: toUserId }
      : row.template;

    let updatedHash = false;
    if (shouldUpdateAssignedTo && matchesStoredHash) {
      nextRowHashes[hashKey] = scheduleRuleContentHash({
        ...row,
        template: nextTemplate,
      });
      updatedHash = true;
      hashesChanged = true;
    }

    if (!dryRun) {
      await tx
        .update(scheduleRules)
        .set({
          ...(shouldUpdateCreatedBy ? { createdBy: toUserId } : {}),
          ...(shouldUpdateAssignedTo ? { template: nextTemplate } : {}),
          updatedAt: now,
        })
        .where(
          and(
            eq(scheduleRules.tenantId, tenantId),
            eq(scheduleRules.id, row.id),
          ),
        );
    }

    if (shouldUpdateAssignedTo) assignedToUpdatedCount++;
    if (shouldUpdateCreatedBy) fromOwnersSet.add(row.createdBy);
    if (shouldUpdateAssignedTo) {
      fromOwnersSet.add(assignedTo);
    }
    rules.push({
      ruleId: row.id,
      name: row.name,
      fromOwner: shouldUpdateCreatedBy
        ? row.createdBy
        : (assignedTo ?? row.createdBy),
      reason,
      updatedAssignedTo: shouldUpdateAssignedTo,
      updatedHash,
    });
  }

  const fromOwners = [...fromOwnersSet].sort();
  if (!dryRun && rules.length > 0) {
    if (hashesChanged) {
      await tx
        .update(tenantPackVersions)
        .set({ rowHashes: nextRowHashes })
        .where(
          and(
            eq(tenantPackVersions.tenantId, tenantId),
            eq(tenantPackVersions.packId, packId),
          ),
        );
    }

    await writeAuditEntry(tx, {
      tenantId,
      actorId: actorSub,
      actorType: "system",
      resourceType: "solution_pack",
      resourceId: tenantId,
      action: "pack.owner_reassigned",
      metadata: {
        packId,
        fromOwners,
        toOwner: toUserId,
        operatorActorSub: actorSub,
        rowCount: rules.length,
        assignedToUpdatedCount,
        ruleIds: rules.map((r) => r.ruleId),
      },
    });
  }

  return {
    reassignedCount: rules.length,
    assignedToUpdatedCount,
    fromOwners,
    rules,
    nextRowHashes,
    hashesChanged,
  };
}

class DryRunReassignRollback extends Error {
  readonly result: ReassignInTxResult;
  constructor(result: ReassignInTxResult) {
    super("dry-run reassign rollback");
    this.name = "DryRunReassignRollback";
    this.result = result;
  }
}

/**
 * Reassigns stale-owner pack-managed `schedule_rules` for one `(tenantId, packId)` to an explicit
 * active tenant admin. Never chooses a fallback owner and never mutates `applied_by`.
 */
export async function reassignPackOwner(
  opts: ReassignPackOwnerOptions,
): Promise<ReassignPackOwnerResult> {
  const { tenantId, packId } = opts;
  const dryRun = opts.dryRun ?? false;
  const now = opts.now ?? new Date();
  const toUserId = opts.toUserId.trim();
  if (!toUserId) {
    throw new PackApplyError([
      "reassign-owner requires an explicit tenant admin --to <userId>",
    ]);
  }
  const actorSub = opts.actorSub.trim();
  if (!actorSub) {
    throw new PackApplyError([
      "reassign-owner requires an explicit platform operator --actor <sub/email>",
    ]);
  }

  await assertApplicableTenant(tenantId, [], "solution");

  // Confirm the target user is a member of this tenant and read current candidate owners.
  const precheck = await withTenantContext(tenantId, async (tx) => {
    const [member] = await tx
      .select({ userId: tenantUsers.userId })
      .from(tenantUsers)
      .where(
        and(
          eq(tenantUsers.tenantId, tenantId),
          eq(tenantUsers.userId, toUserId),
        ),
      )
      .limit(1);
    if (!member) {
      throw new PackApplyError([
        `target owner "${toUserId}" is not a member of tenant ${tenantId}`,
      ]);
    }
    const [version] = await tx
      .select({ rowHashes: tenantPackVersions.rowHashes })
      .from(tenantPackVersions)
      .where(
        and(
          eq(tenantPackVersions.tenantId, tenantId),
          eq(tenantPackVersions.packId, packId),
        ),
      )
      .limit(1);
    if (!version) {
      throw new PackApplyError([
        `solution pack "${packId}" is not applied to tenant ${tenantId}`,
      ]);
    }
    const names = parseManagedScheduleRuleNames(version.rowHashes);
    const owners =
      names.length === 0
        ? []
        : await tx
            .select({
              createdBy: scheduleRules.createdBy,
              template: scheduleRules.template,
            })
            .from(scheduleRules)
            .where(
              and(
                eq(scheduleRules.tenantId, tenantId),
                inArray(scheduleRules.name, names),
                isNull(scheduleRules.deletedAt),
              ),
            );
    return {
      rowHashes: version.rowHashes,
      ownerIds: collectOwnerAndAssigneeIds(owners),
    };
  });

  // Zitadel state is read before acquiring pg_advisory_xact_lock below so the DB lock is never
  // held across external HTTP calls. A state change in that narrow window is acceptable for a
  // manual operator tool; re-running the command picks it up.
  await assertOwnerIsTenantAdmin(tenantId, toUserId);
  const directory = await loadTenantOwnerDirectory(tenantId, precheck.ownerIds);

  let txResult: ReassignInTxResult;
  try {
    txResult = await withTenantContext(tenantId, async (tx) => {
      // Serializes with demo:apply, demo:reassign-owner and user erasure for this tenant.
      await lockTenantPackWrites(tx, tenantId);
      if (!(await isStillMember(tx, tenantId, toUserId))) {
        throw new PackApplyError([
          `target owner "${toUserId}" is no longer a member of tenant ${tenantId}`,
        ]);
      }
      const [stillReal] = await tx
        .select({ isSandbox: tenants.isSandbox })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!stillReal || stillReal.isSandbox) {
        throw new PackApplyError([
          "tenant is a sandbox — pack owner reassignment only applies to real tenants",
        ]);
      }
      const [currentVersion] = await tx
        .select({ rowHashes: tenantPackVersions.rowHashes })
        .from(tenantPackVersions)
        .where(
          and(
            eq(tenantPackVersions.tenantId, tenantId),
            eq(tenantPackVersions.packId, packId),
          ),
        )
        .limit(1);
      if (!currentVersion) {
        throw new PackApplyError([
          `solution pack "${packId}" is not applied to tenant ${tenantId}`,
        ]);
      }
      const res = await reassignStaleScheduleRulesInTx(tx, {
        tenantId,
        packId,
        rowHashes: currentVersion.rowHashes,
        toUserId,
        actorSub,
        directory,
        now,
        dryRun,
      });
      if (dryRun) {
        throw new DryRunReassignRollback(res);
      }
      return res;
    });
  } catch (err) {
    if (!(err instanceof DryRunReassignRollback)) throw err;
    txResult = err.result;
  }

  if (!dryRun && txResult.reassignedCount > 0) {
    try {
      await recordPlatformAdminAction({
        actorSub,
        action: "pack.owner_reassigned",
        targetTenantId: tenantId,
        metadata: {
          packId,
          fromOwners: txResult.fromOwners,
          toOwner: toUserId,
          rowCount: txResult.reassignedCount,
          assignedToUpdatedCount: txResult.assignedToUpdatedCount,
        },
      });
    } catch (err) {
      logger.error(
        {
          err,
          tenantId,
          packId,
          toUserId,
          rowCount: txResult.reassignedCount,
        },
        "solution pack owner reassigned, but failed to record platform admin audit action",
      );
      throw err;
    }
    logger.info(
      {
        tenantId,
        packId,
        toUserId,
        rowCount: txResult.reassignedCount,
        assignedToUpdatedCount: txResult.assignedToUpdatedCount,
      },
      "solution pack owner reassigned",
    );
  }

  return {
    tenantId,
    packId,
    toUserId,
    dryRun,
    reassignedCount: txResult.reassignedCount,
    assignedToUpdatedCount: txResult.assignedToUpdatedCount,
    fromOwners: txResult.fromOwners,
    rules: txResult.rules,
  };
}
