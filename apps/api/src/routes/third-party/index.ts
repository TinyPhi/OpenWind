import { Hono } from "hono";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import { listThirdPartyWorkflowsHandler } from "./workflows.js";
import { getThirdPartyWorkflowFieldsHandler } from "./workflow-fields.js";
import {
  getThirdPartyTicketHandler,
  createThirdPartyTicketHandler,
} from "./tickets.js";
import { executeThirdPartyTransitionHandler } from "./transitions.js";
import { createThirdPartyChildHandler } from "./children.js";
import { createThirdPartyCommentHandler } from "./comments.js";
import { presignAttachmentHandler } from "./attachments-presign.js";
import { uploadAttachmentHandler } from "./attachments-upload.js";
import { downloadAttachmentHandler } from "./attachments-download.js";
import {
  updateSourceByIdHandler,
  updateSourceByKeyHandler,
} from "./source-updates.js";
import {
  upsertServiceEventSubscriptionHandler,
  getServiceEventSubscriptionHandler,
  deleteServiceEventSubscriptionHandler,
  rotateServiceEventSubscriptionSecretHandler,
} from "./event-subscription.js";

const router = new Hono<{
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
}>();

router.get("/workflows", ...listThirdPartyWorkflowsHandler);
router.get(
  "/workflows/:workflowId/fields",
  ...getThirdPartyWorkflowFieldsHandler,
);
router.post("/tickets", ...createThirdPartyTicketHandler);
router.get("/tickets/:id", ...getThirdPartyTicketHandler);
router.post("/tickets/:id/transitions", ...executeThirdPartyTransitionHandler);
router.post("/tickets/:id/comments", ...createThirdPartyCommentHandler);
router.post("/tickets/:id/children", ...createThirdPartyChildHandler);
router.post("/attachments/presign", ...presignAttachmentHandler);
router.put("/attachments/:id/upload", ...uploadAttachmentHandler);
router.put("/tickets/:id/source", ...updateSourceByIdHandler);
router.post(
  "/workflows/:workflowId/source-updates",
  ...updateSourceByKeyHandler,
);
router.get("/attachments/:id/download", ...downloadAttachmentHandler);
router.put("/event-subscription", ...upsertServiceEventSubscriptionHandler);
router.get("/event-subscription", ...getServiceEventSubscriptionHandler);
router.delete("/event-subscription", ...deleteServiceEventSubscriptionHandler);
router.post(
  "/event-subscription/rotate-secret",
  ...rotateServiceEventSubscriptionSecretHandler,
);

export { router as thirdPartyRouter };
