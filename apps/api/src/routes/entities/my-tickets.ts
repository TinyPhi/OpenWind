import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { eq, and, isNull, sql, desc, inArray, asc } from "drizzle-orm";
import { requireAuth, requireRole } from "@platform/auth";
import {
  withTenantContext,
  entityInstances,
  entityRelations,
  workflows,
  workflowStates,
  workflowTransitions,
} from "@platform/db";
import {
  MAX_PAGE_SIZE,
  TicketSeveritySchema,
  normalizeTagText,
  escapeLikePattern,
  TAG_TEXT_MAX_LENGTH,
  shapeFieldsForList,
} from "@platform/entity-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { buildUserScopeFilter } from "./scoped-access.js";
import {
  batchLookupApplicationNames,
  batchLookupPerformerNames,
  toOriginDisplay,
} from "../../lib/resolve-origin-display.js";
import { maskMemberNames } from "../../lib/member-details.js";

// M-1: hard cap on the primary query — this endpoint aggregates across
// parents/children/workflow-summary rather than a single cursor-paginated
// list, so a full cursor implementation is a larger change; this bounds the
// worst case (a senior agent mass-mentioned tenant-wide) instead.
const MY_TICKETS_LIMIT = MAX_PAGE_SIZE;

type AccessReason = "creator" | "assigned" | "mention" | "manual";

const MyTicketsQuerySchema = z.object({
  workflowId: z.guid().optional(),
  // docs/specs/ticket-severity-and-tags.md T10c — mirrors list.ts's own
  // severity/tag/origin query params so the records page's filters work
  // identically for a plain "user" caller (this endpoint) and an
  // admin/agent/workflow-admin caller (list.ts).
  severity: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      const parts = v.split(",").filter((s) => s.length > 0);
      const parsed = z.array(TicketSeveritySchema).safeParse(parts);
      if (!parsed.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "severity must be a comma-separated list of low/medium/high/critical",
        });
        return z.NEVER;
      }
      return parsed.data;
    }),
  tag: z
    .string()
    .max(TAG_TEXT_MAX_LENGTH)
    .optional()
    .transform((v) => (v === undefined ? undefined : normalizeTagText(v))),
  origin: z.enum(["internal", "external", "redirected"]).optional(),
});

function deriveAccessReason(
  userId: string,
  createdBy: string | null,
  assignedTo: string | null,
  accessMap: Record<string, { level: string; tag: string }>,
): AccessReason {
  if (createdBy === userId) return "creator";
  if (assignedTo === userId) return "assigned";
  const entry = accessMap[userId];
  if (entry?.tag === "mention") return "mention";
  return "manual";
}

function parseAccessMap(
  raw: unknown,
): Record<string, { level: string; tag: string }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, { level: string; tag: string }>;
}

function toWorkflowSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

export const myTicketsHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user", "superadmin"),
  zValidator("query", MyTicketsQuerySchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { workflowId, severity, tag, origin } = c.req.valid("query");

    try {
      // ── Step 1: find all instances where user is in the access list ───────
      // Three access vectors: created_by, assigned_to, __accessUsers JSONB key.
      // Shared with the personal-dashboard endpoint via buildUserScopeFilter —
      // do not inline a divergent predicate here (see scoped-access.ts).
      const accessFilter = buildUserScopeFilter([userId]);

      const baseConditions = and(
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
        accessFilter,
        workflowId ? eq(entityInstances.workflowId, workflowId) : undefined,
        severity && severity.length > 0
          ? inArray(entityInstances.severity, severity)
          : undefined,
        origin === "internal"
          ? isNull(entityInstances.originMechanism)
          : undefined,
        origin === "external"
          ? eq(entityInstances.originMechanism, "api")
          : undefined,
        origin === "redirected"
          ? eq(entityInstances.originMechanism, "handoff")
          : undefined,
        // docs/specs/ticket-severity-and-tags.md R6 — substring match
        // (live type-ahead UX), mirroring list.ts's identical condition.
        // Wildcard chars in the user's input are escaped so a literal
        // "%"/"_" can't act as a SQL wildcard.
        tag !== undefined
          ? sql`EXISTS (
              SELECT 1 FROM entity_instance_tags eit
              WHERE eit.entity_instance_id = ${entityInstances.id}
                AND eit.tenant_id = ${tenantId}
                AND eit.tag_text ILIKE ${`%${escapeLikePattern(tag)}%`} ESCAPE '\\'
            )`
          : undefined,
      );

      const fetchedRows = await withTenantContext(tenantId, (tx) =>
        tx
          .select({
            id: entityInstances.id,
            entityTypeId: entityInstances.entityTypeId,
            workflowId: entityInstances.workflowId,
            currentState: entityInstances.currentState,
            fields: entityInstances.fields,
            assignedTo: entityInstances.assignedTo,
            createdBy: entityInstances.createdBy,
            createdAt: entityInstances.createdAt,
            originMechanism: entityInstances.originMechanism,
            originOidcClientId: entityInstances.originOidcClientId,
            originPerformerUserId: entityInstances.originPerformerUserId,
            severity: entityInstances.severity,
          })
          .from(entityInstances)
          .where(baseConditions)
          .orderBy(desc(entityInstances.createdAt))
          .limit(MY_TICKETS_LIMIT + 1),
      );

      const hasMore = fetchedRows.length > MY_TICKETS_LIMIT;
      const accessibleRows = hasMore
        ? fetchedRows.slice(0, MY_TICKETS_LIMIT)
        : fetchedRows;

      if (accessibleRows.length === 0) {
        return c.json({
          data: { workflows: [], parentTickets: [], childTickets: [], hasMore },
        });
      }

      const accessibleIds = accessibleRows.map((r) => r.id);

      // ── Step 2: find which of these are children (have a child_of relation) ──
      const childRelations = await withTenantContext(tenantId, (tx) =>
        tx
          .select({
            fromInstanceId: entityRelations.fromInstanceId,
            toInstanceId: entityRelations.toInstanceId, // parent id
          })
          .from(entityRelations)
          .where(
            and(
              eq(entityRelations.tenantId, tenantId),
              sql`${entityRelations.fromInstanceId} = ANY(ARRAY[${sql.join(
                accessibleIds.map((id) => sql`${id}::uuid`),
                sql`, `,
              )}])`,
              eq(entityRelations.relationType, "child_of"),
              isNull(entityRelations.deletedAt),
            ),
          ),
      );

      const childToParentMap = new Map(
        childRelations.map((r) => [r.fromInstanceId, r.toInstanceId]),
      );
      const childInstanceIds = new Set(childToParentMap.keys());

      // ── Step 3: fetch parent rows for state placement of children ──────────
      const parentIdsNeeded = [
        ...new Set(childRelations.map((r) => r.toInstanceId)),
      ];
      const parentStateMap = new Map<string, string | null>();

      if (parentIdsNeeded.length > 0) {
        const parentRows = await withTenantContext(tenantId, (tx) =>
          tx
            .select({
              id: entityInstances.id,
              currentState: entityInstances.currentState,
              deletedAt: entityInstances.deletedAt,
            })
            .from(entityInstances)
            .where(
              and(
                eq(entityInstances.tenantId, tenantId),
                sql`${entityInstances.id} = ANY(ARRAY[${sql.join(
                  parentIdsNeeded.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )}])`,
              ),
            ),
        );
        for (const p of parentRows) {
          // Null deletedAt means parent is active; archived parents get null state
          parentStateMap.set(p.id, p.deletedAt ? null : p.currentState);
        }
      }

      // ── Step 4: collect unique workflowIds and fetch workflow metadata ─────
      // Includes entityTypeId + states/transition counts, not just id/name, so
      // the records page can render the same card (icon, state chips) for a
      // plain "user" caller as it does for admins — the card previously only
      // had a title and count because this endpoint returned bare id/name.
      const wfIds = [
        ...new Set(accessibleRows.map((r) => r.workflowId).filter(Boolean)),
      ] as string[];
      const [workflowRows, stateRows, transitionRows] =
        wfIds.length > 0
          ? await Promise.all([
              withTenantContext(tenantId, (tx) =>
                tx
                  .select({
                    id: workflows.id,
                    name: workflows.name,
                    entityTypeId: workflows.entityTypeId,
                  })
                  .from(workflows)
                  .where(
                    and(
                      eq(workflows.tenantId, tenantId),
                      inArray(workflows.id, wfIds),
                    ),
                  ),
              ),
              withTenantContext(tenantId, (tx) =>
                tx
                  .select({
                    workflowId: workflowStates.workflowId,
                    name: workflowStates.name,
                    label: workflowStates.label,
                    color: workflowStates.color,
                    isTerminal: workflowStates.isTerminal,
                  })
                  .from(workflowStates)
                  .where(
                    and(
                      eq(workflowStates.tenantId, tenantId),
                      inArray(workflowStates.workflowId, wfIds),
                    ),
                  )
                  .orderBy(
                    asc(workflowStates.sortOrder),
                    asc(workflowStates.id),
                  ),
              ),
              withTenantContext(tenantId, (tx) =>
                tx
                  .select({ workflowId: workflowTransitions.workflowId })
                  .from(workflowTransitions)
                  .where(
                    and(
                      eq(workflowTransitions.tenantId, tenantId),
                      inArray(workflowTransitions.workflowId, wfIds),
                    ),
                  ),
              ),
            ])
          : [[], [], []];
      const workflowMeta = new Map(
        workflowRows.map((w) => [
          w.id,
          { name: w.name, entityTypeId: w.entityTypeId },
        ]),
      );
      const statesByWorkflow = new Map<string, (typeof stateRows)[number][]>();
      for (const s of stateRows) {
        if (!statesByWorkflow.has(s.workflowId)) {
          statesByWorkflow.set(s.workflowId, []);
        }
        statesByWorkflow.get(s.workflowId)?.push(s);
      }
      const transitionCountByWorkflow = new Map<string, number>();
      for (const t of transitionRows) {
        transitionCountByWorkflow.set(
          t.workflowId,
          (transitionCountByWorkflow.get(t.workflowId) ?? 0) + 1,
        );
      }

      // docs/specs/third-party-api-origin-tagging.md R1/R2/R4 -- one batch
      // lookup for the whole page, same pattern as list.ts/list-children.ts.
      const [nameByClientId, performerNameByUserId] = await Promise.all([
        batchLookupApplicationNames(tenantId, accessibleRows),
        batchLookupPerformerNames(accessibleRows),
      ]);
      await maskMemberNames(c.get("auth"), performerNameByUserId);

      // ── Step 5: split into parents and children, compute access reasons ────
      const parentTickets = [];
      const childTickets = [];
      const workflowCounts = new Map<string, number>();

      // The tickets' fields are returned, so a line-items table is shaped as the engine's list shapes it
      // (its count and totals, not its rows). The access map is read from the stored fields below.
      const shapedFields = await withTenantContext(tenantId, (tx) =>
        shapeFieldsForList(
          tx,
          tenantId,
          accessibleRows.map((r) => ({
            entityTypeId: r.entityTypeId,
            fields: r.fields as Record<string, unknown>,
          })),
        ),
      );

      for (const [index, row] of accessibleRows.entries()) {
        const storedFields = row.fields as Record<string, unknown>;
        const rawFields = shapedFields[index] ?? {};
        const accessMap = parseAccessMap(storedFields.__accessUsers);
        const reason = deriveAccessReason(
          userId,
          row.createdBy,
          row.assignedTo,
          accessMap,
        );
        const wfId = row.workflowId ?? "";

        // M-2: __accessUsers is the full ACL map for the ticket (which other
        // user IDs have access, at what level) — a side-channel this endpoint
        // shouldn't expose by default. getAccessHandler is the explicitly
        // gated route for that; strip it (and any other __-prefixed internal
        // field) before returning.
        const { __accessUsers: _accessUsers, ...publicFields } = rawFields;
        const fields = Object.fromEntries(
          Object.entries(publicFields).filter(([k]) => !k.startsWith("__")),
        );

        if (childInstanceIds.has(row.id)) {
          // Child ticket
          const parentId = childToParentMap.get(row.id);
          if (!parentId) continue;
          const parentCurrentState = parentStateMap.get(parentId) ?? null;

          // Skip children of archived parents (null state means archived)
          if (parentCurrentState === null && parentStateMap.has(parentId))
            continue;

          childTickets.push({
            id: row.id,
            parentId,
            parentCurrentState,
            workflowId: wfId,
            fields,
            assignedTo: row.assignedTo,
            createdAt: row.createdAt.toISOString(),
            accessReason: reason === "creator" ? ("manual" as const) : reason,
            origin: toOriginDisplay(row, nameByClientId, performerNameByUserId),
            severity: row.severity,
          });
        } else {
          // Parent ticket
          parentTickets.push({
            id: row.id,
            workflowId: wfId,
            currentState: row.currentState,
            fields,
            assignedTo: row.assignedTo,
            createdAt: row.createdAt.toISOString(),
            accessReason: reason,
            origin: toOriginDisplay(row, nameByClientId, performerNameByUserId),
            severity: row.severity,
          });
        }

        if (wfId) {
          workflowCounts.set(wfId, (workflowCounts.get(wfId) ?? 0) + 1);
        }
      }

      // ── Step 6: build workflow summary ─────────────────────────────────────
      const workflowSummaries = [...workflowCounts.entries()]
        .map(([wfId, count]) => {
          const meta = workflowMeta.get(wfId);
          const name = meta?.name ?? wfId;
          return {
            workflowId: wfId,
            workflowName: name,
            workflowSlug: toWorkflowSlug(name),
            entityTypeId: meta?.entityTypeId ?? "",
            accessibleTicketCount: count,
            states: statesByWorkflow.get(wfId) ?? [],
            transitionCount: transitionCountByWorkflow.get(wfId) ?? 0,
          };
        })
        .sort((a, b) => a.workflowName.localeCompare(b.workflowName));

      return c.json({
        data: {
          workflows: workflowSummaries,
          parentTickets,
          childTickets,
          hasMore,
        },
      });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
