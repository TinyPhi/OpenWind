/**
 * Admin Schedule Rules CRUD + executions + next-fires dry-run —
 * docs/specs/temporal-scheduler.md T4-T8, R1, R4-R6, docs/temporal-
 * scheduler-design.md §2.1-2.3.
 *
 * All routes admin-only (§C: "admin role required for all schedule rule
 * writes" -- this repo also keeps reads admin-only here, unlike labels,
 * since schedule rules are an authoring surface with no agent-facing
 * consumer today; revisit if an agent-facing "upcoming scheduled tickets"
 * view is ever built).
 *
 * template.fields is intentionally NOT deep-validated against the entity
 * type's field schema at write time here -- that logic lives inside
 * @platform/entity-engine's createEntity (no public standalone
 * validateFields export), and the design doc's own "validated... at rule
 * creation AND at fire time" language treats fire-time validation (Phase 3
 * worker calling createEntity for real) as the authoritative check. Write
 * time here validates the template's structural shape (TemplateSchema) and
 * its cross-tenant refs (team_id/service_id/assignee_id/workflow_id/
 * entity_type_id) only.
 */

import { Hono } from "hono";
import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { and, eq, lt, or, isNull, desc, sql } from "drizzle-orm";
import type { AuthContext } from "@platform/auth";
import { requireAuth, requireRole } from "@platform/auth";
import {
  db,
  withTenantContext,
  scheduleRules,
  scheduleExecutions,
  entityInstances,
  entityTypes,
  workflows,
} from "@platform/db";
import type { DbOrTx } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { env } from "@platform/config";
import {
  validateCronExpr,
  assertMinFireInterval,
  computeNextFireAt,
  getNextFires,
  describeCronExpr,
  isValidTimezone,
  TemplateSchema,
  ScheduleRuleFieldsSchema,
  validateScheduleRuleRefs,
  InvalidCronExpressionError,
  CronIntervalTooShortError,
} from "@platform/scheduler";
import { logger } from "@platform/logger";
import { ensureTenantMembers } from "../../lib/ensure-user-refs.js";

type Vars = { Variables: { auth: AuthContext } };

const router = new Hono<Vars>();

router.use("*", requireAuth(db));

const RuleIdParamSchema = z.object({ id: z.guid() });

const ListRulesQuerySchema = z.object({
  status: z.enum(["active", "paused", "archived"]).optional(),
  includeDeleted: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  cursor: z.guid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const CreateRuleSchema = ScheduleRuleFieldsSchema.extend({
  // Optional so the client never has to guess/supply it -- resolveEntityTypeId
  // resolves it server-side, the single source of truth for "which entity
  // type", rather than a client-side lookup against a possibly-paginated
  // list (2026-09-22 incident: admin-ui's entity-types list is paginated, so
  // a client-side `find(name === "ticket")` could silently miss it and fall
  // back to the wrong entity type entirely). A rule targets whatever entity
  // type its own workflowId belongs to -- same as manual creation via
  // record-create.tsx, which is not restricted to "ticket" either
  // (docs/specs/schedule-rules-mandate-fields.md R7, 2026-09-22 direction
  // change). Team assignment works for every entity type: the resolve_oncall
  // automation rules are unscoped (migration 0153, owner decision 2026-10-19)
  // and ship with the core helpdesk module, so every tenant has them.
  entityTypeId: z.guid().optional(),
  workflowId: z.guid().optional(),
  template: TemplateSchema,
});

/** Resolves the tenant's "ticket" entity type -- own tenant row or a
 * global/system template row (tenant_id IS NULL), matching entity_types'
 * nullable-tenant "system template" semantics (ADR-007) and the same
 * own-tenant-or-global check validateScheduleRuleRefs performs. Used as the
 * final fallback when a rule has no workflowId to derive an entity type
 * from at all. */
async function resolveTicketEntityTypeId(
  tx: DbOrTx,
  tenantId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(
      and(
        eq(entityTypes.name, "ticket"),
        or(eq(entityTypes.tenantId, tenantId), isNull(entityTypes.tenantId)),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * Resolves the entity type a schedule rule should create: explicit
 * entityTypeId if given (back-compat / API completeness), else the chosen
 * workflow's own entityTypeId (2026-09-22 direction: derive from workflow,
 * matching manual creation's own model rather than hardcoding "ticket"),
 * else the tenant's "ticket" entity type as the final default when no
 * workflow is selected at all.
 */
async function resolveEntityTypeId(
  tx: DbOrTx,
  tenantId: string,
  explicitEntityTypeId: string | undefined,
  workflowId: string | undefined,
): Promise<string | null> {
  if (explicitEntityTypeId) return explicitEntityTypeId;
  if (workflowId) {
    const [wf] = await tx
      .select({ entityTypeId: workflows.entityTypeId })
      .from(workflows)
      .where(
        and(
          eq(workflows.id, workflowId),
          or(eq(workflows.tenantId, tenantId), isNull(workflows.tenantId)),
        ),
      )
      .limit(1);
    if (wf) return wf.entityTypeId;
  }
  return resolveTicketEntityTypeId(tx, tenantId);
}

const UpdateRuleSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  // null clears the description or the workflow; leaving it out keeps what is stored.
  description: z.string().trim().max(2000).nullable().optional(),
  cronExpr: z.string().min(1).optional(),
  timezone: z.string().min(1).optional(),
  workflowId: z.guid().nullable().optional(),
  catchUp: z.boolean().optional(),
  template: TemplateSchema.optional(),
  status: z.enum(["active", "paused", "archived"]).optional(),
});

const ExecutionsQuerySchema = z.object({
  status: z.enum(["success", "failed", "skipped"]).optional(),
  cursor: z.guid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const NextFiresQuerySchema = z.object({
  count: z.coerce.number().int().min(1).max(20).default(5),
});

function nullToUndefined<T>(value: T | null): T | undefined {
  // `??` can't replace this: `value ?? undefined` is flagged as a
  // needless no-op by the linter's generic-type inference (T could be
  // `null` itself, so it can't prove `value` is nullable at all) even
  // though the runtime behavior differs (null !== undefined downstream
  // for exactOptionalPropertyTypes callers). The explicit check is correct.
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
  return value === null ? undefined : value;
}

function isUniqueViolation(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === "object" &&
    "cause" in err &&
    err.cause &&
    typeof err.cause === "object" &&
    "code" in err.cause &&
    err.cause.code === "23505",
  );
}

function serializeRule(
  row: typeof scheduleRules.$inferSelect,
): typeof scheduleRules.$inferSelect & { cronHuman: string | null } {
  return { ...row, cronHuman: describeCronExpr(row.cronExpr) };
}

// GET /admin/schedule-rules
router.get(
  "/",
  requireRole("admin"),
  zValidator("query", ListRulesQuerySchema),
  async (c) => {
    const auth = c.get("auth");
    const { status, includeDeleted, cursor, limit } = c.req.valid("query");

    try {
      const result = await withTenantContext(auth.tenantId, async (tx) => {
        const conditions = [eq(scheduleRules.tenantId, auth.tenantId)];
        if (!includeDeleted) conditions.push(isNull(scheduleRules.deletedAt));
        if (status) conditions.push(eq(scheduleRules.status, status));
        if (cursor) {
          // createdAt as text: a JS Date drops its microseconds, and the cursor's own row would
          // then come after the cursor and be listed again.
          const [cursorRow] = await tx
            .select({
              createdAt: sql<string>`${scheduleRules.createdAt}::text`,
              id: scheduleRules.id,
            })
            .from(scheduleRules)
            .where(
              and(
                eq(scheduleRules.id, cursor),
                eq(scheduleRules.tenantId, auth.tenantId),
              ),
            )
            .limit(1);
          if (cursorRow) {
            conditions.push(
              sql`(${scheduleRules.createdAt}, ${scheduleRules.id}) > (${cursorRow.createdAt}::timestamptz, ${cursorRow.id}::uuid)`,
            );
          }
        }
        const rows = await tx
          .select()
          .from(scheduleRules)
          .where(and(...conditions))
          .orderBy(scheduleRules.createdAt, scheduleRules.id)
          .limit(limit + 1);

        const hasMore = rows.length > limit;
        const entries = hasMore ? rows.slice(0, limit) : rows;
        const nextCursor =
          hasMore && entries.length > 0
            ? (entries[entries.length - 1]?.id ?? null)
            : null;
        return { entries, nextCursor };
      });

      return c.json({
        data: result.entries.map(serializeRule),
        meta: {
          hasMore: result.nextCursor !== null,
          nextCursor: result.nextCursor,
        },
      });
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId },
        "listScheduleRules failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// GET /admin/schedule-rules/:id
router.get(
  "/:id",
  requireRole("admin"),
  zValidator("param", RuleIdParamSchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");

    try {
      const [row] = await withTenantContext(auth.tenantId, (tx) =>
        tx
          .select()
          .from(scheduleRules)
          .where(
            and(
              eq(scheduleRules.id, id),
              eq(scheduleRules.tenantId, auth.tenantId),
              isNull(scheduleRules.deletedAt),
            ),
          )
          .limit(1),
      );

      if (!row) {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule rule not found" },
          404,
        );
      }
      return c.json({ data: serializeRule(row) });
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, ruleId: id },
        "getScheduleRule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// POST /admin/schedule-rules
router.post(
  "/",
  requireRole("admin"),
  zValidator("json", CreateRuleSchema),
  async (c) => {
    const auth = c.get("auth");
    const input = c.req.valid("json");

    if (!isValidTimezone(input.timezone)) {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: "Validation failed",
          fields: [{ field: "timezone", message: "Invalid IANA timezone" }],
        },
        422,
      );
    }

    let nextFireAt: Date;
    try {
      validateCronExpr(input.cronExpr);
      assertMinFireInterval(
        input.cronExpr,
        input.timezone,
        env.SCHEDULE_MIN_INTERVAL_MINUTES,
      );
      nextFireAt = computeNextFireAt(input.cronExpr, input.timezone);
    } catch (err) {
      if (
        err instanceof InvalidCronExpressionError ||
        err instanceof CronIntervalTooShortError
      ) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: [{ field: "cronExpr", message: err.message }],
          },
          422,
        );
      }
      throw err;
    }

    try {
      const result = await withTenantContext(auth.tenantId, async (tx) => {
        const entityTypeId = await resolveEntityTypeId(
          tx,
          auth.tenantId,
          input.entityTypeId,
          input.workflowId,
        );
        if (!entityTypeId) {
          return { status: "no_ticket_type" as const };
        }

        // The user picker lists every org member; one who has never signed in has no
        // tenant_users row yet, which validateScheduleRuleRefs checks against.
        if (input.template.assignedTo) {
          await ensureTenantMembers(
            tx,
            auth.tenantId,
            [input.template.assignedTo],
            auth.orgId,
          );
        }
        const refErrors = await validateScheduleRuleRefs(tx, auth.tenantId, {
          entityTypeId,
          workflowId: input.workflowId,
          template: input.template,
        });
        if (refErrors.length > 0) {
          return { status: "invalid" as const, refErrors };
        }

        const [row] = await tx
          .insert(scheduleRules)
          .values({
            tenantId: auth.tenantId,
            name: input.name,
            description: input.description,
            cronExpr: input.cronExpr,
            timezone: input.timezone,
            entityTypeId,
            workflowId: input.workflowId,
            template: input.template,
            catchUp: input.catchUp,
            nextFireAt,
            createdBy: auth.userId,
          })
          .returning();
        if (row) {
          await writeAuditEntry(tx, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            actorType: "user",
            resourceType: "schedule_rule",
            resourceId: row.id,
            action: "created",
            afterSnapshot: {
              name: row.name,
              cronExpr: row.cronExpr,
              timezone: row.timezone,
              status: row.status,
            },
          });
        }
        return { status: "created" as const, row };
      });

      if (result.status === "no_ticket_type") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: [
              {
                field: "entityTypeId",
                message: "No ticket entity type found for this tenant",
              },
            ],
          },
          422,
        );
      }
      if (result.status === "invalid") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: result.refErrors,
          },
          422,
        );
      }
      if (!result.row) {
        logger.error(
          { tenantId: auth.tenantId },
          "createScheduleRule returned no row",
        );
        return c.json(
          { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
          500,
        );
      }
      return c.json({ data: serializeRule(result.row) }, 201);
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        return c.json(
          {
            error: "CONFLICT",
            message: "A schedule rule with this name already exists",
          },
          409,
        );
      }
      logger.error(
        { err, tenantId: auth.tenantId },
        "createScheduleRule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// PATCH /admin/schedule-rules/:id
router.patch(
  "/:id",
  requireRole("admin"),
  zValidator("param", RuleIdParamSchema),
  zValidator("json", UpdateRuleSchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");

    if (input.timezone && !isValidTimezone(input.timezone)) {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: "Validation failed",
          fields: [{ field: "timezone", message: "Invalid IANA timezone" }],
        },
        422,
      );
    }
    if (input.cronExpr) {
      try {
        validateCronExpr(input.cronExpr);
      } catch (err) {
        if (err instanceof InvalidCronExpressionError) {
          return c.json(
            {
              error: "VALIDATION_ERROR",
              message: "Validation failed",
              fields: [{ field: "cronExpr", message: err.message }],
            },
            422,
          );
        }
        throw err;
      }
    }

    try {
      const result = await withTenantContext(auth.tenantId, async (tx) => {
        const [existing] = await tx
          .select()
          .from(scheduleRules)
          .where(
            and(
              eq(scheduleRules.id, id),
              eq(scheduleRules.tenantId, auth.tenantId),
              isNull(scheduleRules.deletedAt),
            ),
          )
          .limit(1);
        if (!existing) return { status: "not_found" as const };

        if (existing.status === "archived" && input.status !== undefined) {
          return { status: "archived_terminal" as const };
        }

        // Checked here, not before the transaction, so it uses the stored timezone when the
        // request does not change it. The tick's own thinning is the guarantee; this is feedback.
        if (input.cronExpr !== undefined) {
          try {
            assertMinFireInterval(
              input.cronExpr,
              input.timezone ?? existing.timezone,
              env.SCHEDULE_MIN_INTERVAL_MINUTES,
            );
          } catch (err) {
            if (err instanceof CronIntervalTooShortError) {
              return {
                status: "invalid" as const,
                refErrors: [{ field: "cronExpr", message: err.message }],
              };
            }
            throw err;
          }
        }

        // If the workflow is changing, the stored entityTypeId must follow
        // it (2026-09-22 direction: entity type is derived from the
        // workflow) -- otherwise a rule's entityTypeId could silently stay
        // pinned to its OLD workflow's entity type after moving to a new
        // workflow on a different one, reintroducing the exact
        // entity-type/workflow mismatch this whole change exists to fix.
        // Taking the workflow off re-resolves too, as on create; a rule that never had one keeps
        // the type it was made with.
        const workflowChanges =
          !!input.workflowId ||
          (input.workflowId === null && existing.workflowId !== null);
        const resolvedEntityTypeId = workflowChanges
          ? await resolveEntityTypeId(
              tx,
              auth.tenantId,
              undefined,
              input.workflowId ?? undefined,
            )
          : null;
        if (workflowChanges && !input.workflowId && !resolvedEntityTypeId) {
          return {
            status: "invalid" as const,
            refErrors: [
              {
                field: "workflowId",
                message: "No ticket entity type found for this tenant",
              },
            ],
          };
        }
        const effectiveEntityTypeId =
          resolvedEntityTypeId ?? existing.entityTypeId;

        if (input.template || workflowChanges) {
          const effectiveWorkflowId = nullToUndefined(
            input.workflowId === undefined
              ? existing.workflowId
              : input.workflowId,
          );
          if (input.template?.assignedTo) {
            await ensureTenantMembers(
              tx,
              auth.tenantId,
              [input.template.assignedTo],
              auth.orgId,
            );
          }
          const refErrors = await validateScheduleRuleRefs(tx, auth.tenantId, {
            entityTypeId: effectiveEntityTypeId,
            workflowId: effectiveWorkflowId,
            template:
              (input.template as
                | {
                    teamId?: string;
                    service_id?: string;
                    assignedTo?: string;
                  }
                | undefined) ??
              (existing.template as {
                teamId?: string;
                service_id?: string;
                assignedTo?: string;
              }),
          });
          if (refErrors.length > 0) {
            return { status: "invalid" as const, refErrors };
          }
        }

        // Recompute next_fire_at if the schedule itself changed, or as part
        // of a paused->active resume (R4).
        const cronExpr = input.cronExpr ?? existing.cronExpr;
        const timezone = input.timezone ?? existing.timezone;
        let auditAction:
          | "updated"
          | "schedule.rule_paused"
          | "schedule.rule_resumed"
          | "schedule.rule_archived" = "updated";
        let nextFireAtUpdate: Date | null | undefined;

        if (input.status === "paused") {
          nextFireAtUpdate = null;
          auditAction = "schedule.rule_paused";
        } else if (input.status === "archived") {
          nextFireAtUpdate = null;
          auditAction = "schedule.rule_archived";
        } else if (input.status === "active" && existing.status === "paused") {
          nextFireAtUpdate = computeNextFireAt(cronExpr, timezone);
          auditAction = "schedule.rule_resumed";
        } else if (input.cronExpr || input.timezone) {
          nextFireAtUpdate = computeNextFireAt(cronExpr, timezone);
        }

        const [row] = await tx
          .update(scheduleRules)
          .set({
            ...input,
            ...(workflowChanges ? { entityTypeId: effectiveEntityTypeId } : {}),
            updatedAt: new Date(),
            ...(nextFireAtUpdate !== undefined
              ? { nextFireAt: nextFireAtUpdate }
              : {}),
          })
          .where(
            and(
              eq(scheduleRules.id, id),
              eq(scheduleRules.tenantId, auth.tenantId),
              isNull(scheduleRules.deletedAt),
            ),
          )
          .returning();
        if (row) {
          await writeAuditEntry(tx, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            actorType: "user",
            resourceType: "schedule_rule",
            resourceId: row.id,
            action: auditAction,
            beforeSnapshot: { status: existing.status },
            afterSnapshot: { status: row.status },
          });
        }
        return { status: "updated" as const, row };
      });

      if (result.status === "not_found") {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule rule not found" },
          404,
        );
      }
      if (result.status === "archived_terminal") {
        return c.json(
          {
            error: "CONFLICT",
            message: "An archived schedule rule cannot change status",
          },
          409,
        );
      }
      if (result.status === "invalid") {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: result.refErrors,
          },
          422,
        );
      }
      if (!result.row) {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule rule not found" },
          404,
        );
      }
      return c.json({ data: serializeRule(result.row) });
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        return c.json(
          {
            error: "CONFLICT",
            message: "A schedule rule with this name already exists",
          },
          409,
        );
      }
      logger.error(
        { err, tenantId: auth.tenantId, ruleId: id },
        "updateScheduleRule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// DELETE /admin/schedule-rules/:id — pauses first (next_fire_at = null,
// status = 'paused'), then soft-deletes (design doc §2.1).
router.delete(
  "/:id",
  requireRole("admin"),
  zValidator("param", RuleIdParamSchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");

    try {
      const [row] = await withTenantContext(auth.tenantId, async (tx) => {
        const [deleted] = await tx
          .update(scheduleRules)
          .set({
            status: "paused",
            nextFireAt: null,
            deletedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(scheduleRules.id, id),
              eq(scheduleRules.tenantId, auth.tenantId),
              isNull(scheduleRules.deletedAt),
            ),
          )
          .returning({ id: scheduleRules.id, name: scheduleRules.name });
        if (deleted) {
          await writeAuditEntry(tx, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            actorType: "user",
            resourceType: "schedule_rule",
            resourceId: deleted.id,
            action: "deleted",
            beforeSnapshot: { name: deleted.name },
          });
        }
        return [deleted] as const;
      });

      if (!row) {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule rule not found" },
          404,
        );
      }
      return c.body(null, 204);
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, ruleId: id },
        "deleteScheduleRule failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// GET /admin/schedule-rules/:id/executions
router.get(
  "/:id/executions",
  requireRole("admin"),
  zValidator("param", RuleIdParamSchema),
  zValidator("query", ExecutionsQuerySchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");
    const { status, cursor, limit } = c.req.valid("query");

    try {
      const result = await withTenantContext(auth.tenantId, async (tx) => {
        // Deliberately NOT filtered by isNull(scheduleRules.deletedAt), unlike
        // every other :id-scoped endpoint on this router (PR #595 review, B1).
        // Execution history must stay retrievable after a rule is archived/
        // soft-deleted -- same reasoning as schedule_executions being
        // append-only and on_call_schedules' audit entries remaining
        // resolvable after admin deletion (docs/specs/oncall-routing.md §V).
        // A soft-deleted rule's past runs are real history, not orphaned
        // data; only the rule ITSELF becomes invisible via GET /:id.
        const [rule] = await tx
          .select({ id: scheduleRules.id })
          .from(scheduleRules)
          .where(
            and(
              eq(scheduleRules.id, id),
              eq(scheduleRules.tenantId, auth.tenantId),
            ),
          )
          .limit(1);
        if (!rule) return { status: "not_found" as const };

        const conditions = [
          eq(scheduleExecutions.ruleId, id),
          eq(scheduleExecutions.tenantId, auth.tenantId),
        ];
        if (status) conditions.push(eq(scheduleExecutions.status, status));
        if (cursor) {
          const [cursorRow] = await tx
            .select({
              scheduledAt: scheduleExecutions.scheduledAt,
              id: scheduleExecutions.id,
            })
            .from(scheduleExecutions)
            .where(
              and(
                eq(scheduleExecutions.id, cursor),
                eq(scheduleExecutions.tenantId, auth.tenantId),
              ),
            )
            .limit(1);
          if (cursorRow) {
            // Ordered scheduled_at DESC (design doc §2.2) -- cursor moves
            // strictly BEFORE the cursor row, id as tiebreaker.
            const cursorCondition = or(
              lt(scheduleExecutions.scheduledAt, cursorRow.scheduledAt),
              and(
                eq(scheduleExecutions.scheduledAt, cursorRow.scheduledAt),
                lt(scheduleExecutions.id, cursorRow.id),
              ),
            );
            if (cursorCondition) conditions.push(cursorCondition);
          }
        }

        const rows = await tx
          .select({
            id: scheduleExecutions.id,
            scheduledAt: scheduleExecutions.scheduledAt,
            firedAt: scheduleExecutions.firedAt,
            status: scheduleExecutions.status,
            entityInstanceId: scheduleExecutions.entityInstanceId,
            errorCode: scheduleExecutions.errorCode,
            // "title" lives inside entity_instances.fields (JSONB) -- there
            // is no top-level title column.
            ticketFields: entityInstances.fields,
          })
          .from(scheduleExecutions)
          .leftJoin(
            entityInstances,
            eq(scheduleExecutions.entityInstanceId, entityInstances.id),
          )
          .where(and(...conditions))
          .orderBy(
            desc(scheduleExecutions.scheduledAt),
            desc(scheduleExecutions.id),
          )
          .limit(limit + 1);

        const hasMore = rows.length > limit;
        const entries = hasMore ? rows.slice(0, limit) : rows;
        const nextCursor =
          hasMore && entries.length > 0
            ? (entries[entries.length - 1]?.id ?? null)
            : null;
        return { status: "ok" as const, entries, nextCursor };
      });

      if (result.status === "not_found") {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule rule not found" },
          404,
        );
      }

      return c.json({
        data: result.entries.map((e) => ({
          id: e.id,
          scheduledAt: e.scheduledAt,
          firedAt: e.firedAt,
          status: e.status,
          ticket: e.entityInstanceId
            ? {
                id: e.entityInstanceId,
                title:
                  e.ticketFields &&
                  typeof e.ticketFields === "object" &&
                  "title" in e.ticketFields
                    ? String((e.ticketFields as { title: unknown }).title)
                    : null,
              }
            : null,
          errorCode: e.errorCode,
        })),
        meta: {
          hasMore: result.nextCursor !== null,
          nextCursor: result.nextCursor,
        },
      });
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, ruleId: id },
        "listScheduleExecutions failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

// GET /admin/schedule-rules/:id/next-fires — dry-run, no DB write.
router.get(
  "/:id/next-fires",
  requireRole("admin"),
  zValidator("param", RuleIdParamSchema),
  zValidator("query", NextFiresQuerySchema),
  async (c) => {
    const auth = c.get("auth");
    const { id } = c.req.valid("param");
    const { count } = c.req.valid("query");

    try {
      const rule = await withTenantContext(auth.tenantId, (tx) =>
        tx
          .select({
            cronExpr: scheduleRules.cronExpr,
            timezone: scheduleRules.timezone,
            status: scheduleRules.status,
            nextFireAt: scheduleRules.nextFireAt,
          })
          .from(scheduleRules)
          .where(
            and(
              eq(scheduleRules.id, id),
              eq(scheduleRules.tenantId, auth.tenantId),
              isNull(scheduleRules.deletedAt),
            ),
          )
          .limit(1)
          .then((rows) => rows[0]),
      );

      if (!rule) {
        return c.json(
          { error: "NOT_FOUND", message: "Schedule rule not found" },
          404,
        );
      }

      // An active rule's list starts at its stored next fire, as the tick will fire it; a paused one
      // is listed from now, because a resume computes from now.
      const fires = getNextFires(
        rule.cronExpr,
        rule.timezone,
        count,
        env.SCHEDULE_MIN_INTERVAL_MINUTES,
        rule.status === "active" ? (rule.nextFireAt ?? undefined) : undefined,
      );
      return c.json({ data: { timezone: rule.timezone, fires } });
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, ruleId: id },
        "getNextFires failed",
      );
      return c.json(
        { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
        500,
      );
    }
  },
);

export { router as scheduleRulesRouter };
