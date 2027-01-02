import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger as honoLogger } from "hono/logger";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import { requireAuth, requireRole } from "@platform/auth";
import type { AuthContext } from "@platform/auth";
import { correlationId } from "./middleware/correlation-id.js";
import { telemetry } from "./middleware/telemetry.js";
import { getSerializedMetrics } from "@platform/telemetry";
import { handleError } from "./middleware/error-handler.js";
import { rateLimit } from "./middleware/rate-limit.js";
import { requestBodyLimit } from "./middleware/body-limit.js";
import { httpsEnforcement } from "./middleware/https-enforcement.js";
import { isReady } from "./lib/readiness.js";
import { entityTypesRouter } from "./routes/entity-types/index.js";
import { entitiesRouter } from "./routes/entities/index.js";
import { workflowsRouter } from "./routes/workflows/index.js";
import { automationRulesRouter } from "./routes/automation-rules/index.js";
import { apiKeysRouter } from "./routes/api-keys/index.js";
import { modulesRouter } from "./routes/modules/index.js";
import { pluginsRouter } from "./routes/plugins/index.js";
import { viewConfigsRouter } from "./routes/view-configs/index.js";
import { teamsRouter } from "./routes/admin/teams.js";
import { servicesRouter } from "./routes/admin/services.js";
import { onCallSchedulesRouter } from "./routes/admin/on-call-schedules.js";
import { onCallRotationsRouter } from "./routes/admin/on-call-rotations.js";
import { scheduleRulesRouter } from "./routes/admin/schedule-rules.js";
import { labelsRouter } from "./routes/admin/labels.js";
import { notificationPoliciesRouter } from "./routes/admin/notification-policies.js";
import { membersRouter } from "./routes/admin/members.js";
import { workflowRolesRouter } from "./routes/admin/workflow-roles.js";
import { rolesRouter } from "./routes/platform/roles.js";
import { usersRouter } from "./routes/platform/users.js";
import { filesRouter } from "./routes/files/index.js";
import { adminRouter } from "./routes/admin/index.js";
import { preferencesRouter } from "./routes/preferences/index.js";
import { meRouter } from "./routes/me/index.js";
import { publicRouter } from "./routes/public/index.js";
import { clientErrorsRouter } from "./routes/client-errors/index.js";
import { accessRouter } from "./routes/access/index.js";
import { savedViewsRouter } from "./routes/saved-views/index.js";
import { reportingRouter } from "./routes/reporting/index.js";
import { orgDirectoryRouter } from "./routes/org-directory.js";
import { notificationsRouter } from "./routes/notifications/index.js";
import { exportsRouter } from "./routes/exports/download.js";
import { dashboardRouter } from "./routes/dashboard/index.js";
import { webhooksRouter } from "./routes/webhooks/index.js";
import { platformAdminRouter } from "./routes/platform-admin/index.js";
import { connectorsRouter } from "./routes/connectors/index.js";
import { outboundDataRegisterRouter } from "./routes/outbound-data-register/index.js";
import { unmatchedPeopleRouter } from "./routes/unmatched-people/index.js";
import { eventSubscriptionsRouter } from "./routes/event-subscriptions/index.js";
import { thirdPartyRouter } from "./routes/third-party/index.js";
import { openApiSpec } from "./openapi.js";
import {
  registerEntityAuditHook,
  setMandatoryFieldsMode,
} from "@platform/entity-engine";
import { writeAuditEntry } from "@platform/audit";

// docs/specs/mandatory-ticket-fields.md: log or reject workflow records missing a mandatory
// value. The engine reads no config itself.
setMandatoryFieldsMode(env.MANDATORY_FIELDS_MODE);

// ── PII-aware entity audit hook ───────────────────────────────────────────────
// Registered once at module load so it is active for every entity mutation.
// The hook receives the same db/tx as the mutation — audit is in the same
// connection and, when the caller uses withTenantContext, the same transaction.
registerEntityAuditHook(async (p) => {
  await writeAuditEntry(p.db, {
    tenantId: p.tenantId,
    actorId: p.actorId,
    actorType: p.actorType,
    actingPersonId: p.actingPersonId,
    metadata: p.metadata,
    resourceType: p.resourceType,
    resourceId: p.resourceId,
    action: p.action,
    beforeSnapshot: p.beforeSnapshot,
    afterSnapshot: p.afterSnapshot,
    entityFields: p.entityFields,
  });
});

type AppVars = { Variables: { auth: AuthContext; requestId: string } };

export function createApp(): Hono<AppVars> {
  const app = new Hono<AppVars>();

  // ADR-012 Phase G, spec R6 — a startup sanity warning, not a hard failure:
  if (env.JWT_MAX_TOKEN_AGE_SECONDS > 30 * 60) {
    logger.warn(
      { jwtMaxTokenAgeSeconds: env.JWT_MAX_TOKEN_AGE_SECONDS },
      "JWT_MAX_TOKEN_AGE_SECONDS is set to a value (>30min) that weakens the third-party acting-person token-freshness check",
    );
  }

  // Middleware order matters:
  // 1. CORS — before everything else so preflight OPTIONS requests are handled immediately
  const ALLOWED_ORIGINS =
    env.NODE_ENV === "production"
      ? [env.CORS_ORIGIN ?? ""].filter(Boolean)
      : null; // null = use the localhost-wildcard logic below in dev/test

  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (
          env.NODE_ENV !== "production" &&
          origin.startsWith("http://localhost:")
        ) {
          return origin;
        }
        if (ALLOWED_ORIGINS?.includes(origin)) {
          return origin;
        }
        return ALLOWED_ORIGINS?.[0] ?? "http://localhost:3001";
      },
      allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "X-Correlation-ID",
        "X-Platform-Admin-Mfa",
      ],
      exposeHeaders: ["X-Correlation-ID"],
      credentials: true,
    }),
  );

  // 3. Correlation ID — must be early so all downstream logs carry the request ID
  app.use("*", correlationId());

  app.use("*", telemetry());

  app.use("*", httpsEnforcement());
  // 4. Hono request logger
  app.use("*", honoLogger());
  // Readiness: unauthenticated, and ahead of the rate limiter because that needs Redis. The
  // probes are shared between callers, so repeated requests do not add load.
  app.get("/ready", async (c) =>
    (await isReady())
      ? c.json({ status: "ready" })
      : c.json({ status: "not_ready" }, 503),
  );

  // 5. Rate limiter — before auth so unauthenticated flood is blocked cheaply
  app.use("*", rateLimit());
  // 5b. Body-size cap — after the rate limiter so a flood is refused first, before auth reads a body
  app.use("*", requestBodyLimit());
  // 6. Error handler — app.onError is the correct Hono v4 API for route errors
  app.onError(handleError);

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.get("/metrics", async (c) => {
    const authHeader = c.req.header("Authorization");
    if (!env.METRICS_TOKEN || authHeader !== `Bearer ${env.METRICS_TOKEN}`) {
      return c.text("Unauthorized", 401);
    }
    try {
      const data = await getSerializedMetrics();
      c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
      return c.text(data);
    } catch (err) {
      logger.error({ err }, "Failed to serialize metrics");
      return c.text("Error generating metrics", 500);
    }
  });

  // OpenAPI spec — unauthenticated, served from generated static object
  app.get("/openapi.json", (c) => c.json(openApiSpec));

  // Temporary debug route — shows the parsed auth context for the current token.
  // Restricted to superadmin to prevent any authenticated user from probing their own context.
  if (env.NODE_ENV !== "production") {
    app.get("/auth/debug", requireAuth(), requireRole("superadmin"), (c) => {
      const auth = c.get("auth");
      return c.json({ data: auth });
    });
  }

  // Asked by the admin UI before rendering any page (docs/specs/tenant-access-gate.md).
  app.route("/auth", accessRouter);
  app.route("/entity-types", entityTypesRouter);
  app.route("/entities", entitiesRouter);
  app.route("/workflows", workflowsRouter);
  app.route("/automation-rules", automationRulesRouter);
  app.route("/api-keys", apiKeysRouter);
  app.route("/modules", modulesRouter);
  app.route("/plugins", pluginsRouter);
  app.route("/admin/view-configs", viewConfigsRouter);
  app.route("/admin/teams", teamsRouter);
  app.route("/admin/services", servicesRouter);
  app.route("/admin/on-call-schedules", onCallSchedulesRouter);
  app.route("/admin/on-call-rotations", onCallRotationsRouter);
  app.route("/admin/schedule-rules", scheduleRulesRouter);
  app.route("/admin/labels", labelsRouter);
  app.route("/admin/notification-policies", notificationPoliciesRouter);
  app.route("/admin/members", membersRouter);
  app.route("/admin/workflow-roles", workflowRolesRouter);
  app.route("/roles", rolesRouter);
  app.route("/users", usersRouter);
  app.route("/files", filesRouter);
  app.route("/admin", adminRouter);
  // Never shared with any admin/user route tree above -- requirePlatformAdmin() (not
  // requireAuth()) is this tree's only auth check (docs/specs/multi-org-sandbox.md R1).
  app.route("/platform-admin", platformAdminRouter);
  app.route("/preferences", preferencesRouter);
  app.route("/me", meRouter);
  app.route("/public", publicRouter);
  app.route("/client-errors", clientErrorsRouter);
  app.route("/saved-views", savedViewsRouter);
  app.route("/superset", reportingRouter);
  app.route("/notifications", notificationsRouter);
  app.route("/exports", exportsRouter);
  app.route("/dashboard", dashboardRouter);
  app.route("/connectors", connectorsRouter);
  app.route("/outbound-data-register", outboundDataRegisterRouter);
  app.route("/unmatched-people", unmatchedPeopleRouter);
  app.route("/event-subscriptions", eventSubscriptionsRouter);
  app.route("/org-directory", orgDirectoryRouter);
  // ADR-012 Phase B — third-party ticket-lifecycle API, versioned separately
  // from every other route above since it's a public/partner-facing surface
  // (ADR-010) rather than the admin-ui's own internal API.
  app.route("/api/v1", thirdPartyRouter);
  // Unauthenticated by design — HMAC-verified inside the handler, per
  // ADR-009 Decision #3. AC2's pre-auth, IP-keyed flood guard is already
  // satisfied by the global rateLimit() middleware applied above (step 4) —
  // no separate route-level guard needed for this route specifically.
  app.route("/webhooks", webhooksRouter);

  return app;
}
