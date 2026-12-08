import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  jsonb,
  boolean,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// What Superset still owes the platform to erase (#1212, docs/specs/superset-erasure-requests.md).
// Not an audit table: the 90-day access-log retention sweep has no grant on it. Migration 0170 also
// holds the CHECKs (a completed row has no identifier) and makes the unique index NULLS NOT DISTINCT,
// which the Drizzle index builder cannot express; the migration is the source of truth.
export type SupersetErasureRequestSummary = Record<string, number | string>;

export const supersetErasureRequests = pgTable(
  "superset_erasure_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    kind: text("kind").$type<"user" | "tenant">().notNull(),
    subject: text("subject"),
    subjectHash: uuid("subject_hash"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    renewedAt: timestamp("renewed_at", { withTimezone: true }),
    // Opened while Superset's Stage 2 state could not be confirmed (migration 0172). Only such a
    // request may be closed by the sweep when Superset later reports Stage 2 off.
    openedUnverified: boolean("opened_unverified").default(false).notNull(),
    state: text("state")
      .$type<"open" | "failed" | "completed">()
      .default("open")
      .notNull(),
    breachedAt: timestamp("breached_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    summary: jsonb("summary").$type<SupersetErasureRequestSummary>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    owedUnique: uniqueIndex("superset_erasure_requests_owed_unique")
      .on(t.tenantId, t.kind, t.subjectHash)
      .where(sql`${t.state} <> 'completed'`),
    owedIdx: index("superset_erasure_requests_owed_idx")
      .on(t.tenantId, t.requestedAt)
      .where(sql`${t.state} <> 'completed'`),
  }),
);

export type SupersetErasureRequestRow =
  typeof supersetErasureRequests.$inferSelect;
