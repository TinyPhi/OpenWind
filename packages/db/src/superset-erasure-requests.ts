import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { DbOrTx } from "./middleware.js";
import {
  supersetErasureRequests,
  type SupersetErasureRequestSummary,
} from "./schema/superset-erasure-requests.js";

// Helpers for superset_erasure_requests (#1212, docs/specs/superset-erasure-requests.md). They take a
// transaction in the tenant's context: the table is under row-level security and app_user cannot
// DELETE. Each is idempotent.

const NOT_COMPLETED = sql`state <> 'completed'`;

export type SupersetErasureRequestTarget =
  | { kind: "user"; subject: string; subjectHash: string }
  | { kind: "tenant" };

/**
 * Records that Superset owes an erasure. A request that is still owed for the same person (or tenant)
 * is kept, with its earlier requested_at and breached_at: the 30-day clock does not restart. Asking
 * again stamps renewed_at, so the job that was already running cannot close a later erasure it never
 * covered. One that had failed is reopened, because the same debt is being asked for again.
 */
export async function openSupersetErasureRequest(
  tx: DbOrTx,
  input: {
    tenantId: string;
    target: SupersetErasureRequestTarget;
    requestedAt: Date;
    /**
     * Superset's Stage 2 state could not be confirmed when this was asked for. A request that is
     * asked for again with this false (Superset really holds the account) loses the flag for good.
     */
    openedUnverified?: boolean;
  },
): Promise<void> {
  const { target } = input;
  const openedUnverified = input.openedUnverified ?? false;
  const now = new Date();
  await tx
    .insert(supersetErasureRequests)
    .values({
      tenantId: input.tenantId,
      kind: target.kind,
      subject: target.kind === "user" ? target.subject : null,
      subjectHash: target.kind === "user" ? target.subjectHash : null,
      requestedAt: input.requestedAt,
      openedUnverified,
    })
    .onConflictDoUpdate({
      target: [
        supersetErasureRequests.tenantId,
        supersetErasureRequests.kind,
        supersetErasureRequests.subjectHash,
      ],
      targetWhere: NOT_COMPLETED,
      set: {
        // A failed request means a job already ran against Superset, so it held the account: reopened,
        // it is no longer closable by the sweep. Otherwise one ask in mode full clears the flag for good.
        openedUnverified: sql`CASE WHEN ${supersetErasureRequests.state} = 'failed' THEN false ELSE ${supersetErasureRequests.openedUnverified} AND ${openedUnverified}::boolean END`,
        state: sql`CASE WHEN ${supersetErasureRequests.state} = 'failed' THEN 'open' ELSE ${supersetErasureRequests.state} END`,
        failedAt: sql`CASE WHEN ${supersetErasureRequests.state} = 'failed' THEN NULL ELSE ${supersetErasureRequests.failedAt} END`,
        renewedAt: now,
        updatedAt: now,
      },
    });
}

/**
 * Marks the request failed after its job spent its retries, and returns how many it marked (the first
 * failed_at is kept). It never creates a row: a completed request holds no identifier, so a late
 * failure of a duplicate job could not tell that the person's debt is already paid and would put their
 * id back. An erasure queued before requests existed is covered by migration 0171's backfill.
 */
export async function failSupersetErasureRequest(
  tx: DbOrTx,
  input: {
    tenantId: string;
    target: SupersetErasureRequestTarget;
    failedAt: Date;
  },
): Promise<number> {
  const { target } = input;
  const marked = await tx
    .update(supersetErasureRequests)
    .set({
      state: "failed",
      failedAt: sql`coalesce(${supersetErasureRequests.failedAt}, ${input.failedAt.toISOString()}::timestamptz)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(supersetErasureRequests.tenantId, input.tenantId),
        ne(supersetErasureRequests.state, "completed"),
        eq(supersetErasureRequests.kind, target.kind),
        target.kind === "user"
          ? eq(supersetErasureRequests.subjectHash, target.subjectHash)
          : sql`true`,
      ),
    )
    .returning({ id: supersetErasureRequests.id });
  return marked.length;
}

/**
 * Closes what a finished erasure job covered, and drops the identifier. A user job closes that
 * person's request; a tenant job closes the tenant's request and every user request of the tenant,
 * since a finished tenant erasure removes all of the tenant's Superset accounts. Only requests made or
 * asked for again at or before `erasedAt` (when Superset finished) are closed: a person erased again
 * afterwards still owes. Returns how many were closed.
 */
export async function closeSupersetErasureRequests(
  tx: DbOrTx,
  input: {
    tenantId: string;
    target: SupersetErasureRequestTarget;
    erasedAt: Date;
    completedAt: Date;
    summary: SupersetErasureRequestSummary;
  },
): Promise<number> {
  const { target } = input;
  const covered =
    target.kind === "user"
      ? and(
          eq(supersetErasureRequests.kind, "user"),
          eq(supersetErasureRequests.subjectHash, target.subjectHash),
        )
      : or(
          eq(supersetErasureRequests.kind, "tenant"),
          eq(supersetErasureRequests.kind, "user"),
        );
  const closed = await tx
    .update(supersetErasureRequests)
    .set({
      state: "completed",
      completedAt: input.completedAt,
      summary: input.summary,
      subject: null,
      subjectHash: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(supersetErasureRequests.tenantId, input.tenantId),
        ne(supersetErasureRequests.state, "completed"),
        // An untyped Date parameter cannot be serialised here (no column to take its type from).
        sql`coalesce(${supersetErasureRequests.renewedAt}, ${supersetErasureRequests.requestedAt}) <= ${input.erasedAt.toISOString()}::timestamptz`,
        covered,
      ),
    )
    .returning({ id: supersetErasureRequests.id });
  return closed.length;
}

export interface OwedSupersetErasureRequest {
  id: string;
  kind: "user" | "tenant";
  /** The Zitadel user id; null for a tenant request. */
  subject: string | null;
  /** auditResourceId(subject); null for a tenant request. */
  subjectHash: string | null;
  requestedAt: Date;
  state: "open" | "failed";
  breachedAt: Date | null;
}

/**
 * One tenant's requests that are still owed, in one state, oldest first. The reconcile sweep reads
 * `open` ones to re-queue and `failed` ones to count; they are read apart so a pile of failed ones
 * cannot fill the batch and starve the rows that still need a retry. No look-back window: a request
 * stays listed until it is completed (#1217).
 */
export async function listOwedSupersetErasureRequests(
  tx: DbOrTx,
  input: { tenantId: string; state: "open" | "failed"; limit: number },
): Promise<OwedSupersetErasureRequest[]> {
  const rows = await tx
    .select({
      id: supersetErasureRequests.id,
      kind: supersetErasureRequests.kind,
      subject: supersetErasureRequests.subject,
      subjectHash: supersetErasureRequests.subjectHash,
      requestedAt: supersetErasureRequests.requestedAt,
      breachedAt: supersetErasureRequests.breachedAt,
    })
    .from(supersetErasureRequests)
    .where(
      and(
        eq(supersetErasureRequests.tenantId, input.tenantId),
        eq(supersetErasureRequests.state, input.state),
      ),
    )
    .orderBy(asc(supersetErasureRequests.requestedAt))
    .limit(input.limit);
  return rows.map((r) => ({ ...r, state: input.state }));
}

/**
 * Stamps breached_at on the given requests that have none yet, and returns the ones it stamped, so a
 * caller writes its audit trail for exactly those even if two sweeps overlap.
 */
export async function markSupersetErasureRequestsBreached(
  tx: DbOrTx,
  input: { tenantId: string; ids: readonly string[]; breachedAt: Date },
): Promise<OwedSupersetErasureRequest[]> {
  if (input.ids.length === 0) return [];
  const rows = await tx
    .update(supersetErasureRequests)
    .set({ breachedAt: input.breachedAt, updatedAt: new Date() })
    .where(
      and(
        eq(supersetErasureRequests.tenantId, input.tenantId),
        inArray(supersetErasureRequests.id, [...input.ids]),
        isNull(supersetErasureRequests.breachedAt),
        ne(supersetErasureRequests.state, "completed"),
      ),
    )
    .returning({
      id: supersetErasureRequests.id,
      kind: supersetErasureRequests.kind,
      subject: supersetErasureRequests.subject,
      subjectHash: supersetErasureRequests.subjectHash,
      requestedAt: supersetErasureRequests.requestedAt,
      state: supersetErasureRequests.state,
      breachedAt: supersetErasureRequests.breachedAt,
    });
  return rows.flatMap((r) =>
    r.state === "completed" ? [] : [{ ...r, state: r.state }],
  );
}

export interface ClosedUnverifiedRequest {
  id: string;
  kind: "user" | "tenant";
  /** auditResourceId(subject), read before it is cleared; null for a tenant request. */
  subjectHash: string | null;
}

/**
 * The confirmed-off close (#1217). Closes the tenant's requests that are still `open`, were opened
 * while Superset's state was unverified, and were made (or asked for again) at or before `erasedAt`,
 * and clears their user ids. A request opened in mode full, a `failed` one and one made by the backfill
 * are never touched: Superset reporting Stage 2 off now says nothing about accounts that already exist.
 * Returns what it closed, with the subject hash taken before it was cleared, so the caller can leave
 * an audit row that names the hash and not the user id.
 */
export async function closeUnverifiedSupersetErasureRequests(
  tx: DbOrTx,
  input: {
    tenantId: string;
    erasedAt: Date;
    completedAt: Date;
    summary: SupersetErasureRequestSummary;
    /** At most this many, oldest first: one sweep must not hold a long transaction. The next sweep takes the rest. */
    limit: number;
  },
): Promise<ClosedUnverifiedRequest[]> {
  const candidates = await tx
    .select({
      id: supersetErasureRequests.id,
      kind: supersetErasureRequests.kind,
      subjectHash: supersetErasureRequests.subjectHash,
    })
    .from(supersetErasureRequests)
    .where(
      and(
        eq(supersetErasureRequests.tenantId, input.tenantId),
        eq(supersetErasureRequests.state, "open"),
        eq(supersetErasureRequests.openedUnverified, true),
        // An untyped Date parameter cannot be serialised here (no column to take its type from).
        sql`coalesce(${supersetErasureRequests.renewedAt}, ${supersetErasureRequests.requestedAt}) <= ${input.erasedAt.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(supersetErasureRequests.requestedAt))
    .for("update")
    .limit(input.limit);
  if (candidates.length === 0) return [];
  // The same predicates again: a request that was asked for again or closed since the read is left alone.
  const closed = await tx
    .update(supersetErasureRequests)
    .set({
      state: "completed",
      completedAt: input.completedAt,
      summary: input.summary,
      subject: null,
      subjectHash: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(supersetErasureRequests.tenantId, input.tenantId),
        inArray(
          supersetErasureRequests.id,
          candidates.map((c) => c.id),
        ),
        eq(supersetErasureRequests.state, "open"),
        eq(supersetErasureRequests.openedUnverified, true),
        // Repeated so a caller that is not in a transaction (the row lock above would then end at
        // once) still cannot close a request that was asked for again since the read.
        sql`coalesce(${supersetErasureRequests.renewedAt}, ${supersetErasureRequests.requestedAt}) <= ${input.erasedAt.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: supersetErasureRequests.id });
  const done = new Set(closed.map((c) => c.id));
  return candidates.filter((c) => done.has(c.id));
}

/**
 * Clears the opened-unverified flag on the tenant's requests that are still owed. The sweep calls it
 * in mode full: Superset is then expected to hold accounts (Stage 2 is on), the sweep re-queues the
 * erasure against it, and a later "Stage 2 is off" must not be able to close what it is retrying.
 * Returns how many it cleared.
 */
export async function clearSupersetErasureUnverifiedFlag(
  tx: DbOrTx,
  input: { tenantId: string },
): Promise<number> {
  const cleared = await tx
    .update(supersetErasureRequests)
    .set({ openedUnverified: false, updatedAt: new Date() })
    .where(
      and(
        eq(supersetErasureRequests.tenantId, input.tenantId),
        eq(supersetErasureRequests.openedUnverified, true),
        ne(supersetErasureRequests.state, "completed"),
      ),
    )
    .returning({ id: supersetErasureRequests.id });
  return cleared.length;
}
