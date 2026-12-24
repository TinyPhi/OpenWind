/**
 * Roles in use — ADR-030 Decision 4. Admin-only: for each of the tenant's workflows, the role names its
 * transitions use, how many people in the caller's own organisation hold each, and whether the project
 * defines it. `orgId` comes from the token only, so another organisation's holders are never counted.
 */

import { Hono } from "hono";
import { requireAuth, requireRole } from "@platform/auth";
import { db } from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { buildRolesReport } from "../../lib/workflow-roles-report.js";

type Vars = { Variables: { auth: AuthContext } };

export const workflowRolesRouter = new Hono<Vars>();

workflowRolesRouter.get(
  "/",
  requireAuth(db),
  requireRole("admin"),
  async (c) => {
    const { tenantId, orgId } = c.get("auth");
    const report = await buildRolesReport(tenantId, orgId);
    return c.json({ data: report });
  },
);
