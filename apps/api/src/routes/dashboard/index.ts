import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import { myViewHandler } from "./my-view.js";
import { orgViewHandler, orgViewHasReportsHandler } from "./org-view.js";
import { teamMemberViewHandler } from "./team-member-view.js";
import { overviewHandler } from "./overview.js";

const router = new Hono<{ Variables: { auth: AuthContext } }>();

router.get("/my-view", ...myViewHandler);
// Staff overview: tenant-wide counts and trends for admin and agent (docs/specs/overview-dashboard.md).
router.get("/overview", ...overviewHandler);
// My Org View (docs/specs/my-org-view.md).
router.get("/org-view/has-reports", ...orgViewHasReportsHandler);
router.get("/org-view", ...orgViewHandler);
// "View as subordinate" (docs/specs/my-org-view.md R9).
router.get("/team-member-view/:userId", ...teamMemberViewHandler);

export { router as dashboardRouter };
