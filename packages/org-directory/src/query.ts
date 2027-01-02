import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import {
  withTenantContext,
  orgEmployees,
  orgDirectorySyncRuns,
  tenantUsers,
  type DbOrTx,
} from "@platform/db";
import type { OrgNode, OrgTree, SyncStatus } from "./types.js";

/**
 * docs/specs/org-directory.md T6 -- the query API. Reads org_employees /
 * org_directory_sync_runs only; never calls out to an auth provider (that's
 * sync.ts's job, via OrgSourceImporter). Consumers needing manager-chain
 * traversal for workflow/automation routing (approvals, escalation) go
 * through getChainToRoot / getReportsByLevel rather than walking parentId
 * themselves.
 */

export interface EmployeeRow {
  id: string;
  userId: string | null;
  parentId: string | null;
  name: string;
  title: string;
  department: string;
  email: string;
  isRoot: boolean;
}

function toNode(row: EmployeeRow): OrgNode {
  return {
    userId: row.userId ?? row.id,
    parentId: row.parentId,
    name: row.name,
    title: row.title,
    department: row.department,
    email: row.email,
    isRoot: row.isRoot,
  };
}

async function fetchAllRows(tenantId: string): Promise<EmployeeRow[]> {
  return withTenantContext(tenantId, (tx) =>
    tx
      .select({
        id: orgEmployees.id,
        userId: orgEmployees.userId,
        parentId: orgEmployees.parentId,
        name: orgEmployees.name,
        title: orgEmployees.title,
        department: orgEmployees.department,
        email: orgEmployees.email,
        isRoot: orgEmployees.isRoot,
      })
      .from(orgEmployees)
      .where(eq(orgEmployees.tenantId, tenantId)),
  );
}

// Exported for unit testing; the DB read stays in getOrgTree.
export function buildOrgTreeFromRows(rows: EmployeeRow[]): OrgTree | null {
  const rootRow = rows.find((r) => r.isRoot);
  if (!rootRow) return null;

  // Parents are keyed by the same identifier a node exposes as `userId` (its auth-provider
  // id, or the row id for the synthetic root) -- not the row's surrogate id -- so the UI can
  // find a node's children with `node.userId`.
  const keyByRowId = new Map(rows.map((r) => [r.id, r.userId ?? r.id]));

  const nodesByParentId: Record<string, OrgNode[]> = {};
  for (const row of rows) {
    if (row.isRoot) continue;
    const parentKey = row.parentId
      ? (keyByRowId.get(row.parentId) ?? row.parentId)
      : "";
    const bucket = nodesByParentId[parentKey] ?? [];
    bucket.push({ ...toNode(row), parentId: parentKey || null });
    nodesByParentId[parentKey] = bucket;
  }

  return { root: toNode(rootRow), nodesByParentId };
}

export async function getOrgTree(tenantId: string): Promise<OrgTree | null> {
  return buildOrgTreeFromRows(await fetchAllRows(tenantId));
}

/**
 * Cheap dashboard capability probe. Having any descendant implies having a direct report, so
 * two indexed existence lookups answer the question without loading the tenant's whole tree.
 * Invalid non-root rows without an auth-provider user id do not count as reports.
 */
export async function hasDirectReports(
  tenantId: string,
  userId: string,
): Promise<boolean> {
  return withTenantContext(tenantId, async (tx) => {
    const [manager] = await tx
      .select({ id: orgEmployees.id })
      .from(orgEmployees)
      .where(
        and(
          eq(orgEmployees.tenantId, tenantId),
          eq(orgEmployees.userId, userId),
        ),
      )
      .limit(1);
    if (!manager) return false;

    const [report] = await tx
      .select({ id: orgEmployees.id })
      .from(orgEmployees)
      .where(
        and(
          eq(orgEmployees.tenantId, tenantId),
          eq(orgEmployees.parentId, manager.id),
          isNotNull(orgEmployees.userId),
        ),
      )
      .limit(1);
    return report !== undefined;
  });
}

/**
 * Upward chain of command from `userId` to the root, inclusive of `userId`'s
 * own node, exclusive of the synthetic root card itself (callers that need
 * the root's display name can read tree.root separately). Returns [] if
 * userId isn't found for this tenant.
 */
export async function getChainToRoot(
  tenantId: string,
  userId: string,
): Promise<OrgNode[]> {
  const rows = await fetchAllRows(tenantId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const start = rows.find((r) => r.userId === userId);
  if (!start) return [];

  const chain: OrgNode[] = [];
  let current: EmployeeRow | undefined = start;
  const seen = new Set<string>();
  while (current && !current.isRoot) {
    if (seen.has(current.id)) break; // guard against any residual cycle
    seen.add(current.id);
    chain.push(toNode(current));
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return chain;
}

/**
 * All of `userId`'s reports, grouped by level (level 1 = direct reports,
 * level 2 = their reports, ...) down to leaves. Returns [] if userId isn't
 * found or has no reports.
 */
export async function getReportsByLevel(
  tenantId: string,
  userId: string,
): Promise<OrgNode[][]> {
  const rows = await fetchAllRows(tenantId);
  const start = rows.find((r) => r.userId === userId);
  if (!start) return [];

  const childrenByParentId = new Map<string, EmployeeRow[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const bucket = childrenByParentId.get(row.parentId) ?? [];
    bucket.push(row);
    childrenByParentId.set(row.parentId, bucket);
  }

  const levels: OrgNode[][] = [];
  let frontier = (childrenByParentId.get(start.id) ?? []).filter(
    (row) => row.userId !== null,
  );
  const seen = new Set<string>([start.id]);
  while (frontier.length > 0) {
    levels.push(frontier.map(toNode));
    const next: EmployeeRow[] = [];
    for (const row of frontier) {
      if (seen.has(row.id)) continue; // guard against any residual cycle
      seen.add(row.id);
      next.push(
        ...(childrenByParentId.get(row.id) ?? []).filter(
          (child) => child.userId !== null,
        ),
      );
    }
    frontier = next;
  }
  return levels;
}

/**
 * Everyone below `userId` at any depth, flattened (excludes `userId` itself). `ids` are the
 * Zitadel user ids (what tickets and JWTs carry); `members` are the same people as nodes, so
 * callers get names without a second lookup. Empty when the user isn't in the tree or has no
 * reports. docs/specs/my-org-view.md R1/R6.
 */
export async function getSubtreeMembers(
  tenantId: string,
  userId: string,
): Promise<{ ids: string[]; members: OrgNode[] }> {
  const levels = await getReportsByLevel(tenantId, userId);
  const seen = new Set<string>();
  const members: OrgNode[] = [];
  for (const node of levels.flat()) {
    // A cycle that survived the sync's cycle-breaking could list the user themself.
    if (node.userId === userId || seen.has(node.userId)) continue;
    seen.add(node.userId);
    members.push(node);
  }
  return { ids: members.map((m) => m.userId), members };
}

export async function getSyncStatus(tenantId: string): Promise<SyncStatus> {
  const [running] = await withTenantContext(tenantId, (tx) =>
    tx
      .select({ id: orgDirectorySyncRuns.id })
      .from(orgDirectorySyncRuns)
      .where(
        and(
          eq(orgDirectorySyncRuns.tenantId, tenantId),
          eq(orgDirectorySyncRuns.status, "running"),
        ),
      )
      .limit(1),
  );

  const [lastFinished] = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        status: orgDirectorySyncRuns.status,
        completedAt: orgDirectorySyncRuns.completedAt,
      })
      .from(orgDirectorySyncRuns)
      .where(
        and(
          eq(orgDirectorySyncRuns.tenantId, tenantId),
          eq(orgDirectorySyncRuns.status, "completed"),
        ),
      )
      .orderBy(desc(orgDirectorySyncRuns.completedAt))
      .limit(1),
  );

  const [lastAttempt] = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        status: orgDirectorySyncRuns.status,
        completedAt: orgDirectorySyncRuns.completedAt,
        startedAt: orgDirectorySyncRuns.startedAt,
      })
      .from(orgDirectorySyncRuns)
      .where(eq(orgDirectorySyncRuns.tenantId, tenantId))
      .orderBy(desc(orgDirectorySyncRuns.startedAt))
      .limit(1),
  );

  const lastSyncedAt = lastFinished?.completedAt?.toISOString() ?? null;

  return {
    lastSyncedAt,
    lastSyncOk: lastAttempt?.status !== "failed",
    staleSinceMs: lastSyncedAt
      ? Date.now() - new Date(lastSyncedAt).getTime()
      : null,
    syncInProgress: running !== undefined,
  };
}

export type VerifiedEmailMatchResult =
  | { matched: true; userId: string; name: string; email: string }
  | { matched: false; reason: "not_found" | "unverified" | "ambiguous" };

/**
 * Matches an email address to an active org-directory person on a **verified**
 * email only (integration contract R12, D7, T10). Never matches an unverified
 * address, and treats multiple verified matches as unmatched (ambiguous).
 */
export async function findActivePersonByVerifiedEmail(
  tenantId: string,
  rawEmail: string,
  tx?: DbOrTx,
): Promise<VerifiedEmailMatchResult> {
  const normalized = rawEmail.trim().toLowerCase();
  if (!normalized) {
    return { matched: false, reason: "not_found" };
  }

  const runQuery = async (
    dbTx: DbOrTx,
  ): Promise<
    Array<{
      userId: string | null;
      name: string;
      email: string;
      emailVerified: boolean;
    }>
  > =>
    dbTx
      .select({
        userId: orgEmployees.userId,
        name: orgEmployees.name,
        email: orgEmployees.email,
        emailVerified: orgEmployees.emailVerified,
      })
      .from(orgEmployees)
      .innerJoin(
        tenantUsers,
        and(
          eq(tenantUsers.tenantId, orgEmployees.tenantId),
          eq(tenantUsers.userId, orgEmployees.userId),
        ),
      )
      .where(
        and(
          eq(orgEmployees.tenantId, tenantId),
          eq(orgEmployees.isRoot, false),
          isNotNull(orgEmployees.userId),
          sql`lower(${orgEmployees.email}) = ${normalized}`,
        ),
      );

  const rows = tx
    ? await runQuery(tx)
    : await withTenantContext(tenantId, runQuery);

  if (rows.length === 0) {
    return { matched: false, reason: "not_found" };
  }

  const verified = rows.filter(
    (r): r is typeof r & { userId: string } =>
      r.emailVerified === true && r.userId !== null,
  );
  if (verified.length === 0) {
    return { matched: false, reason: "unverified" };
  }
  if (verified.length > 1) {
    return { matched: false, reason: "ambiguous" };
  }

  const match = verified[0];
  if (!match) {
    return { matched: false, reason: "not_found" };
  }
  return {
    matched: true,
    userId: match.userId,
    name: match.name,
    email: match.email,
  };
}
