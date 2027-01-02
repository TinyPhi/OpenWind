import {
  pgTable,
  uuid,
  text,
  timestamp,
  index,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { tenants, registeredServices } from "./platform.js";
import { entityInstances } from "./entity-engine.js";

/**
 * unmatchedPeople — integration contract T10 (#1606, R12, V7):
 * records emails sent by a source service (as assignee or performedBy) that
 * did not match exactly one verified org-directory person.
 */
export const unmatchedPeople = pgTable(
  "unmatched_people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    kind: text("kind", { enum: ["assignee", "performed_by"] }).notNull(),
    sourceServiceId: uuid("source_service_id"),
    workItemId: uuid("work_item_id")
      .notNull()
      .references(() => entityInstances.id, { onDelete: "cascade" }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedUserId: text("resolved_user_id"),
    resolvedBy: text("resolved_by"),
  },
  (t) => ({
    tenantIdx: index("unmatched_people_tenant_idx").on(t.tenantId),
    unresolvedIdx: index("unmatched_people_unresolved_idx").on(
      t.tenantId,
      t.resolvedAt,
      t.firstSeenAt,
    ),
    emailUnresolvedIdx: index("unmatched_people_email_unresolved_idx")
      .on(t.tenantId, sql`lower(${t.email})`)
      .where(sql`${t.resolvedAt} IS NULL`),
    serviceFk: foreignKey({
      name: "unmatched_people_service_fk",
      columns: [t.tenantId, t.sourceServiceId],
      foreignColumns: [registeredServices.tenantId, registeredServices.id],
    }).onDelete("set null"),
  }),
);
