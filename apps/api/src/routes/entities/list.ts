import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { requireAuth } from "@platform/auth";
import { withTenantContext } from "@platform/db";
import {
  listEntities,
  MAX_PAGE_SIZE,
  TicketSeveritySchema,
  normalizeTagText,
  TAG_TEXT_MAX_LENGTH,
} from "@platform/entity-engine";
import {
  getWorkflowByEntityTypeId,
  isWorkflowAdmin,
} from "@platform/workflow-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import {
  batchLookupApplicationNames,
  batchLookupPerformerNames,
  toOriginDisplay,
} from "../../lib/resolve-origin-display.js";
import { applyInternalSourceVisibility } from "../third-party/source-block.js";
import { maskMemberNames } from "../../lib/member-details.js";

const ListEntitiesQuerySchema = z.object({
  entityTypeId: z.guid(),
  state: z.string().optional(),
  assignedTo: z.string().optional(),
  // The records list's "Unassigned" filter: only records with nobody assigned.
  unassigned: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  fields: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      let parsed: unknown;
      try {
        parsed = JSON.parse(v);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "fields must be valid JSON",
        });
        return z.NEVER;
      }
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "fields must be a JSON object",
        });
        return z.NEVER;
      }
      return parsed as Record<string, unknown>;
    }),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
  cursor: z.string().optional(),
  // Sort by creation time; omitted means oldest first. A cursor is only valid with its own order.
  order: z.enum(["asc", "desc"]).optional(),
  includeDeleted: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  rootOnly: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  // docs/specs/ticket-severity-and-tags.md R6 — comma-separated list of one
  // or more severity levels, OR'd together.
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
  // docs/specs/ticket-severity-and-tags.md R6 — single tag, substring match
  // (ILIKE) after normalization (trim+lowercase, same as tag creation) —
  // revised from exact match for a live type-ahead UX.
  tag: z
    .string()
    .max(TAG_TEXT_MAX_LENGTH)
    .optional()
    .transform((v) => (v === undefined ? undefined : normalizeTagText(v))),
  // T16 — records-page Source filter, converted from client-side to
  // server-side.
  origin: z.enum(["internal", "external", "redirected"]).optional(),
});

export const listEntitiesHandler = factory.createHandlers(
  requireAuth(),
  zValidator("query", ListEntitiesQuerySchema),
  async (c) => {
    const { tenantId, userId, roles } = c.get("auth");
    const query = c.req.valid("query");

    let isPrivileged = roles.includes("admin") || roles.includes("agent");

    try {
      const { fields, ...rest } = query;

      // A workflow admin (creator/assigned_to of the workflow that owns this
      // entity type) gets the same unrestricted list access as admin/agent.
      if (!isPrivileged) {
        const workflow = await withTenantContext(tenantId, (tx) =>
          getWorkflowByEntityTypeId(tx, tenantId, rest.entityTypeId),
        );
        if (workflow && isWorkflowAdmin(userId, workflow)) {
          isPrivileged = true;
        }
      }

      // Non-privileged users are always scoped to their own records — query param cannot
      // override. Scope is createdBy OR assignedTo OR an __accessUsers ACL grant (R5), not
      // assignedTo alone — scopeToUserId is derived only from the authenticated userId, never
      // from rest.assignedTo or any other query param.
      const assignedTo = isPrivileged ? rest.assignedTo : undefined;
      const scopeToUserId = isPrivileged ? undefined : userId;
      const page = await withTenantContext(tenantId, (tx) =>
        listEntities(tx, tenantId, {
          ...rest,
          assignedTo,
          scopeToUserId,
          fieldFilters: fields,
          rootOnly: rest.rootOnly,
        }),
      );
      // docs/specs/third-party-api-origin-tagging.md §C — one batch lookup
      // for the whole page instead of N per-row lookups, resolving live
      // application names for R1/R2/R4's records-list badge.
      const [nameByClientId, performerNameByUserId] = await Promise.all([
        batchLookupApplicationNames(tenantId, page.data),
        batchLookupPerformerNames(page.data),
      ]);
      await maskMemberNames(c.get("auth"), performerNameByUserId);
      const data = page.data.map((row) => ({
        ...applyInternalSourceVisibility(row, roles),
        origin: toOriginDisplay(row, nameByClientId, performerNameByUserId),
      }));

      return c.json({ data, nextCursor: page.nextCursor });
    } catch (err) {
      return handleEntityError(c, err);
    }
  },
);
