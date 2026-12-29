import { Hono } from "hono";
import { z } from "zod";
import { requireAuth, type AuthContext } from "@platform/auth";
import { zValidator } from "../../lib/validator.js";
import { createEntityHandler } from "./create.js";
import { getEntityHandler } from "./get.js";
import { updateEntityHandler } from "./update.js";
import { deleteEntityHandler } from "./delete.js";
import { listEntitiesHandler } from "./list.js";
import { setEntityStateHandler } from "./set-state.js";
import { overrideStateHandler } from "./override-state.js";
import { createRelationHandler } from "./create-relation.js";
import { listRelationsHandler } from "./list-relations.js";
import { deleteRelationHandler } from "./delete-relation.js";
import { createReferenceHandler } from "./create-reference.js";
import { deleteReferenceHandler } from "./delete-reference.js";
import { searchEntitiesHandler } from "./search.js";
import { bulkCreateHandler } from "./bulk-create.js";
import { bulkUpdateHandler } from "./bulk-update.js";
import { bulkSetStateHandler } from "./bulk-set-state.js";
import { executeTransitionHandler } from "./execute-transition.js";
import { listTransitionsHandler } from "./list-transitions.js";
import { nextStepsHandler } from "./next-steps.js";
import { listWorkflowEventsHandler } from "./list-workflow-events.js";
import { listEventsHandler } from "./list-events.js";
import { addCommentHandler } from "./add-comment.js";
import { createChildHandler } from "./create-child.js";
import { listChildrenHandler } from "./list-children.js";
import { moveParentHandler } from "./move-parent.js";
import { setChildStatusHandler } from "./set-child-status.js";
import { archiveEntityHandler } from "./archive.js";
import { restoreEntityHandler } from "./restore.js";
import { getAccessHandler } from "./get-access.js";
import { listNotificationFailuresHandler } from "./list-notification-failures.js";
import { grantAccessHandler } from "./grant-access.js";
import { revokeAccessHandler } from "./revoke-access.js";
import { updateAccessHandler } from "./update-access.js";
import { myTicketsHandler } from "./my-tickets.js";
import { requestAccessHandler } from "./request-access.js";
import { listAccessRequestsHandler } from "./list-access-requests.js";
import { resolveAccessRequestHandler } from "./resolve-access-request.js";
import { listAttachmentsHandler } from "./list-attachments.js";
import { createAttachmentHandler } from "./create-attachment.js";
import { deleteAttachmentHandler } from "./delete-attachment.js";
import { addCommentAttachmentHandler } from "./add-comment-attachment.js";
import { deleteCommentAttachmentHandler } from "./delete-comment-attachment.js";
import { createAlertHandler } from "./create-alert.js";
import { listAlertsHandler } from "./list-alerts.js";
import { updateAlertHandler } from "./update-alert.js";
import { deleteAlertHandler } from "./delete-alert.js";
import { createLabelHandler } from "./create-label.js";
import { listLabelsHandler } from "./list-labels.js";
import { deleteLabelHandler } from "./delete-label.js";
import { updateSeverityHandler } from "./update-severity.js";
import { addTagHandler } from "./add-tag.js";
import { listTagsHandler } from "./list-tags.js";
import { removeTagHandler } from "./remove-tag.js";
import { resetSourceRevisionHandler } from "./reset-source-revision.js";

const router = new Hono<{ Variables: { auth: AuthContext } }>();

// Static routes before dynamic /:id to avoid shadowing
router.get("/", ...listEntitiesHandler);
router.post("/", ...createEntityHandler);
router.get("/search", ...searchEntitiesHandler);
router.get("/my-tickets", ...myTicketsHandler);

// Bulk routes — rate-limited to 10 req/min at the gateway layer
router.post("/bulk", ...bulkCreateHandler);
router.patch("/bulk", ...bulkUpdateHandler);
router.post("/bulk/state", ...bulkSetStateHandler);

// The ids in these paths are uuid columns: a malformed one would fail the cast in Postgres (22P02)
// and surface as a 500. Checked here once for every route below, after sign-in. The userId of
// /:id/access/:userId is a sign-in subject, not a uuid.
router.use(
  "/:id/*",
  requireAuth(),
  zValidator("param", z.object({ id: z.guid() })),
);
for (const [path, param] of [
  ["/:id/relations/:relationId", "relationId"],
  ["/:id/references/:relationId", "relationId"],
  ["/:id/access-requests/:reqId", "reqId"],
  ["/:id/attachments/:fileId", "fileId"],
  ["/:id/alerts/:alertId", "alertId"],
  ["/:id/labels/:labelId", "labelId"],
  ["/:id/comments/:eventId/*", "eventId"],
  ["/:id/comments/:eventId/attachments/:fileId", "fileId"],
  ["/:id/tags/:tagId", "tagId"],
] as const) {
  router.use(path, zValidator("param", z.object({ [param]: z.guid() })));
}

router.get("/:id", ...getEntityHandler);
router.patch("/:id", ...updateEntityHandler);
router.delete("/:id", ...deleteEntityHandler);
router.post("/:id/state", ...setEntityStateHandler);
router.post("/:id/override-state", ...overrideStateHandler);

// "/:id/transitions/history" goes first so "/:id/transitions" can't shadow it.
router.get("/:id/transitions/history", ...listWorkflowEventsHandler);
router.get("/:id/transitions", ...listTransitionsHandler);
router.get("/:id/next-steps", ...nextStepsHandler);
router.post("/:id/transitions", ...executeTransitionHandler);

router.get("/:id/events", ...listEventsHandler);
router.post("/:id/comments", ...addCommentHandler);

router.post("/:id/relations", ...createRelationHandler);
router.get("/:id/relations", ...listRelationsHandler);
router.delete("/:id/relations/:relationId", ...deleteRelationHandler);

router.post("/:id/references", ...createReferenceHandler);
router.delete("/:id/references/:relationId", ...deleteReferenceHandler);

router.post("/:id/children", ...createChildHandler);
router.get("/:id/children", ...listChildrenHandler);
router.patch("/:id/parent", ...moveParentHandler);
router.patch("/:id/child-status", ...setChildStatusHandler);
router.post("/:id/archive", ...archiveEntityHandler);
router.post("/:id/restore", ...restoreEntityHandler);

router.get("/:id/notification-failures", ...listNotificationFailuresHandler);
router.get("/:id/access", ...getAccessHandler);
router.post("/:id/access", ...grantAccessHandler);
router.patch("/:id/access/:userId", ...updateAccessHandler);
router.delete("/:id/access/:userId", ...revokeAccessHandler);

router.post("/:id/access-requests", ...requestAccessHandler);
router.get("/:id/access-requests", ...listAccessRequestsHandler);
router.patch("/:id/access-requests/:reqId", ...resolveAccessRequestHandler);

router.get("/:id/attachments", ...listAttachmentsHandler);
router.post("/:id/attachments", ...createAttachmentHandler);
router.delete("/:id/attachments/:fileId", ...deleteAttachmentHandler);

router.post("/:id/alerts", ...createAlertHandler);
router.get("/:id/alerts", ...listAlertsHandler);
router.patch("/:id/alerts/:alertId", ...updateAlertHandler);
router.delete("/:id/alerts/:alertId", ...deleteAlertHandler);

router.post("/:id/labels", ...createLabelHandler);
router.get("/:id/labels", ...listLabelsHandler);
router.delete("/:id/labels/:labelId", ...deleteLabelHandler);

router.post(
  "/:id/comments/:eventId/attachments",
  ...addCommentAttachmentHandler,
);
router.delete(
  "/:id/comments/:eventId/attachments/:fileId",
  ...deleteCommentAttachmentHandler,
);

router.patch("/:id/severity", ...updateSeverityHandler);
router.post("/:id/tags", ...addTagHandler);
router.get("/:id/tags", ...listTagsHandler);
router.delete("/:id/tags/:tagId", ...removeTagHandler);
router.post("/:id/reset-source-revision", ...resetSourceRevisionHandler);

export { router as entitiesRouter };
