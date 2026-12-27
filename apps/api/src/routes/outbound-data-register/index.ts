import { Hono } from "hono";
import { createFactory } from "hono/factory";
import { z } from "zod";
import { requireAuth, requireRole, type AuthContext } from "@platform/auth";
import { withTenantContext, LEGAL_BASIS_CODES } from "@platform/db";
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
 * Spec R3, R5, R6, Q-6: every register route requires a *person* with the
 * tenant `admin` role. `requireRole("admin")` alone also admits API keys
 * whose scopes include `"admin"` (`userId = "apikey:<id>"`), so this guard
 * explicitly rejects API keys and service keys with 403.
 */
const requireHumanAdmin = factory.createMiddleware(async (c, next) => {
  const { userId } = c.get("auth");
  if (userId.startsWith("apikey:") || userId.startsWith("service:")) {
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
  flowKind: z.enum(["event_subscription", "connector"]).optional(),
});

const ExportQuerySchema = z.object({
  format: z.enum(["csv", "json"]),
  status: z.enum(["active", "retired", "all"]).default("active"),
  flowKind: z.enum(["event_subscription", "connector"]).optional(),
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

const IncludeNoticeBodySchema = z.object({
  recipientName: z.string().trim().min(1).max(200),
  recipientHosts: z.array(z.string().trim().min(1)).min(1),
  connectorInstallationId: z.guid().nullable().optional(),
  registeredServiceId: z.guid().nullable().optional(),
});

function toOptionalFlowKind(
  value: "event_subscription" | "connector" | undefined,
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
outboundDataRegisterRouter.post(
  "/notices/:noticeId/include",
  requireAuth(),
  requireRole("admin"),
  requireHumanAdmin,
  zValidator("param", NoticeIdParamSchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { noticeId } = c.req.valid("param");

    // Body is optional: required only when including a notice for a flow with no existing entry.
    const rawBody = await c.req.text();
    let parsedBody: z.infer<typeof IncludeNoticeBodySchema> | undefined;
    if (rawBody.trim().length > 0) {
      let json: unknown;
      try {
        json = JSON.parse(rawBody);
      } catch {
        return c.json(
          { error: "VALIDATION_ERROR", message: "Invalid JSON body" },
          400,
        );
      }
      const result = IncludeNoticeBodySchema.safeParse(json);
      if (!result.success) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Request validation failed",
            fields: result.error.issues.map((e) => ({
              field: e.path.join("."),
              code: e.code,
              message: e.message,
            })),
          },
          400,
        );
      }
      parsedBody = result.data;
    }

    const updated = await withTenantContext(tenantId, (tx) =>
      includeNoticeCategory(tx, {
        tenantId,
        noticeId,
        actorUserId: userId,
        flowSnapshot: parsedBody
          ? {
              recipientName: parsedBody.recipientName,
              recipientHosts: parsedBody.recipientHosts,
              connectorInstallationId:
                parsedBody.connectorInstallationId ?? null,
              registeredServiceId: parsedBody.registeredServiceId ?? null,
            }
          : undefined,
      }),
    );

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
        legalBasis: body.legalBasis ?? null,
        legalBasisNote: body.legalBasisNote ?? null,
        transferCountry: body.transferCountry ?? null,
        transferSafeguard: body.transferSafeguard ?? null,
        adminNote: body.adminNote ?? null,
      }),
    );

    return c.json({ data: updated }, 200);
  },
);
