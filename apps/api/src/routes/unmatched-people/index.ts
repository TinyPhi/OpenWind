import { Hono } from "hono";
import { createFactory } from "hono/factory";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requireRole, type AuthContext } from "@platform/auth";
import {
  withTenantContext,
  unmatchedPeople,
  registeredServices,
  entityInstances,
  tenantUsers,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { updateEntity } from "@platform/entity-engine";
import { zValidator } from "../../lib/validator.js";

type Vars = { Variables: { auth: AuthContext; requestId: string } };
const factory = createFactory<Vars>();

const requireHumanAdmin = factory.createMiddleware(async (c, next) => {
  const { authMethod } = c.get("auth");
  if (authMethod !== "jwt") {
    return c.json(
      {
        error: "FORBIDDEN",
        message: "Only a tenant admin user may manage unmatched people",
      },
      403,
    );
  }
  await next();
  return;
});

const ListQuerySchema = z.object({
  status: z.enum(["unresolved", "resolved", "all"]).default("unresolved"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const IdParamSchema = z.object({
  id: z.guid(),
});

const ResolveBodySchema = z.object({
  userId: z.string().trim().min(1).max(256),
});

export const unmatchedPeopleRouter = new Hono<Vars>();

// ── GET /unmatched-people ────────────────────────────────────────────────────
unmatchedPeopleRouter.get(
  "/",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("query", ListQuerySchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const { status, limit, offset } = c.req.valid("query");

    const rows = await withTenantContext(tenantId, async (tx) => {
      const conditions = [eq(unmatchedPeople.tenantId, tenantId)];
      if (status === "unresolved") {
        conditions.push(isNull(unmatchedPeople.resolvedAt));
      } else if (status === "resolved") {
        conditions.push(isNotNull(unmatchedPeople.resolvedAt));
      }

      return tx
        .select({
          id: unmatchedPeople.id,
          email: unmatchedPeople.email,
          kind: unmatchedPeople.kind,
          sourceServiceId: unmatchedPeople.sourceServiceId,
          sourceServiceName: registeredServices.name,
          workItemId: unmatchedPeople.workItemId,
          firstSeenAt: unmatchedPeople.firstSeenAt,
          resolvedAt: unmatchedPeople.resolvedAt,
          resolvedUserId: unmatchedPeople.resolvedUserId,
          resolvedBy: unmatchedPeople.resolvedBy,
        })
        .from(unmatchedPeople)
        .leftJoin(
          registeredServices,
          and(
            eq(registeredServices.tenantId, unmatchedPeople.tenantId),
            eq(registeredServices.id, unmatchedPeople.sourceServiceId),
          ),
        )
        .where(and(...conditions))
        .orderBy(desc(unmatchedPeople.firstSeenAt), desc(unmatchedPeople.id))
        .limit(limit + 1)
        .offset(offset);
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return c.json({ data: items, pagination: { limit, offset, hasMore } }, 200);
  },
);

// ── POST /unmatched-people/:id/resolve ───────────────────────────────────────
// Resolves this entry and every other unresolved row in the tenant with the
// same normalized email (both `assignee` and `performed_by` rows), and assigns
// any waiting open unassigned work items through the entity engine so audit
// entries, `entity.assigned` outbox events, and notifications all fire (G-1).
unmatchedPeopleRouter.post(
  "/:id/resolve",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("param", IdParamSchema),
  zValidator("json", ResolveBodySchema),
  async (c) => {
    const { tenantId, userId: adminUserId } = c.get("auth");
    const { id } = c.req.valid("param");
    const { userId: targetUserId } = c.req.valid("json");

    const result = await withTenantContext(tenantId, async (tx) => {
      const [entry] = await tx
        .select()
        .from(unmatchedPeople)
        .where(
          and(
            eq(unmatchedPeople.tenantId, tenantId),
            eq(unmatchedPeople.id, id),
          ),
        )
        .limit(1);

      if (!entry) {
        return { kind: "not_found" as const };
      }

      const [member] = await tx
        .select({ userId: tenantUsers.userId })
        .from(tenantUsers)
        .where(
          and(
            eq(tenantUsers.tenantId, tenantId),
            eq(tenantUsers.userId, targetUserId),
          ),
        )
        .limit(1);

      if (!member) {
        return { kind: "invalid_user" as const };
      }

      const normalizedEmail = entry.email.trim().toLowerCase();
      const matchingRows = await tx
        .select({
          id: unmatchedPeople.id,
          kind: unmatchedPeople.kind,
          workItemId: unmatchedPeople.workItemId,
        })
        .from(unmatchedPeople)
        .where(
          and(
            eq(unmatchedPeople.tenantId, tenantId),
            isNull(unmatchedPeople.resolvedAt),
            sql`lower(${unmatchedPeople.email}) = ${normalizedEmail}`,
          ),
        );

      if (matchingRows.length === 0) {
        return { kind: "already_resolved" as const };
      }

      const assigneeWorkItemIds = [
        ...new Set(
          matchingRows
            .filter((r) => r.kind === "assignee")
            .map((r) => r.workItemId),
        ),
      ];

      const MAX_RESOLVE_ASSIGNMENTS = 50;
      const now = new Date();
      let assignedWorkItemCount = 0;
      let hasMoreAssignments = false;

      if (assigneeWorkItemIds.length > 0) {
        const waitingItems = await tx
          .select({ id: entityInstances.id })
          .from(entityInstances)
          .where(
            and(
              eq(entityInstances.tenantId, tenantId),
              inArray(entityInstances.id, assigneeWorkItemIds),
              isNull(entityInstances.assignedTo),
              isNull(entityInstances.closedAt),
              isNull(entityInstances.deletedAt),
            ),
          )
          .limit(MAX_RESOLVE_ASSIGNMENTS + 1);
        hasMoreAssignments = waitingItems.length > MAX_RESOLVE_ASSIGNMENTS;
        for (const item of waitingItems.slice(0, MAX_RESOLVE_ASSIGNMENTS)) {
          await updateEntity(tx, tenantId, item.id, {
            assignedTo: targetUserId,
            actorId: adminUserId,
            actorType: "user",
          });
          assignedWorkItemCount++;
        }
      }

      const rowIds = matchingRows.map((r) => r.id);
      await tx
        .update(unmatchedPeople)
        .set({
          resolvedAt: now,
          resolvedUserId: targetUserId,
          resolvedBy: adminUserId,
        })
        .where(
          and(
            eq(unmatchedPeople.tenantId, tenantId),
            inArray(unmatchedPeople.id, rowIds),
          ),
        );

      await writeAuditEntry(tx, {
        tenantId,
        actorId: adminUserId,
        actorType: "user",
        resourceType: "unmatched_person",
        resourceId: id,
        action: "unmatched_person.resolved",
        metadata: {
          resolvedUserId: targetUserId,
          resolvedRowCount: rowIds.length,
          assignedWorkItemCount,
        },
      });

      return {
        kind: "resolved" as const,
        resolvedCount: rowIds.length,
        assignedWorkItemCount,
        hasMoreAssignments,
      };
    });

    if (result.kind === "not_found") {
      return c.json({ error: "NOT_FOUND", message: "Entry not found" }, 404);
    }
    if (result.kind === "invalid_user") {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: "Validation failed",
          fields: { userId: "User is not an active member of this tenant" },
        },
        422,
      );
    }
    if (result.kind === "already_resolved") {
      return c.json(
        { error: "ALREADY_RESOLVED", message: "Entry is already resolved" },
        409,
      );
    }

    return c.json(
      {
        data: {
          resolvedCount: result.resolvedCount,
          assignedWorkItemCount: result.assignedWorkItemCount,
          hasMoreAssignments: result.hasMoreAssignments,
        },
      },
      200,
    );
  },
);
