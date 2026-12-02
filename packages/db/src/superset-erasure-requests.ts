import { and, eq, ne, or, sql } from "drizzle-orm";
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
  },
): Promise<void> {
  const { target } = input;
  const now = new Date();
  await tx
    .insert(supersetErasureRequests)
    .values({
      tenantId: input.tenantId,
      kind: target.kind,
      subject: target.kind === "user" ? target.subject : null,
      subjectHash: target.kind === "user" ? target.subjectHash : null,
      requestedAt: input.requestedAt,
    })
    .onConflictDoUpdate({
      target: [
        supersetErasureRequests.tenantId,
        supersetErasureRequests.kind,
        supersetErasureRequests.subjectHash,
      ],
      targetWhere: NOT_COMPLETED,
      set: {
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
