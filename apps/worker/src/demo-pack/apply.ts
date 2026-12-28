/**
 * Applies a loaded demo pack to an existing sandbox tenant (docs/specs/demo-packs.md R2/R3).
 *
 * Config SQL runs first (idempotent, its own transaction). Everything else — personas, teams,
 * services, on-call, entities and their transitions, schedule and automation rules — runs in ONE
 * tenant transaction, so a failure leaves no half-applied pack. A plan problem the database can
 * reveal (unknown type, field, state, transition) is collected in a preflight and reported all at
 * once before the first write.
 *
 * Records go through createEntity and executeTransition with the system actor, and every outbox
 * row they write is marked delivered, exactly as sandbox provisioning's own data seed does, so no
 * automation, notification or webhook fires from demo data (spec §V).
 *
 * History (spec N14, option D): after the engine has created a record and moved it through its
 * states, its created_at, due_date and updated_at are shifted into the past with a direct UPDATE.
 * This is what makes "Overdue 5d" and the analytics trend read correctly. The record's history
 * tab still shows the seed-time events; DEMO.md covers that.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { env } from "@platform/config";
import { writeAuditEntry } from "@platform/audit";
import { readUserRoles, readUserState } from "@platform/auth";
import {
  db,
  entityFields,
  entityInstances,
  entityTypes,
  executeRawInTenantContext,
  platformAdminAuditLog,
  recordPlatformAdminAction,
  tenantPackVersions,
  tenants,
  tenantUsers,
  lockTenantPackWrites,
  withTenantContext,
  workflows,
  workflowTransitions,
  type DbOrTx,
} from "@platform/db";
import { createEntity } from "@platform/entity-engine";
import { executeTransition } from "@platform/workflow-engine";
import { logger } from "@platform/logger";
import { installedModuleSlugs } from "../installed-modules.js";
import { suppressOutboxEventsWrittenByThisTransaction } from "../sandbox-module-data-seed.js";
import {
  applyAutomationRules,
  applyOnCall,
  applyScheduleRules,
  applyTeamsAndServices,
  PackApplyError,
  trackOrphanedRows,
  type ConfigApplyContext,
  type OrphanedRow,
  type PlannedChange,
  type RefusedEdit,
  type SkippedRow,
  type UpgradeTracking,
} from "./apply-config.js";
import { expandEntities, type ExpandedEntity } from "./expand.js";
import type { LoadedPack } from "./loader.js";
import { createRng } from "./rng.js";
import { outboundActionLabel } from "./schema.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DUE_MS = 3 * DAY_MS;
const HOURS_PER_HOP_MS = 3 * 60 * 60 * 1000;
const ACTOR_ROLES = ["admin", "agent", "user"];
const PACK_COMMENT = "Sample data";

export interface ApplyOptions {
  tenantId: string;
  /** persona id -> Zitadel user id. Personas left out are bound from the tenant's accounts. */
  personaUsers?: Record<string, string>;
  /** Required in solution mode: explicit tenant admin who owns created config rows. */
  ownerUserId?: string;
  /** When true, computes planned changes and outbound actions without writing to the database. */
  dryRun?: boolean;
  /** Required in solution mode: platform operator identity recorded in audit logs. */
  actorSub?: string;
  now?: Date;
}

export interface PersonaBinding {
  personaId: string;
  label: string;
  role: "admin" | "agent" | "user";
  userId: string;
  email: string | null;
  /** The account's display name, so the operator can tell which login plays which part. */
  name: string | null;
}

export interface ApplyResult {
  tenantId: string;
  packId: string;
  packVersion: number;
  mode?: "demo" | "solution";
  dryRun?: boolean;
  skipped?: boolean;
  personas: PersonaBinding[];
  entities: number;
  /** entity type name -> state name -> record count. */
  byState: Record<string, Record<string, number>>;
  teams: number;
  services: number;
  onCallSchedules: number;
  scheduleRules: number;
  automationRules: number;
  plannedChanges?: PlannedChange[];
  refusedEdits?: RefusedEdit[];
  /** Managed rows the tenant archived or deleted, left as they are. */
  skippedRows?: SkippedRow[];
  /** Managed rows this version no longer declares, left unchanged and still managed. */
  orphanedRows?: OrphanedRow[];
  outboundActions?: string[];
  /** Dry-run only: the rows each config/*.sql file changed before the transaction was rolled back. */
  configPreview?: ConfigSqlPreview[];
  notes?: string[];
}

export interface TableChange {
  /** schema-qualified table name, e.g. public.entity_types */
  table: string;
  inserted: number;
  updated: number;
  deleted: number;
}

export interface ConfigSqlPreview {
  file: string;
  /** Only tables the file changed, sorted by name. */
  tables: TableChange[];
}

export interface TableStatRow {
  schemaname: string;
  relname: string;
  n_tup_ins: unknown;
  n_tup_upd: unknown;
  n_tup_del: unknown;
}

export async function assertApplicableTenant(
  tenantId: string,
  requiresModules: readonly string[],
  mode: "demo" | "solution" = "demo",
): Promise<void> {
  if (!UUID_RE.test(tenantId)) {
    throw new PackApplyError([`"${tenantId}" is not a tenant id`]);
  }
  const [tenant] = await db
    .select({ isSandbox: tenants.isSandbox, config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!tenant) throw new PackApplyError(["tenant not found"]);
  if (mode === "demo" && !tenant.isSandbox) {
    throw new PackApplyError([
      "tenant is not a sandbox — demo packs only apply to sandboxes",
    ]);
  }
  if (mode === "solution" && tenant.isSandbox) {
    throw new PackApplyError([
      "tenant is a sandbox — solution packs only apply to real tenants",
    ]);
  }
  const config = (tenant.config ?? {}) as Record<string, unknown>;
  const installed = installedModuleSlugs(config);
  const missing = requiresModules.filter((m) => !installed.includes(m));
  if (missing.length > 0) {
    throw new PackApplyError([
      `required modules not installed: ${missing.join(", ")}`,
    ]);
  }
}

/**
 * Appended to each config SQL file and run in the same transaction: if the file changed the tenant
 * setting or the role, the cast fails with this message and the whole transaction rolls back. The
 * pack SQL is trusted code and the lint refuses the usual ways to do this; this is the check that
 * does not depend on the lint having understood the SQL. (The message is built from a stable function
 * on purpose: PostgreSQL folds a cast of a constant at plan time, even in a CASE branch that is never
 * reached, which would make the check fail every pack.) A pack cannot swallow it: an unterminated
 * comment or quote is a syntax error in PostgreSQL, which aborts the transaction as well.
 */
function tenantGuardSql(tenantId: string): string {
  return `\n;\nSELECT CASE WHEN current_setting('app.tenant_id', true) IS DISTINCT FROM '${tenantId}' OR current_user <> 'app_user' THEN CAST('pack config SQL changed the tenant setting or the role' || substr(current_user, 1, 0) AS integer) ELSE 1 END;`;
}

/**
 * Prepended to each config SQL file, so the file never runs against a tenant that is not a sandbox,
 * even if it stopped being one after assertApplicableTenant. Same plan-time folding note as above.
 */
export function sandboxGuardSql(tenantId: string): string {
  return `SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM tenants WHERE id = '${tenantId}'::uuid AND is_sandbox) THEN CAST('tenant is not a sandbox' || substr(current_user, 1, 0) AS integer) ELSE 1 END;\n`;
}

/**
 * Prepended to each config SQL file in solution mode, so the file never runs against a sandbox
 * tenant even if it changed after assertApplicableTenant (ADR-022 Amendment 2).
 */
export function realTenantGuardSql(tenantId: string): string {
  const safeTenantId = z
    .string()
    .regex(UUID_RE, "Invalid UUID")
    .parse(tenantId);
  return `SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM tenants WHERE id = '${safeTenantId}'::uuid AND NOT is_sandbox) THEN CAST('tenant is a sandbox' || substr(current_user, 1, 0) AS integer) ELSE 1 END;\n`;
}

async function runConfigSqlInTx(
  tx: DbOrTx,
  pack: LoadedPack,
  tenantId: string,
): Promise<void> {
  const safeTenantId = z
    .string()
    .regex(UUID_RE, "Invalid UUID")
    .parse(tenantId);
  const modeGuard =
    pack.manifest.mode === "solution"
      ? realTenantGuardSql(safeTenantId)
      : sandboxGuardSql(safeTenantId);
  for (const file of pack.configSql) {
    // safeTenantId is validated against UUID_RE directly above, so the substitution cannot inject SQL.
    const processed = file.sql.replaceAll(
      "'{TENANT_ID}'",
      `'${safeTenantId}'::uuid`,
    );
    if (processed.trim().length > 0) {
      await tx.execute(
        sql.raw(modeGuard + processed + tenantGuardSql(safeTenantId)),
      );
    }
  }
}

// The current transaction's own row counts per table. postgres-js reports only the last statement
// of a multi-statement query, so the preview reads what the server counted instead.
const XACT_TABLE_STATS = sql`SELECT schemaname, relname, n_tup_ins, n_tup_upd, n_tup_del FROM pg_stat_xact_user_tables`;

function statKey(row: TableStatRow): string {
  return `${row.schemaname}.${row.relname}`;
}

/** The rows each table gained, changed and lost between two pg_stat_xact_user_tables reads. */
export function diffTableStats(
  before: readonly TableStatRow[],
  after: readonly TableStatRow[],
): TableChange[] {
  const prior = new Map(before.map((r) => [statKey(r), r]));
  const changes: TableChange[] = [];
  for (const row of after) {
    const was = prior.get(statKey(row));
    const change: TableChange = {
      table: statKey(row),
      inserted: Number(row.n_tup_ins) - Number(was?.n_tup_ins ?? 0),
      updated: Number(row.n_tup_upd) - Number(was?.n_tup_upd ?? 0),
      deleted: Number(row.n_tup_del) - Number(was?.n_tup_del ?? 0),
    };
    if (change.inserted || change.updated || change.deleted) {
      changes.push(change);
    }
  }
  return changes.sort((a, b) => a.table.localeCompare(b.table));
}

export const DRY_RUN_STATEMENT_TIMEOUT = "60s";
export const DRY_RUN_LOCK_TIMEOUT = "5s";

export const TRACK_COUNTS_OFF_MESSAGE =
  "dry-run: the server's track_counts setting is off, so it does not count row changes and the config SQL " +
  "preview would wrongly show none — nothing was written. Ask the database operator to turn track_counts on " +
  "(the Postgres default) and run the dry run again";

// With track_counts off, pg_stat_xact_user_tables stays at zero however many rows a file
// changes (checked on Postgres 16), so an empty preview would be a false "nothing changes".
async function assertTrackCountsOn(tx: DbOrTx): Promise<void> {
  const rows: unknown = await tx.execute(sql`SHOW track_counts`);
  // postgres-js returns SHOW as one row keyed by the setting's name.
  const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
  const value =
    first && typeof first === "object" && "track_counts" in first
      ? first.track_counts
      : undefined;
  if (value !== "on") throw new PackApplyError([TRACK_COUNTS_OFF_MESSAGE]);
}

async function readTableStats(tx: DbOrTx): Promise<TableStatRow[]> {
  const rows: unknown = await tx.execute(XACT_TABLE_STATS);
  // postgres-js returns the rows of a single SELECT as an array of plain objects.
  return Array.isArray(rows) ? (rows as TableStatRow[]) : [];
}

/**
 * Dry-run counterpart of runConfigSqlInTx: each file runs exactly as an apply runs it, guards
 * included, in the caller's transaction, which the caller then rolls back. The preview is the row
 * counts the server recorded for that file.
 */
async function previewConfigSqlInTx(
  tx: DbOrTx,
  pack: LoadedPack,
  tenantId: string,
): Promise<ConfigSqlPreview[]> {
  const safeTenantId = z
    .string()
    .regex(UUID_RE, "Invalid UUID")
    .parse(tenantId);
  const modeGuard =
    pack.manifest.mode === "solution"
      ? realTenantGuardSql(safeTenantId)
      : sandboxGuardSql(safeTenantId);
  if (pack.configSql.some((f) => f.sql.trim().length > 0)) {
    await assertTrackCountsOn(tx);
    // A dry run holds the rows it touches until the rollback. Bound how long it can block tenant
    // traffic, and give up rather than queue behind the tenant's own locks.
    await tx.execute(
      sql`SELECT set_config('statement_timeout', ${DRY_RUN_STATEMENT_TIMEOUT}, true), set_config('lock_timeout', ${DRY_RUN_LOCK_TIMEOUT}, true)`,
    );
  }
  const preview: ConfigSqlPreview[] = [];
  for (const file of pack.configSql) {
    // safeTenantId is validated against UUID_RE directly above, so the substitution cannot inject SQL.
    const processed = file.sql.replaceAll(
      "'{TENANT_ID}'",
      `'${safeTenantId}'::uuid`,
    );
    if (processed.trim().length === 0) {
      preview.push({ file: file.path, tables: [] });
      continue;
    }
    try {
      const before = await readTableStats(tx);
      await tx.execute(
        sql.raw(modeGuard + processed + tenantGuardSql(safeTenantId)),
      );
      const after = await readTableStats(tx);
      preview.push({ file: file.path, tables: diffTableStats(before, after) });
    } catch (err) {
      // The guards report through the database error's message, so keep it. Drizzle wraps that
      // error as `cause` under a "Failed query: <sql>" message, which is not worth repeating.
      const dbError =
        err instanceof Error && err.cause instanceof Error ? err.cause : err;
      const message =
        dbError instanceof Error && dbError.message
          ? `: ${dbError.message.slice(0, 300)}`
          : "";
      throw new PackApplyError([
        `dry-run: ${file.path} failed: ${formatLastError(err)}${message} — nothing was written`,
      ]);
    }
  }
  return preview;
}

interface SolutionTxResult {
  skipped: boolean;
  scheduleRules: number;
  automationRules: number;
  configPreview?: ConfigSqlPreview[];
  // On the in-lock no-op: the owner stored on the applied version, for the audit backfill.
  appliedBy?: string | null;
}

/** Thrown inside a dry-run transaction so it rolls back; carries the result out. */
class DryRunRollback extends Error {
  readonly result: SolutionTxResult;
  constructor(result: SolutionTxResult) {
    super("dry-run rollback");
    this.name = "DryRunRollback";
    this.result = result;
  }
}

async function runConfigSql(pack: LoadedPack, tenantId: string): Promise<void> {
  const safeTenantId = z
    .string()
    .regex(UUID_RE, "Invalid UUID")
    .parse(tenantId);
  const modeGuard =
    pack.manifest.mode === "solution"
      ? realTenantGuardSql(safeTenantId)
      : sandboxGuardSql(safeTenantId);
  for (const file of pack.configSql) {
    // safeTenantId is validated against UUID_RE directly above, so the substitution cannot inject SQL.
    const processed = file.sql.replaceAll(
      "'{TENANT_ID}'",
      `'${safeTenantId}'::uuid`,
    );
    if (processed.trim().length > 0) {
      await executeRawInTenantContext(
        safeTenantId,
        modeGuard + processed + tenantGuardSql(safeTenantId),
      );
    }
  }
}

/**
 * Whether the user is still in the tenant. Call it after lockTenantPackWrites: a check made before
 * the lock can be overtaken by an erasure, and writing the id then would undo it (#1729).
 */
export async function isStillMember(
  tx: DbOrTx,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ userId: tenantUsers.userId })
    .from(tenantUsers)
    .where(
      and(eq(tenantUsers.tenantId, tenantId), eq(tenantUsers.userId, userId)),
    )
    .limit(1);
  return row !== undefined;
}

async function bindPersonas(
  tenantId: string,
  pack: LoadedPack,
  explicit: Record<string, string>,
): Promise<PersonaBinding[]> {
  const accounts = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        userId: tenantUsers.userId,
        email: tenantUsers.email,
        displayName: tenantUsers.displayName,
      })
      .from(tenantUsers)
      .where(eq(tenantUsers.tenantId, tenantId))
      .orderBy(tenantUsers.createdAt, tenantUsers.userId),
  );
  const byUser = new Map(accounts.map((a) => [a.userId, a.email]));
  const nameOf = new Map(accounts.map((a) => [a.userId, a.displayName]));
  const used = new Set<string>();
  const personaIds = new Set(pack.manifest.personas.map((p) => p.id));
  const problems: string[] = [];

  for (const [persona, user] of Object.entries(explicit)) {
    if (!personaIds.has(persona))
      problems.push(`--persona names unknown persona "${persona}"`);
    else if (!byUser.has(user))
      problems.push(
        `account "${user}" (persona "${persona}") is not a member of this tenant`,
      );
    else if (used.has(user))
      problems.push(`account "${user}" is bound to two personas`);
    else used.add(user);
  }

  const free = accounts.filter((a) => !used.has(a.userId));
  let next = 0;
  const bindings: PersonaBinding[] = [];
  for (const p of pack.manifest.personas) {
    let userId = explicit[p.id];
    if (userId === undefined) {
      const account = free[next++];
      if (!account) {
        problems.push(
          `not enough accounts: ${pack.manifest.personas.length} personas need accounts, tenant has ${accounts.length}`,
        );
        break;
      }
      userId = account.userId;
    }
    bindings.push({
      personaId: p.id,
      label: p.label,
      role: p.role,
      userId,
      email: byUser.get(userId) ?? null,
      name: nameOf.get(userId) ?? null,
    });
  }
  if (problems.length > 0) throw new PackApplyError(problems);
  return bindings;
}

interface TypeInfo {
  entityTypeId: string;
  workflowId: string | null;
  initialState: string | null;
  fields: Map<string, string>;
  transitions: Map<string, string>;
}

async function loadTypeInfo(
  tx: DbOrTx,
  tenantId: string,
  names: readonly string[],
): Promise<Map<string, TypeInfo>> {
  const out = new Map<string, TypeInfo>();
  if (names.length === 0) return out;
  const types = await tx
    .select({ id: entityTypes.id, name: entityTypes.name })
    .from(entityTypes)
    .where(
      and(
        eq(entityTypes.tenantId, tenantId),
        inArray(entityTypes.name, [...names]),
      ),
    );
  for (const t of types) {
    const [wf] = await tx
      .select({ id: workflows.id, initialState: workflows.initialState })
      .from(workflows)
      .where(
        and(eq(workflows.tenantId, tenantId), eq(workflows.entityTypeId, t.id)),
      )
      .limit(1);
    const fieldRows = await tx
      .select({ name: entityFields.name, fieldType: entityFields.fieldType })
      .from(entityFields)
      .where(
        and(
          eq(entityFields.tenantId, tenantId),
          eq(entityFields.entityTypeId, t.id),
        ),
      );
    const transitions = new Map<string, string>();
    if (wf) {
      const rows = await tx
        .select({
          id: workflowTransitions.id,
          fromState: workflowTransitions.fromState,
          toState: workflowTransitions.toState,
        })
        .from(workflowTransitions)
        .where(
          and(
            eq(workflowTransitions.tenantId, tenantId),
            eq(workflowTransitions.workflowId, wf.id),
          ),
        );
      for (const r of rows)
        transitions.set(`${r.fromState}->${r.toState}`, r.id);
    }
    out.set(t.name, {
      entityTypeId: t.id,
      workflowId: wf?.id ?? null,
      initialState: wf?.initialState ?? null,
      fields: new Map(fieldRows.map((f) => [f.name, f.fieldType])),
      transitions,
    });
  }
  return out;
}

function preflightEntities(
  expanded: readonly ExpandedEntity[],
  types: ReadonlyMap<string, TypeInfo>,
  personaUsers: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  const seenType = new Set<string>();
  for (const e of expanded) {
    const info = types.get(e.type);
    if (!info) {
      if (!seenType.has(e.type))
        problems.push(`entity type "${e.type}" does not exist in this tenant`);
      seenType.add(e.type);
      continue;
    }
    if (e.states.length > 0 && (!info.workflowId || !info.initialState)) {
      problems.push(
        `${e.key}: "${e.type}" has no workflow, so it cannot move through states`,
      );
      continue;
    }
    if ("title" in e.fields)
      problems.push(`${e.key}: set the title with "title", not fields.title`);
    for (const name of Object.keys(e.fields)) {
      if (!info.fields.has(name))
        problems.push(`${e.key}: "${e.type}" has no field "${name}"`);
    }
    for (const name of Object.keys(e.refs)) {
      const kind = info.fields.get(name);
      if (kind === undefined)
        problems.push(`${e.key}: "${e.type}" has no field "${name}"`);
      else if (kind !== "entity_ref")
        problems.push(
          `${e.key}: field "${name}" is ${kind}, refs need entity_ref`,
        );
    }
    if (
      e.assignee.startsWith("persona:") &&
      !personaUsers.has(e.assignee.slice(8))
    ) {
      problems.push(`${e.key}: unknown persona in assignee "${e.assignee}"`);
    }
    if (e.createdBy !== null && !personaUsers.has(e.createdBy.slice(8))) {
      problems.push(`${e.key}: unknown persona in createdBy "${e.createdBy}"`);
    }
    let state = info.initialState ?? "";
    for (const to of e.states) {
      if (!info.transitions.has(`${state}->${to}`)) {
        problems.push(
          `${e.key}: no transition ${state} -> ${to} on "${e.type}"`,
        );
        break;
      }
      state = to;
    }
  }
  return problems;
}

async function assertNoExistingRecords(
  tx: DbOrTx,
  tenantId: string,
  types: ReadonlyMap<string, TypeInfo>,
  typeNames: readonly string[],
): Promise<void> {
  const ids = typeNames.flatMap((n) => {
    const id = types.get(n)?.entityTypeId;
    return id ? [id] : [];
  });
  if (ids.length === 0) return;
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        inArray(entityInstances.entityTypeId, ids),
      ),
    );
  if ((row?.n ?? 0) > 0) {
    throw new PackApplyError([
      `tenant already has ${row?.n} record(s) of the pack's types — reset the sandbox first, then apply again`,
    ]);
  }
}

function formatLastError(err: unknown): string {
  const errObj = err as {
    code?: unknown;
    cause?: { code?: unknown };
    name?: unknown;
  } | null;
  const sqlState =
    typeof errObj?.code === "string"
      ? errObj.code
      : typeof errObj?.cause?.code === "string"
        ? errObj.cause.code
        : undefined;
  const errName =
    typeof errObj?.name === "string" && errObj.name.length > 0
      ? errObj.name
      : "Error";
  const summary = sqlState ? `${errName} (SQLSTATE ${sqlState})` : errName;
  return summary.slice(0, 200);
}

/**
 * Writes the platform `pack.applied` entry for one (tenant, pack, version) unless one exists, and
 * returns whether it wrote. The check and the insert share a transaction behind an advisory lock on
 * that key, so the applying run's post-commit write and a concurrent run's backfill cannot both
 * insert (#1526). Whichever gets the lock first writes the only entry.
 */
export async function recordPackAppliedOnce(input: {
  tenantId: string;
  packId: string;
  version: number;
  actorSub: string;
  metadata: Record<string, unknown>;
}): Promise<boolean> {
  const { tenantId, packId, version, actorSub, metadata } = input;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pack.applied:${tenantId}:${packId}:${version}`}, 0))`,
    );
    const existing = await tx
      .select({ id: platformAdminAuditLog.id })
      .from(platformAdminAuditLog)
      .where(
        and(
          eq(platformAdminAuditLog.action, "pack.applied"),
          eq(platformAdminAuditLog.targetTenantId, tenantId),
          sql`${platformAdminAuditLog.metadata} ->> 'packId' = ${packId}`,
          sql`${platformAdminAuditLog.metadata} ->> 'version' = ${String(version)}`,
        ),
      )
      .limit(1);
    if (existing.length > 0) return false;
    await recordPlatformAdminAction(
      { actorSub, action: "pack.applied", targetTenantId: tenantId, metadata },
      tx,
    );
    return true;
  });
}

async function ensurePlatformAuditRecorded(
  tenantId: string,
  packId: string,
  version: number,
  actorSub: string,
  // The owner stored on the applied version, never the --owner of the run that repairs the entry.
  appliedOwner: string | null,
): Promise<void> {
  await recordPackAppliedOnce({
    tenantId,
    packId,
    version,
    actorSub,
    metadata: {
      packId,
      version,
      mode: "solution",
      ownerUserId: appliedOwner,
      backfilled: true,
      // Who repaired the entry, not who first applied the version.
      backfilledBy: actorSub,
    },
  });
}

const TENANT_ADMIN_ROLE = "admin";

/**
 * The owner becomes the administrator of the workflows and rules the pack creates (ADR-022
 * Amendment 2, Decision 4), so it must hold the tenant admin role. Roles live in Zitadel, not in
 * tenant_users. Anything short of a complete role list that shows the role refuses the apply.
 */
const ACTIVE_USER_STATE = "USER_STATE_ACTIVE";

export async function assertOwnerIsTenantAdmin(
  tenantId: string,
  ownerUserId: string,
): Promise<void> {
  // A platform operator command, like assertApplicableTenant: the tenant is addressed by id.
  const [tenant] = await db
    .select({ zitadelOrgId: tenants.zitadelOrgId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!tenant?.zitadelOrgId) {
    throw new PackApplyError([
      `tenant ${tenantId} has no Zitadel organisation, so --owner cannot be checked for the admin role`,
    ]);
  }
  const roles = await readUserRoles(tenant.zitadelOrgId);
  if (!roles.complete) {
    throw new PackApplyError([
      `could not read the tenant's roles from Zitadel, so --owner "${ownerUserId}" cannot be checked for the admin role; try again`,
    ]);
  }
  if (
    !(roles.rolesByUserId.get(ownerUserId) ?? []).includes(TENANT_ADMIN_ROLE)
  ) {
    throw new PackApplyError([
      `owner "${ownerUserId}" is not an admin of tenant ${tenantId}`,
    ]);
  }
  // A grant outlives a deactivated or locked account, so the roles alone do not show a usable owner.
  // readUserState is not scoped to an organisation: it is safe only because the org-scoped roles
  // check above has already refused a user from any other organisation. Keep the two together.
  const user = await readUserState(ownerUserId);
  if (!user.complete) {
    throw new PackApplyError([
      `could not read the state of --owner "${ownerUserId}" from Zitadel, so it cannot be checked as an active user; try again`,
    ]);
  }
  if (user.state !== ACTIVE_USER_STATE) {
    throw new PackApplyError([
      `owner "${ownerUserId}" is not an active Zitadel user (state: ${user.state ?? "not found"})`,
    ]);
  }
}

async function applySolutionPack(
  pack: LoadedPack,
  opts: ApplyOptions,
  now: Date,
): Promise<ApplyResult> {
  const { tenantId } = opts;
  const dryRun = opts.dryRun ?? false;
  const ownerUserId = opts.ownerUserId?.trim();
  if (!ownerUserId) {
    throw new PackApplyError([
      "solution packs require an explicit tenant admin --owner <userId>",
    ]);
  }
  const actorSub = opts.actorSub?.trim();
  if (!actorSub) {
    throw new PackApplyError([
      "solution packs require an explicit platform operator --actor <sub/email>",
    ]);
  }
  await assertApplicableTenant(
    tenantId,
    pack.manifest.requiresModules,
    "solution",
  );

  // Verify the owner exists in this tenant and read any previous applied version + row hashes.
  const precheck = await withTenantContext(tenantId, async (tx) => {
    const [owner] = await tx
      .select({ userId: tenantUsers.userId })
      .from(tenantUsers)
      .where(
        and(
          eq(tenantUsers.tenantId, tenantId),
          eq(tenantUsers.userId, ownerUserId),
        ),
      )
      .limit(1);
    if (!owner) {
      throw new PackApplyError([
        `owner "${ownerUserId}" is not a member of tenant ${tenantId}`,
      ]);
    }
    const [existingVersion] = await tx
      .select({
        appliedVersion: tenantPackVersions.appliedVersion,
        rowHashes: tenantPackVersions.rowHashes,
        appliedBy: tenantPackVersions.appliedBy,
      })
      .from(tenantPackVersions)
      .where(
        and(
          eq(tenantPackVersions.tenantId, tenantId),
          eq(tenantPackVersions.packId, pack.manifest.id),
        ),
      )
      .limit(1);
    return existingVersion ?? null;
  });

  const outboundActions =
    pack.manifest.outboundActions.map(outboundActionLabel);

  // Reject version downgrades before touching config SQL or tenant rows.
  if (precheck && pack.manifest.version < precheck.appliedVersion) {
    throw new PackApplyError([
      `cannot downgrade solution pack "${pack.manifest.id}" from v${precheck.appliedVersion} to v${pack.manifest.version}`,
    ]);
  }

  // Idempotent: re-applying the exact same version is a no-op, except when a prior
  // run committed the apply and failed before recording platform_admin_audit_log.
  if (precheck?.appliedVersion === pack.manifest.version) {
    if (!dryRun) {
      await ensurePlatformAuditRecorded(
        tenantId,
        pack.manifest.id,
        pack.manifest.version,
        actorSub,
        precheck.appliedBy,
      );
    }
    return {
      tenantId,
      packId: pack.manifest.id,
      packVersion: pack.manifest.version,
      mode: "solution",
      dryRun,
      skipped: true,
      personas: [],
      entities: 0,
      byState: {},
      teams: 0,
      services: 0,
      onCallSchedules: 0,
      scheduleRules: 0,
      automationRules: 0,
      plannedChanges: [],
      refusedEdits: [],
      outboundActions,
    };
  }

  // Outside the precheck transaction: it calls Zitadel. After the no-op return, so a re-apply of the
  // applied version, and the audit backfill it runs, still work when Zitadel is unreachable.
  await assertOwnerIsTenantAdmin(tenantId, ownerUserId);

  const tracking: UpgradeTracking = {
    previousHashes: precheck?.rowHashes ?? {},
    dryRun,
    plannedChanges: [],
    refusedEdits: [],
    skippedRows: [],
    orphanedRows: [],
    nextHashes: {},
  };
  const typeNames = [...new Set(pack.plan.scheduleRules.map((r) => r.type))];

  let txResult: SolutionTxResult;
  try {
    txResult = await withTenantContext(tenantId, async (tx) => {
      // Serializes this apply with other applies, owner reassignment and user erasure.
      await lockTenantPackWrites(tx, tenantId);
      if (!(await isStillMember(tx, tenantId, ownerUserId))) {
        throw new PackApplyError([
          `owner "${ownerUserId}" is no longer a member of tenant ${tenantId}`,
        ]);
      }

      // Re-check applied version inside the serialized write transaction.
      const [currentVersion] = await tx
        .select({
          appliedVersion: tenantPackVersions.appliedVersion,
          rowHashes: tenantPackVersions.rowHashes,
          appliedBy: tenantPackVersions.appliedBy,
        })
        .from(tenantPackVersions)
        .where(
          and(
            eq(tenantPackVersions.tenantId, tenantId),
            eq(tenantPackVersions.packId, pack.manifest.id),
          ),
        )
        .limit(1);

      if (currentVersion) {
        if (pack.manifest.version < currentVersion.appliedVersion) {
          throw new PackApplyError([
            `cannot downgrade solution pack "${pack.manifest.id}" from v${currentVersion.appliedVersion} to v${pack.manifest.version}`,
          ]);
        }
        if (pack.manifest.version === currentVersion.appliedVersion) {
          return {
            skipped: true,
            scheduleRules: 0,
            automationRules: 0,
            appliedBy: currentVersion.appliedBy,
          };
        }
        tracking.previousHashes = currentVersion.rowHashes;
      }

      const [stillReal] = await tx
        .select({ isSandbox: tenants.isSandbox })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!stillReal || stillReal.isSandbox) {
        throw new PackApplyError([
          "tenant is a sandbox — solution packs only apply to real tenants",
        ]);
      }
      const types = await loadTypeInfo(tx, tenantId, typeNames);
      const problems: string[] = [];
      for (const r of pack.plan.scheduleRules) {
        if (!types.get(r.type)?.workflowId) {
          problems.push(
            `schedule rule "${r.name}": type "${r.type}" is missing or has no workflow`,
          );
        }
      }
      if (problems.length > 0 && !dryRun) {
        throw new PackApplyError(problems);
      }

      const ctx: ConfigApplyContext = {
        tenantId,
        now,
        userOf: new Map(),
        actorUserId: ownerUserId,
        typeIds: new Map(
          [...types.entries()].map(([name, t]) => [
            name,
            { entityTypeId: t.entityTypeId, workflowId: t.workflowId },
          ]),
        ),
        tracking,
      };

      const scheduleRulesCount = await applyScheduleRules(
        tx,
        ctx,
        pack.plan,
        new Map(),
        new Map(),
      );
      const automationRulesCount = await applyAutomationRules(
        tx,
        ctx,
        pack.plan,
      );
      trackOrphanedRows(tracking, pack.plan);

      if (!dryRun && tracking.refusedEdits.length > 0) {
        throw new PackApplyError([
          `solution pack "${pack.manifest.id}" v${pack.manifest.version} rolled back — ${tracking.refusedEdits.length} managed row(s) refused:`,
          ...tracking.refusedEdits.map(
            (e) => `${e.kind} "${e.name}": ${e.reason}`,
          ),
        ]);
      }

      if (!dryRun) {
        await runConfigSqlInTx(tx, pack, tenantId);
        await tx
          .insert(tenantPackVersions)
          .values({
            tenantId,
            packId: pack.manifest.id,
            appliedVersion: pack.manifest.version,
            appliedAt: now,
            appliedBy: ownerUserId,
            rowHashes: tracking.nextHashes,
            lastError: null,
          })
          .onConflictDoUpdate({
            target: [tenantPackVersions.tenantId, tenantPackVersions.packId],
            set: {
              appliedVersion: pack.manifest.version,
              appliedAt: now,
              appliedBy: ownerUserId,
              rowHashes: tracking.nextHashes,
              lastError: null,
            },
            setWhere: sql`${tenantPackVersions.appliedVersion} < EXCLUDED.applied_version`,
          });

        await writeAuditEntry(tx, {
          tenantId,
          actorId: actorSub,
          actorType: "system",
          resourceType: "solution_pack",
          resourceId: tenantId,
          action: "pack.applied",
          metadata: {
            packId: pack.manifest.id,
            version: pack.manifest.version,
            mode: "solution",
            ownerUserId,
            operatorActorSub: actorSub,
            plannedChanges: tracking.plannedChanges,
            refusedEdits: tracking.refusedEdits,
            skippedRows: tracking.skippedRows,
            orphanedRows: tracking.orphanedRows,
            outboundActions,
          },
        });
      }

      if (dryRun) {
        // Run the config SQL for its preview, then throw so the transaction rolls back.
        throw new DryRunRollback({
          skipped: false,
          scheduleRules: scheduleRulesCount,
          automationRules: automationRulesCount,
          configPreview: await previewConfigSqlInTx(tx, pack, tenantId),
        });
      }

      return {
        skipped: false,
        scheduleRules: scheduleRulesCount,
        automationRules: automationRulesCount,
      };
    });
  } catch (err) {
    if (!(err instanceof DryRunRollback)) {
      await recordSolutionApplyFailure(err);
      throw err;
    }
    txResult = err.result;
    // A dry run writes no audit row, but it ran tenant SQL, so leave a trace of who ran it.
    logger.info(
      {
        tenantId,
        packId: pack.manifest.id,
        version: pack.manifest.version,
        actorSub,
        ownerUserId,
        dryRun: true,
      },
      "solution pack dry run",
    );
  }

  async function recordSolutionApplyFailure(err: unknown): Promise<void> {
    if (!dryRun) {
      const lastError = formatLastError(err);
      logger.error(
        {
          err,
          tenantId,
          packId: pack.manifest.id,
          version: pack.manifest.version,
        },
        "solution pack apply failed",
      );
      try {
        await withTenantContext(tenantId, async (tx) => {
          await lockTenantPackWrites(tx, tenantId);
          // An erased owner must not come back as applied_by.
          if (ownerUserId && !(await isStillMember(tx, tenantId, ownerUserId)))
            return;
          await tx
            .insert(tenantPackVersions)
            .values({
              tenantId,
              packId: pack.manifest.id,
              appliedVersion: precheck?.appliedVersion ?? 0,
              appliedAt: now,
              appliedBy: ownerUserId,
              rowHashes: precheck?.rowHashes ?? {},
              lastError,
            })
            .onConflictDoUpdate({
              target: [tenantPackVersions.tenantId, tenantPackVersions.packId],
              set: { lastError },
            });
        });
      } catch (persistErr) {
        logger.warn(
          {
            err: persistErr,
            tenantId,
            packId: pack.manifest.id,
            version: pack.manifest.version,
          },
          "failed to persist last_error on tenant_pack_versions after partial apply failure",
        );
      }
    }
  }

  if (txResult.skipped) {
    // Recover from a prior run where the pack committed but the post-commit
    // platform_admin_audit_log write failed or crashed before completing.
    if (!dryRun) {
      await ensurePlatformAuditRecorded(
        tenantId,
        pack.manifest.id,
        pack.manifest.version,
        actorSub,
        txResult.appliedBy ?? null,
      );
    }
    return {
      tenantId,
      packId: pack.manifest.id,
      packVersion: pack.manifest.version,
      mode: "solution",
      dryRun,
      skipped: true,
      personas: [],
      entities: 0,
      byState: {},
      teams: 0,
      services: 0,
      onCallSchedules: 0,
      scheduleRules: 0,
      automationRules: 0,
      plannedChanges: [],
      refusedEdits: [],
      outboundActions,
    };
  }

  if (!dryRun) {
    try {
      await recordPackAppliedOnce({
        tenantId,
        packId: pack.manifest.id,
        version: pack.manifest.version,
        actorSub,
        metadata: {
          packId: pack.manifest.id,
          version: pack.manifest.version,
          mode: "solution",
          ownerUserId,
        },
      });
    } catch (err) {
      logger.error(
        {
          err,
          tenantId,
          packId: pack.manifest.id,
          version: pack.manifest.version,
        },
        "solution pack applied, but failed to record platform admin audit action",
      );
      throw err;
    }
    logger.info(
      {
        tenantId,
        pack: pack.manifest.id,
        version: pack.manifest.version,
        mode: "solution",
        plannedChanges: tracking.plannedChanges.length,
        refusedEdits: tracking.refusedEdits.length,
      },
      "solution pack applied",
    );
  }

  return {
    tenantId,
    packId: pack.manifest.id,
    packVersion: pack.manifest.version,
    mode: "solution",
    dryRun,
    skipped: false,
    personas: [],
    entities: 0,
    byState: {},
    teams: 0,
    services: 0,
    onCallSchedules: 0,
    scheduleRules: txResult.scheduleRules,
    automationRules: txResult.automationRules,
    plannedChanges: tracking.plannedChanges,
    refusedEdits: tracking.refusedEdits,
    skippedRows: tracking.skippedRows,
    orphanedRows: tracking.orphanedRows,
    outboundActions,
    ...(txResult.configPreview !== undefined
      ? { configPreview: txResult.configPreview }
      : {}),
  };
}

export async function applyPack(
  pack: LoadedPack,
  opts: ApplyOptions,
): Promise<ApplyResult> {
  const { tenantId } = opts;
  const now = opts.now ?? new Date();
  if (pack.manifest.mode === "solution") {
    return applySolutionPack(pack, opts, now);
  }
  await assertApplicableTenant(tenantId, pack.manifest.requiresModules, "demo");

  // Before the config SQL: module-style config deletes and re-inserts workflow states, which must
  // never run over records a previous apply left behind.
  const entityTypeNames = [...new Set(pack.plan.entities.map((e) => e.type))];
  await withTenantContext(tenantId, async (tx) => {
    const existing = await loadTypeInfo(tx, tenantId, entityTypeNames);
    await assertNoExistingRecords(tx, tenantId, existing, entityTypeNames);
  });

  await runConfigSql(pack, tenantId);

  const personas = await bindPersonas(tenantId, pack, opts.personaUsers ?? {});
  const userOf = new Map(personas.map((p) => [p.personaId, p.userId]));
  const admin = personas.find((p) => p.role === "admin") ?? personas[0];
  if (!admin) throw new PackApplyError(["pack has no personas"]);
  const nonAdminUsers = personas
    .filter((p) => p.role !== "admin")
    .map((p) => p.userId);
  const autoPool =
    nonAdminUsers.length > 0 ? nonAdminUsers : personas.map((p) => p.userId);

  const rng = createRng(pack.manifest.rngSeed);
  const expanded = expandEntities(pack.plan.entities, rng);
  const typeNames = [
    ...new Set([
      ...expanded.map((e) => e.type),
      ...pack.plan.scheduleRules.map((r) => r.type),
    ]),
  ];

  const result = await withTenantContext(tenantId, async (tx) => {
    await lockTenantPackWrites(tx, tenantId);
    // assertApplicableTenant ran before the config SQL and the sandbox reset. Look again inside this
    // transaction, so a tenant that stopped being a sandbox in between is not written to.
    const [stillSandbox] = await tx
      .select({ isSandbox: tenants.isSandbox })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!stillSandbox?.isSandbox) {
      throw new PackApplyError([
        "tenant is not a sandbox — demo packs only apply to sandboxes",
      ]);
    }
    for (const { userId } of personas) {
      if (!(await isStillMember(tx, tenantId, userId))) {
        throw new PackApplyError([
          `account "${userId}" is no longer a member of this tenant; run the apply again`,
        ]);
      }
    }
    const types = await loadTypeInfo(tx, tenantId, typeNames);
    const problems = preflightEntities(expanded, types, userOf);
    for (const r of pack.plan.scheduleRules) {
      if (!types.get(r.type)?.workflowId)
        problems.push(
          `schedule rule "${r.name}": type "${r.type}" is missing or has no workflow`,
        );
    }
    if (problems.length > 0) throw new PackApplyError(problems);

    const ctx: ConfigApplyContext = {
      tenantId,
      now,
      userOf,
      actorUserId: admin.userId,
      typeIds: new Map(
        [...types.entries()].map(([name, t]) => [
          name,
          { entityTypeId: t.entityTypeId, workflowId: t.workflowId },
        ]),
      ),
    };

    const { teamIds, serviceIds } = await applyTeamsAndServices(
      tx,
      ctx,
      pack.plan,
    );
    const onCall = await applyOnCall(tx, ctx, pack.plan, teamIds);

    const idOfKey = new Map<string, string>();
    const byState: Record<string, Record<string, number>> = {};
    let auto = 0;
    for (const e of expanded) {
      // preflightEntities has proven the type exists and every transition on the path.
      const info = types.get(e.type) as TypeInfo;
      const createdAt = new Date(now.getTime() + (e.createdOffsetMs ?? 0));
      const dueAt = new Date(
        createdAt.getTime() + (e.dueOffsetMs ?? DEFAULT_DUE_MS),
      );
      const assignedTo = e.assignee.startsWith("persona:")
        ? (userOf.get(e.assignee.slice(8)) as string) // proven by preflightEntities
        : (autoPool[auto++ % autoPool.length] as string); // autoPool is non-empty (personas >= 1)

      const createdByUser =
        e.createdBy !== null ? userOf.get(e.createdBy.slice(8)) : undefined; // proven by preflightEntities

      const fields: Record<string, unknown> = { ...e.fields, title: e.title };
      for (const [field, key] of Object.entries(e.refs)) {
        fields[field] = idOfKey.get(key); // expandEntities only emits keys created earlier
      }

      let instanceId: string;
      let state: string;
      try {
        const instance = await createEntity(tx, tenantId, {
          entityTypeId: info.entityTypeId,
          ...(info.workflowId ? { workflowId: info.workflowId } : {}),
          fields,
          actorId: "system",
          actorType: "system",
          // The engine refuses a past due date at creation; the real dates are written below.
          dueDate: new Date(now.getTime() + DAY_MS).toISOString(),
          severity: e.severity,
          remark: e.remark,
          assignedTo,
          ...(createdByUser ? { createdBy: createdByUser } : {}),
        });
        instanceId = instance.id;
        state = instance.currentState;
        await suppressOutboxEventsWrittenByThisTransaction(tx, tenantId);

        for (const to of e.states) {
          await executeTransition(tx, tenantId, {
            instanceId,
            transitionId: info.transitions.get(`${state}->${to}`) as string, // proven by preflight
            actorId: "system",
            actorRoles: ACTOR_ROLES,
            comment: PACK_COMMENT,
            triggeredBy: "system",
            skipAvScan: env.SKIP_AV_SCAN,
          });
          await suppressOutboxEventsWrittenByThisTransaction(tx, tenantId);
          state = to;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new PackApplyError([`${e.key} (${e.type}): ${message}`]);
      }

      const updatedAt = new Date(
        Math.min(
          now.getTime(),
          createdAt.getTime() + e.states.length * HOURS_PER_HOP_MS,
        ),
      );
      await tx
        .update(entityInstances)
        .set({ createdAt, dueDate: dueAt, updatedAt })
        .where(
          and(
            eq(entityInstances.tenantId, tenantId),
            eq(entityInstances.id, instanceId),
            // ADR-022 Amendment 1: the history shift is guarded in the statement itself, so it can
            // never rewrite the dates of a tenant that is not a sandbox.
            sql`EXISTS (SELECT 1 FROM tenants WHERE tenants.id = ${tenantId} AND tenants.is_sandbox)`,
          ),
        );

      idOfKey.set(e.key, instanceId);
      const perType = (byState[e.type] ??= {});
      perType[state] = (perType[state] ?? 0) + 1;
    }

    const ruleCount = await applyScheduleRules(
      tx,
      ctx,
      pack.plan,
      teamIds,
      serviceIds,
    );
    const automationCount = await applyAutomationRules(tx, ctx, pack.plan);
    await suppressOutboxEventsWrittenByThisTransaction(tx, tenantId);

    return {
      entities: expanded.length,
      byState,
      teams: teamIds.size,
      services: serviceIds.size,
      onCallSchedules: onCall,
      scheduleRules: ruleCount,
      automationRules: automationCount,
    };
  });

  logger.info(
    {
      tenantId,
      pack: pack.manifest.id,
      version: pack.manifest.version,
      entities: result.entities,
    },
    "demo pack applied",
  );
  return {
    tenantId,
    packId: pack.manifest.id,
    packVersion: pack.manifest.version,
    personas,
    ...result,
  };
}
