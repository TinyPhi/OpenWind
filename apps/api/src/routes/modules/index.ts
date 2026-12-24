import { Hono } from "hono";
import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import type { AuthContext } from "@platform/auth";
import { requireAuth, requireRole } from "@platform/auth";
import { db } from "@platform/db";
import { logger } from "@platform/logger";
import { ModuleService } from "../../services/module-service.js";
import { summarizeModuleRoles } from "../../lib/workflow-roles-report.js";

type Vars = { Variables: { auth: AuthContext } };

const router = new Hono<Vars>();

const SlugParamSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/, "Invalid module slug"),
});

const InstallBodySchema = z.object({
  workflowName: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[a-zA-Z0-9 _-]+$/, "Invalid workflow name")
    .optional(),
});

const VisibilityBodySchema = z.object({
  isVisible: z.boolean(),
});

// Require authentication for all module routes
router.use("*", requireAuth(db));

// List modules status for the current tenant. By default, always filtered to
// globally-visible templates — including for admin, so the Templates page
// reflects what's actually enabled for everyone. Pass ?includeHidden=true
// (admin only) to also see hidden templates — used by the Settings page's
// visibility-management view, not by the regular Templates page.
router.get("/", async (c) => {
  const auth = c.get("auth");
  const includeHidden =
    c.req.query("includeHidden") === "true" && auth.roles.includes("admin");
  try {
    const list = await ModuleService.listModules(auth.tenantId, includeHidden);
    return c.json({ data: list });
  } catch (err: unknown) {
    logger.error({ err, tenantId: auth.tenantId }, "listModules failed");
    return c.json(
      { error: "INTERNAL_ERROR", message: "An unexpected error occurred" },
      500,
    );
  }
});

// Install a module (admin only)
router.post(
  "/:slug/install",
  requireRole("admin"),
  zValidator("param", SlugParamSchema),
  zValidator("json", InstallBodySchema),
  async (c) => {
    const auth = c.get("auth");
    const { slug } = c.req.valid("param");
    const { workflowName } = c.req.valid("json");

    try {
      // The installing admin owns the module's seeded workflows
      // (docs/specs/mandatory-ticket-fields.md R7).
      await ModuleService.installModule(auth.tenantId, slug, {
        installedBy: auth.userId,
        ...(workflowName !== undefined ? { workflowName } : {}),
      });
      // ADR-030 Decision 5: an install is never blocked by roles; it says which ones nobody can use yet.
      const roles = await summarizeModuleRoles(auth.tenantId, auth.orgId, slug);
      return c.json({ data: { slug, status: "installed", roles } }, 201);
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, slug },
        "installModule failed",
      );
      return c.json(
        { error: "INSTALL_FAILED", message: "Failed to install module" },
        500,
      );
    }
  },
);

// Uninstall a module (admin only)
router.post(
  "/:slug/uninstall",
  requireRole("admin"),
  zValidator("param", SlugParamSchema),
  async (c) => {
    const auth = c.get("auth");
    const { slug } = c.req.valid("param");

    try {
      await ModuleService.uninstallModule(auth.tenantId, slug);
      // Uninstall only takes the slug off the installed list (#1252). Nothing else reads that
      // list, so the module's automations keep running; say so, so nobody reads "uninstalled" as
      // "switched off" or "deleted".
      return c.json({
        data: {
          slug,
          status: "uninstalled",
          dataRetained: true,
          message:
            "The module is removed from your installed list. Its records, workflows and automation rules are not deleted and keep working; uninstalling does not switch off its automations.",
        },
      });
    } catch (err: unknown) {
      logger.error(
        { err, tenantId: auth.tenantId, slug },
        "uninstallModule failed",
      );
      return c.json(
        { error: "UNINSTALL_FAILED", message: "Failed to uninstall module" },
        500,
      );
    }
  },
);

// Toggle a template's global, platform-wide visibility (admin only — the
// platform's top role, no separate superadmin tier). When hidden, the
// template disappears from every tenant's Templates page for non-admin
// roles (agent/user).
router.patch(
  "/:slug/visibility",
  requireRole("admin"),
  zValidator("param", SlugParamSchema),
  zValidator("json", VisibilityBodySchema),
  async (c) => {
    const { slug } = c.req.valid("param");
    const { isVisible } = c.req.valid("json");
    try {
      await ModuleService.setVisibility(slug, isVisible);
      return c.json({ data: { slug, isVisible } });
    } catch (err: unknown) {
      logger.error({ err, slug }, "setVisibility failed");
      return c.json(
        {
          error: "VISIBILITY_UPDATE_FAILED",
          message: "Failed to update module visibility",
        },
        500,
      );
    }
  },
);

export { router as modulesRouter };
