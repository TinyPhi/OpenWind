import { Hono } from "hono";
import { createFactory } from "hono/factory";
import { z } from "zod";
import { requireAuth, requireRole, type AuthContext } from "@platform/auth";
import { and, eq } from "drizzle-orm";
import {
  withTenantContext,
  LEGAL_BASIS_CODES,
  outboundDataRegisterNotices,
  automationRules,
  extractHostOnly,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { zValidator } from "../../lib/validator.js";
import {
  getRegisterEntryWithChain,
  listRegisterEntries,
  updateEntryDetails,
  type RegisterFlowKind,
} from "../../services/outbound-data-register/service.js";
import {
  includeNoticeCategory,
  listOpenNotices,
} from "../../services/outbound-data-register/coverage.js";
import { buildRegisterCsv } from "../../services/outbound-data-register/csv.js";

type Vars = { Variables: { auth: AuthContext; requestId: string } };
const factory = createFactory<Vars>();

/**
 * Spec R3, R5, R6, Q-6 (PR #1697 G-1): every register route requires a *person*
 * with the tenant `admin` role. Uses an allow-list (`authMethod === "jwt"`) so
 * API keys, service keys, and any future non-person identity kind are rejected
 * with 403.
 */
const requireHumanAdmin = factory.createMiddleware(async (c, next) => {
  const { authMethod } = c.get("auth");
  if (authMethod !== "jwt") {
    return c.json(
      {
        error: "FORBIDDEN",
        message:
          "Only a tenant admin user may access the outbound data register",
      },
      403,
    );
  }
  await next();
  return;
});

const ListQuerySchema = z.object({
  status: z.enum(["active", "retired", "all"]).default("active"),
  flowKind: z
    .enum(["event_subscription", "connector", "automation_rule"])
    .optional(),
});

const ExportQuerySchema = z.object({
  format: z.enum(["csv", "json"]),
  status: z.enum(["active", "retired", "all"]).default("active"),
  flowKind: z
    .enum(["event_subscription", "connector", "automation_rule"])
    .optional(),
});

const IdParamSchema = z.object({
  id: z.guid(),
});

const NoticeIdParamSchema = z.object({
  noticeId: z.guid(),
});

const UpdateDetailsBodySchema = z.object({
  legalBasis: z.enum(LEGAL_BASIS_CODES).nullable().optional(),
  legalBasisNote: z.string().max(500).nullable().optional(),
  transferCountry: z.string().max(200).nullable().optional(),
  transferSafeguard: z.string().max(200).nullable().optional(),
  adminNote: z.string().max(1000).nullable().optional(),
});

function toOptionalFlowKind(
  value: "event_subscription" | "connector" | "automation_rule" | undefined,
): RegisterFlowKind | undefined {
  return value;
}

export const outboundDataRegisterRouter = new Hono<Vars>();

// ── GET /outbound-data-register ───────────────────────────────────────────────
outboundDataRegisterRouter.get(
  "/",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("query", ListQuerySchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const { status, flowKind } = c.req.valid("query");
    const entries = await withTenantContext(tenantId, (tx) =>
      listRegisterEntries(tx, {
        tenantId,
        status,
        flowKind: toOptionalFlowKind(flowKind),
      }),
    );
    return c.json({ data: entries }, 200);
  },
);

// ── GET /outbound-data-register/export ────────────────────────────────────────
// Registered BEFORE /:id so "export" is never captured as an entry id.
outboundDataRegisterRouter.get(
  "/export",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("query", ExportQuerySchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { format, status, flowKind } = c.req.valid("query");

    const entries = await withTenantContext(tenantId, async (tx) => {
      const list = await listRegisterEntries(tx, {
        tenantId,
        status,
        flowKind: toOptionalFlowKind(flowKind),
      });

      // Fail-closed audit before any data leaves (spec R6, mirroring entity-types/export.ts).
      // Metadata holds settings and counts only, never row values.
      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceType: "outbound_data_register",
        resourceId: tenantId,
        action: "export.requested",
        metadata: {
          format,
          status,
          ...(flowKind !== undefined && { flowKind }),
          rowCount: list.length,
        },
      });

      return list;
    });

    const dateStr = new Date().toISOString().slice(0, 10);
    const commonHeaders = {
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    };

    if (format === "csv") {
      const csv = buildRegisterCsv(entries);
      return c.newResponse(csv, 200, {
        ...commonHeaders,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="outbound-data-register-${dateStr}.csv"`,
      });
    }

    return c.json({ data: entries }, 200, {
      ...commonHeaders,
      "Content-Disposition": `attachment; filename="outbound-data-register-${dateStr}.json"`,
    });
  },
);

// ── GET /outbound-data-register/notices ───────────────────────────────────────
outboundDataRegisterRouter.get(
  "/notices",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  async (c) => {
    const { tenantId } = c.get("auth");
    const notices = await withTenantContext(tenantId, (tx) =>
      listOpenNotices(tx, tenantId),
    );
    return c.json({ data: notices }, 200);
  },
);

// ── POST /outbound-data-register/notices/:noticeId/include ────────────────────
// Recipient details are never accepted from the HTTP caller (PR #1697 review #4):
// creating a flow's first entry derives them server-side from the flow row once
// event subscriptions (#1237) and write-back connectors (#368) are wired.
outboundDataRegisterRouter.post(
  "/notices/:noticeId/include",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("param", NoticeIdParamSchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { noticeId } = c.req.valid("param");

    const updated = await withTenantContext(tenantId, async (tx) => {
      const [notice] = await tx
        .select({
          flowKind: outboundDataRegisterNotices.flowKind,
          flowId: outboundDataRegisterNotices.flowId,
        })
        .from(outboundDataRegisterNotices)
        .where(
          and(
            eq(outboundDataRegisterNotices.tenantId, tenantId),
            eq(outboundDataRegisterNotices.id, noticeId),
          ),
        )
        .limit(1);

      let flowSnapshot:
        | {
            recipientName: string;
            recipientHosts: string[];
            automationRuleId?: string | null;
          }
        | undefined;

      if (notice?.flowKind === "automation_rule") {
        const [rule] = await tx
          .select({
            id: automationRules.id,
            name: automationRules.name,
            actions: automationRules.actions,
          })
          .from(automationRules)
          .where(
            and(
              eq(automationRules.tenantId, tenantId),
              eq(automationRules.id, notice.flowId),
            ),
          )
          .limit(1);
        if (rule) {
          const actions = Array.isArray(rule.actions)
            ? (rule.actions as Array<{
                type?: string;
                config?: { url?: unknown };
              }>)
            : [];
          const hosts: string[] = [];
          for (const act of actions) {
            if (act.type === "webhook" && typeof act.config?.url === "string") {
              try {
                hosts.push(extractHostOnly(act.config.url));
              } catch {
                // ignore malformed URL; fallback below
              }
            }
          }
          flowSnapshot = {
            recipientName: rule.name,
            recipientHosts: hosts.length > 0 ? hosts : ["unknown"],
            automationRuleId: rule.id,
          };
        }
      }

      return includeNoticeCategory(tx, {
        tenantId,
        noticeId,
        actorUserId: userId,
        flowSnapshot,
      });
    });

    return c.json({ data: updated }, 200);
  },
);

// ── GET /outbound-data-register/:id ───────────────────────────────────────────
outboundDataRegisterRouter.get(
  "/:id",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("param", IdParamSchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const { id } = c.req.valid("param");
    const result = await withTenantContext(tenantId, (tx) =>
      getRegisterEntryWithChain(tx, tenantId, id),
    );
    if (!result) {
      return c.json(
        { error: "NOT_FOUND", message: "Register entry not found" },
        404,
      );
    }
    return c.json({ data: result }, 200);
  },
);

// ── POST /outbound-data-register/:id/details ──────────────────────────────────
outboundDataRegisterRouter.post(
  "/:id/details",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("param", IdParamSchema),
  zValidator("json", UpdateDetailsBodySchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");

    const updated = await withTenantContext(tenantId, (tx) =>
      updateEntryDetails(tx, {
        tenantId,
        entryId: id,
        actorUserId: userId,
        ...(body.legalBasis !== undefined && { legalBasis: body.legalBasis }),
        ...(body.legalBasisNote !== undefined && {
          legalBasisNote: body.legalBasisNote,
        }),
        ...(body.transferCountry !== undefined && {
          transferCountry: body.transferCountry,
        }),
        ...(body.transferSafeguard !== undefined && {
          transferSafeguard: body.transferSafeguard,
        }),
        ...(body.adminNote !== undefined && { adminNote: body.adminNote }),
      }),
    );

    return c.json({ data: updated }, 200);
  },
);
