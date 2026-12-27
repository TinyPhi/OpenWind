import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { requireAuth, requireActingPerson } from "@platform/auth";
import {
  withTenantContext,
  db,
  entityInstances,
  workflowEvents,
  outboxEvents,
} from "@platform/db";
import { logger } from "@platform/logger";
import { writeAuditEntry } from "@platform/audit";
import { thirdPartyAuditActor } from "./audit-actor.js";
import { applicationActorIdFromUserId } from "../../lib/application-actor-id.js";
import { resolveOriginOidcClientId } from "../../lib/resolve-origin-oidc-client-id.js";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";
import { requireTicketScope } from "./require-ticket-scope.js";
import { forwardResponseHeaders } from "./utils.js";
import {
  hasEntityCommentAccessFull,
  isTransferredClosedItem,
} from "../../lib/entity-access.js";
import { mentionResolutionQueue } from "../../lib/mention-resolution-queue.js";
import {
  referenceAttachments,
  AttachmentReferenceError,
  MAX_ATTACHMENTS_PER_TICKET,
} from "./attachments-reference.js";
import { notFound } from "./not-found.js";
import { withIdempotency, isIdempotencyStatus } from "../../lib/idempotency.js";

// Same forbidden-char set as validate-fields-payload.ts (ADR-012 Phase B,
// R11) — null byte/control-character rejection at ingress, ahead of any
// downstream rendering. Tab/LF/CR (0x09/0x0A/0x0D) are legitimate in
// free-text comment bodies.
// eslint-disable-next-line no-control-regex -- intentional: this IS the control-character check.
const FORBIDDEN_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

const CreateThirdPartyCommentSchema = z.object({
  text: z
    .string()
    .min(1)
    .max(4000)
    .refine((v) => !FORBIDDEN_CHAR_PATTERN.test(v), {
      message: "text contains a null byte or control character",
    }),
  // Accepts a userId, email, or username (loginName) -- never a free-text
  // display name (spec R4; see resolveIdentifier in
  // mention-resolution-worker.ts for the exact three-way match). Resolution
  // happens fully async, after this response is already sent (spec R5/R6).
  // An identifier that fails to resolve never blocks or changes this
  // response (a same-day 422-on-failure design was tried and reverted once
  // security review flagged it as a fast, scriptable "does this identifier
  // exist" oracle) -- instead the worker's outcome-3 branch posts a "System
  // Agent" reply comment notifying the original commenter, so the failure
  // is only ever visible to the one person who submitted it, through a real
  // notification, never through the API response itself.
  // PR #576 review (PrabhuVijit, F2/M4) -- per-item length bound, same
  // rationale as tickets.ts/children.ts's assignedTo field.
  mentions: z.array(z.string().trim().min(1).max(256)).max(20).default([]),
  // ADR-012 Phase D, spec R3 -- references completed attachment uploads;
  // never file content itself (spec R2, see attachments-presign.ts).
  attachmentIds: z.array(z.guid()).max(MAX_ATTACHMENTS_PER_TICKET).default([]),
});

/**
 * POST /api/v1/tickets/:id/comments — ADR-012 Phase C, spec R1/R2/R3.
 *
 * Access-gated via hasEntityCommentAccessFull — the same helper add-comment.ts
 * (the human-UI route) now uses, extracted specifically so this endpoint
 * doesn't duplicate that ACL logic (spec R2, closes enablement-phases gap
 * #2). Always 404 on denial, same convention as Phase B's ticket-detail
 * route (no distinguishable access-denied response).
 *
 * The acting person has no internal RBAC role in this system (same rationale
 * as tickets.ts's third-party handlers) — passing an empty roles array means
 * hasEntityCommentAccessFull's admin/agent bypass never fires, and access
 * reduces purely to ownership/__accessUsers level/workflow-admin status.
 */
export const createThirdPartyCommentHandler = factory.createHandlers(
  requireAuth(db),
  requireActingPerson(),
  requireTicketScope("comment"),
  zValidator("json", CreateThirdPartyCommentSchema),
  async (c) => {
    const id = c.req.param("id") ?? "";
    const { tenantId, orgId, userId: authUserId } = c.get("auth");
    const {
      userId: actingPersonId,
      isService,
      serviceSourceSlug,
      serviceSlugTransferredAt,
    } = c.get("actingPerson");
    const { text, mentions, attachmentIds } = c.req.valid("json");
    const applicationActorId = applicationActorIdFromUserId(authUserId);
    const idempotencyKey = c.req.header("Idempotency-Key");

    const [instance] = await withTenantContext(tenantId, (tx) =>
      tx
        .select({
          id: entityInstances.id,
          workflowId: entityInstances.workflowId,
          currentState: entityInstances.currentState,
          assignedTo: entityInstances.assignedTo,
          createdBy: entityInstances.createdBy,
          sourceSystem: entityInstances.sourceSystem,
          closedAt: entityInstances.closedAt,
          fields: entityInstances.fields,
        })
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.id, id),
            eq(entityInstances.tenantId, tenantId),
          ),
        )
        .limit(1),
    );

    if (!instance?.workflowId) {
      return notFound(c);
    }
    const workflowId = instance.workflowId;

    // docs/specs/third-party-api-origin-tagging.md §V -- same fail-closed
    // rationale as tickets.ts's identical check (the key just authenticated
    // this request; a null here means it was revoked/deleted in between). A
    // service's `service:<id>` identity stands in as the client (#1558).
    const originOidcClientId =
      isService === true
        ? actingPersonId
        : await resolveOriginOidcClientId(tenantId, applicationActorId);
    if (isService !== true && !originOidcClientId) {
      return c.json({ error: "UNAUTHORIZED", message: "Invalid API key" }, 401);
    }

    // hasEntityCommentAccessFull does an internal getWorkflow lookup, which
    // can throw WORKFLOW_NOT_FOUND if the workflow is deleted between the
    // instance fetch above and this call (#184, same race add-comment.ts
    // handles). Caught here and folded into the same notFound() every other
    // denial on this route returns — this route's own isolation tests assert
    // an identical 404 body regardless of cause, stricter than
    // handleEntityError's differently-shaped WORKFLOW_NOT_FOUND body.
    const serviceAccess = {
      isService,
      serviceSourceSlug,
      serviceSlugTransferredAt,
    };
    let allowed: boolean;
    try {
      allowed = await withTenantContext(tenantId, (tx) =>
        hasEntityCommentAccessFull(
          tx,
          tenantId,
          instance,
          actingPersonId,
          [],
          serviceAccess,
        ),
      );
    } catch {
      return notFound(c);
    }
    if (!allowed) {
      // Best-effort: nothing has mutated yet on this path, so a failure here
      // must never turn a correct 404 denial into a 500 -- same pattern as
      // transitions.ts's denied-branch audit write.
      try {
        await withTenantContext(tenantId, (tx) =>
          writeAuditEntry(tx, {
            tenantId,
            ...thirdPartyAuditActor(applicationActorId, {
              userId: actingPersonId,
              isService,
            }),
            resourceType: "ticket",
            resourceId: id,
            action: "comment.access_denied",
          }),
        );
      } catch (auditErr) {
        logger.warn(
          { auditErr, tenantId, instanceId: id },
          "third-party comment: denied-attempt audit write failed",
        );
      }
      return notFound(c);
    }

    // Integration contract D3 / R2: work items closed before (or at) a slug transfer
    // are read-only to the successor service.
    if (isTransferredClosedItem(instance, serviceAccess)) {
      return c.json(
        {
          error: "SOURCE_TRANSFERRED_READ_ONLY",
          message:
            "Work item closed before or at slug transfer is read-only to the successor service",
        },
        403,
      );
    }

    // ADR-012 Phase G, spec R3/R4/R5 -- everything from here down (attachment
    // binding, the comment insert + its audit entry, the outbox write,
    // mention enqueue) is the actual mutating action idempotency protects. A
    // cache-hit replay skips all of it, including the fire-and-forget side
    // effects and the audit write, since they already ran on the original
    // request.
    const response = await withIdempotency(
      {
        tenantId,
        applicationActorId,
        actingPersonId,
        idempotencyKey,
      },
      { ticketId: id, text, mentions, attachmentIds },
      async () => {
        // Validate + bind attachment references BEFORE creating the comment
        // (spec R3) -- a rejected reference must never leave an orphaned
        // comment behind. This runs in its own transaction, separate from the
        // comment insert below (unlike tickets.ts, which shares one transaction
        // with createEntity) -- if the bind succeeds here but the insert below
        // fails for an unrelated reason, the attachment stays bound with no
        // comment referencing it. Accepted: the attachment is still
        // tenant/ticket-scoped and access-gated identically either way, and the
        // idempotent-re-reference path (see attachments-reference.ts) lets a
        // retried request safely re-bind to the same ticket.
        try {
          await withTenantContext(tenantId, (tx) =>
            referenceAttachments(
              tx,
              tenantId,
              id,
              attachmentIds,
              actingPersonId,
              applicationActorId,
              isService,
            ),
          );
        } catch (err) {
          if (err instanceof AttachmentReferenceError) {
            const status = isIdempotencyStatus(err.status) ? err.status : 500;
            return {
              status,
              body: err.body,
              doNotCache: status >= 500,
            };
          }
          throw err;
        }

        // actorType/actingPersonId in metadata (not a dedicated column —
        // workflow_events has no actor-type/acting-person columns, unlike
        // admin_audit_log's Phase B additions) is what makes this comment
        // attributable to app+person for the ticket timeline (spec R10); the
        // timeline UI's own app-tag/person-name rendering is T7a, not this task.
        const [event] = await withTenantContext(tenantId, async (tx) => {
          const [inserted] = await tx
            .insert(workflowEvents)
            .values({
              tenantId,
              instanceId: id,
              workflowId,
              fromState: instance.currentState,
              toState: instance.currentState,
              // The canonical triggered_by value for an API call is "api";
              // "api_key" is an actor type, not a trigger (as child-relations.ts maps it).
              triggeredBy: "api",
              actorId: actingPersonId,
              comment: null,
              // Same actor as the audit row below: a service key's comment
              // names the service, with the key id and no acting person (#1473).
              metadata: {
                type: "comment",
                text,
                ...(isService === true
                  ? { actorType: "service", apiKeyId: applicationActorId }
                  : { actorType: "api_key", actingPersonId }),
              },
              originMechanism: "api",
              originOidcClientId,
              originPerformerUserId: actingPersonId,
            })
            .returning();
          if (inserted) {
            await writeAuditEntry(tx, {
              tenantId,
              ...thirdPartyAuditActor(
                applicationActorId,
                { userId: actingPersonId, isService },
                { eventId: inserted.id },
              ),
              resourceType: "ticket",
              resourceId: id,
              action: "comment.created",
            });
          }
          return [inserted];
        });

        if (!event) {
          return {
            status: 500,
            body: {
              error: "INTERNAL_ERROR",
              message: "Failed to record comment",
            },
            doNotCache: true,
          };
        }

        // Fires for every comment, same as add-comment.ts's own comment.created
        // write -- feeds the ticket-room WS live-push path and comment-triggered
        // automations. Without this, a third-party-posted comment silently never
        // reaches either. Fire-and-forget: an outbox write failure must never
        // turn an already-successful comment creation into an error response.
        try {
          await withTenantContext(tenantId, (tx) =>
            tx.insert(outboxEvents).values({
              tenantId,
              eventType: "comment.created",
              version: 1,
              payload: {
                eventType: "comment.created",
                version: 1,
                tenantId,
                instanceId: id,
                actorId: actingPersonId,
                commentId: event.id,
              },
            }),
          );
        } catch (outboxErr) {
          logger.warn(
            {
              outboxErr,
              tenantId,
              instanceId: id,
              eventType: "comment.created",
            },
            "third-party comment: outbox write failed — live push/automations missed, primary operation succeeded",
          );
        }

        // Enqueue-only, never awaited past the add — resolution must never add
        // latency to this response (spec R5/R6: the response has to be identical
        // and equally fast regardless of what any mention will resolve to, which
        // is only true if resolution happens strictly after this point). A queue
        // failure here is logged by BullMQ's own Redis-connection error handling
        // and does not fail the comment itself — the comment succeeded; only its
        // mentions would silently not resolve, which is an accepted trade-off of
        // the fire-and-forget enqueue (no synchronous confirmation is possible
        // without reintroducing the very latency this design avoids).
        // ADR-012 Amendment 1 S6: mentions in a service's comment resolve to
        // nothing and never auto-grant access.
        if (isService !== true) {
          for (const mentionIdentifier of mentions) {
            void mentionResolutionQueue.add("resolve", {
              tenantId,
              orgId: orgId ?? "",
              ticketId: id,
              workflowId,
              mentionIdentifier,
              actingPersonId,
              commentId: event.id,
            });
          }
        }

        return { status: 201, body: { data: { id: event.id } } };
      },
    );

    forwardResponseHeaders(c, response);

    return c.json(response.body as object, response.status);
  },
);
