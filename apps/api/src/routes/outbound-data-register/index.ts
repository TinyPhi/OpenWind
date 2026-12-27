import { Hono } from "hono";
import type { Context, Next } from "hono";
import { z } from "zod";
import { requireAuth, requireRole } from "@platform/auth";
import type { AuthContext } from "@platform/auth";
import { db, withTenantContext } from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import { zValidator } from "../../lib/validator.js";
import {
  buildRegisterExportCsv,
  getRegisterEntryWithChain,
  includeRegisterNotice,
  listRegisterEntries,
  listRegisterNotices,
  updateRegisterEntryDetails,
  type RegisterFlowKind,
} from "../../services/outbound-data-register.js";

type Vars = { Variables: { auth: AuthContext; requestId: string } };

/**
 * Spec Q-6 / R5 / R6: only a human person with the tenant `admin` role may read,
 * export, update details on, or include notices in the outbound personal-data
 * register. API keys (even holding the admin scope) and service keys get 403.
 */
async function requireHumanAdmin(
  c: Context<Vars>,
  next: Next,
): Promise<Response | void> {
  const { userId } = c.get("auth");
  if (userId.startsWith("apikey:") || userId.startsWith("service:")) {
    return c.json(
      {
        error: "FORBIDDEN",
        message: "API keys and service keys cannot access the data register",
      },
      403,
    );
  }
  await next();
}

const ListQuerySchema = z.object({
  status: z.enum(["active", "retired", "all"]).default("active"),
  flowKind: z.enum(["event_subscription", "connector"]).optional(),
});

const ExportQuerySchema = z.object({
  format: z.enum(["csv", "json"]).default("json"),
  status: z.enum(["active", "retired", "all"]).default("active"),
});

const DetailsBodySchema = z.object({
  legalBasis: z
    .enum([
      "consent",
      "contract",
      "legal_obligation",
      "vital_interests",
      "public_task",
      "legitimate_interests",
    ])
    .nullable()
    .optional(),
  legalBasisNote: z.string().max(500).nullable().optional(),
  transferCountry: z.string().max(200).nullable().optional(),
  transferSafeguard: z.string().max(200).nullable().optional(),
  adminNote: z.string().max(1000).nullable().optional(),
});

const UuidParamSchema = z.object({ id: z.guid() });
const NoticeIdParamSchema = z.object({ noticeId: z.guid() });

export const outboundDataRegisterRouter = new Hono<Vars>();

outboundDataRegisterRouter.use(
  "*",
  requireAuth(db),
  requireRole("admin"),
  requireHumanAdmin,
);

// GET /outbound-data-register — list tenant entries
outboundDataRegisterRouter.get(
  "/",
  zValidator("query", ListQuerySchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const query = c.req.valid("query");
    const entries = await withTenantContext(tenantId, (tx) =>
      listRegisterEntries(tx, {
        tenantId,
        status: query.status,
        flowKind: query.flowKind as RegisterFlowKind | undefined,
      }),
    );
    return c.json({ data: entries });
  },
);

// GET /outbound-data-register/export — CSV or JSON export (audited)
// Declared before /:id so "export" is never captured as an entry UUID.
outboundDataRegisterRouter.get(
  "/export",
  zValidator("query", ExportQuerySchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const query = c.req.valid("query");

    const entries = await withTenantContext(tenantId, async (tx) => {
      const rows = await listRegisterEntries(tx, {
        tenantId,
        status: query.status,
      });
      await writeAuditEntry(tx, {
        tenantId,
        actorId: userId,
        actorType: "user",
        resourceType: "outbound_data_register",
        resourceId: tenantId,
        action: "export.requested",
        metadata: {
          format: query.format,
          status: query.status,
          rowCount: rows.length,
        },
      });
      return rows;
    });

    if (query.format === "csv") {
      const csv = buildRegisterExportCsv(entries);
      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header(
        "Content-Disposition",
        'attachment; filename="outbound-data-register.csv"',
      );
      return c.body(csv);
    }

    return c.json({
      data: entries.map((e) => ({
        ...e,
        createdBy: e.createdBy === "[REDACTED]" ? "erased user" : e.createdBy,
        retiredBy: e.retiredBy === "[REDACTED]" ? "erased user" : e.retiredBy,
      })),
    });
  },
);

// GET /outbound-data-register/notices — open "new data available" notices
outboundDataRegisterRouter.get("/notices", async (c) => {
  const { tenantId } = c.get("auth");
  const notices = await withTenantContext(tenantId, (tx) =>
    listRegisterNotices(tx, tenantId),
  );
  return c.json({ data: notices });
});

// POST /outbound-data-register/notices/:noticeId/include
outboundDataRegisterRouter.post(
  "/notices/:noticeId/include",
  zValidator("param", NoticeIdParamSchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { noticeId } = c.req.valid("param");

    const result = await withTenantContext(tenantId, (tx) =>
      includeRegisterNotice(tx, {
        tenantId,
        noticeId,
        actor: { id: userId, kind: "user" },
      }),
    );

    return c.json({ data: result.entry }, 201);
  },
);

// GET /outbound-data-register/:id — one version and its supersedes chain
outboundDataRegisterRouter.get(
  "/:id",
  zValidator("param", UuidParamSchema),
  async (c) => {
    const { tenantId } = c.get("auth");
    const { id } = c.req.valid("param");
    const found = await withTenantContext(tenantId, (tx) =>
      getRegisterEntryWithChain(tx, tenantId, id),
    );
    if (!found) {
      return c.json(
        {
          error: "NOT_FOUND",
          message: "Outbound data register entry not found",
        },
        404,
      );
    }
    return c.json({ data: found.entry, chain: found.chain });
  },
);

// POST /outbound-data-register/:id/details — controller-only legal basis / transfer / note
outboundDataRegisterRouter.post(
  "/:id/details",
  zValidator("param", UuidParamSchema),
  zValidator("json", DetailsBodySchema),
  async (c) => {
    const { tenantId, userId } = c.get("auth");
    const { id } = c.req.valid("param");
    const details = c.req.valid("json");

    const result = await withTenantContext(tenantId, (tx) =>
      updateRegisterEntryDetails(tx, {
        tenantId,
        entryId: id,
        actor: { id: userId, kind: "user" },
        details,
      }),
    );

    return c.json({ data: result.entry }, 201);
  },
);
