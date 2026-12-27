import { z } from "zod";
import { eq, and, isNull } from "drizzle-orm";
import { requireAuth, requireActingPerson } from "@platform/auth";
import { withTenantContext, db, entityInstances } from "@platform/db";
import { createChildRelation, EntityError } from "@platform/entity-engine";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";
import { requireTicketScope } from "./require-ticket-scope.js";
import { forwardResponseHeaders } from "./utils.js";
import {
  hasEntityAccess,
  isTransferredClosedItem,
} from "../../lib/entity-access.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { validateFieldsPayload } from "./validate-fields-payload.js";
import { notFound } from "./not-found.js";
import { withIdempotency, isIdempotencyStatus } from "../../lib/idempotency.js";
import { writeAuditEntry } from "@platform/audit";
import { thirdPartyAuditActor } from "./audit-actor.js";
import { logger } from "@platform/logger";
import { applicationActorIdFromUserId } from "../../lib/application-actor-id.js";
import { resolveOriginOidcClientId } from "../../lib/resolve-origin-oidc-client-id.js";
import {
  isMachineActorId,
  resolveOrgMemberUserId,
} from "../../lib/resolve-org-member.js";
import { postSystemComment } from "../../lib/post-system-comment.js";
import { postRemarkComment } from "../../lib/post-remark-comment.js";
import { redactEntityFieldsForThirdParty } from "../../lib/redact-entity-fields.js";
import { stripInternalFields } from "../../lib/strip-internal-fields.js";

const CreateThirdPartyChildSchema = z.object({
  entityTypeId: z.guid(),
  fields: z.record(z.string(), z.unknown()).default({}),
  // Mandatory platform-wide invariant on every creation path (this route,
  // entities/create.ts, third-party/tickets.ts) -- title, assignedTo, and
  // dueDate are required on every ticket, on every workflow, no exceptions.
  // Previously assignedTo was optional here and dueDate didn't exist on
  // this schema at all -- trivially bypassed by any direct API call. Not a
  // per-workflow toggle like a workflow's own custom entity_fields.
  //
  // PR #576 review (PrabhuVijit, F2/M4) -- bounded + trimmed, same rationale
  // as tickets.ts's identical schema field.
  assignedTo: z.string().trim().min(1).max(256),
  dueDate: z.string().datetime(),
  remark: z.string().trim().min(1).max(4000),
  // No state/currentState field, same rationale as Phase B's ticket-create
  // schema (spec R6 pattern) — a sub-ticket is always created into its own
  // "open" child_status, never a caller-supplied value.
});

/**
 * POST /api/v1/tickets/:id/children — ADR-012 Phase C, spec R9.
 *
 * Access to the *parent* ticket is gated the same way ticket detail is
 * (hasEntityAccess — any recognized access level, not the stricter
 * comment-only tier comments.ts uses, since creating a sub-ticket is closer
 * to "I can see/work this ticket" than "I can specifically comment on it").
 * Always 404 on denial, same convention as the rest of this API.
 *
 * 1-level nesting cap (spec R9): if the target parent is itself already a
 * child (ancestorDepth >= 1) — regardless of whether that parent was created
 * via this API or the UI — a further child cannot be created through this
 * endpoint. This is an API-specific restriction layered on top of
 * createChildRelation's own general CHILD_DEPTH_EXCEEDED check (which is
 * keyed off the workflow's own, possibly deeper, max_child_depth setting).
 * Enforced via createChildRelation's maxAncestorDepth param, checked under
 * the same row lock as everything else it validates — a separate, unlocked
 * pre-check here would race against a concurrent moveChildRelation call
 * that reparents the target between this check and the actual create.
 */
export const createThirdPartyChildHandler = factory.createHandlers(
  requireAuth(db),
  requireActingPerson(),
  requireTicketScope("subticket"),
  zValidator("json", CreateThirdPartyChildSchema),
  async (c) => {
    const parentId = c.req.param("id") ?? "";
    const { tenantId, orgId, userId: authUserId } = c.get("auth");
    const {
      userId: actingPersonId,
      isService,
      serviceSourceSlug,
      serviceSlugTransferredAt,
    } = c.get("actingPerson");
    const input = c.req.valid("json");
    const applicationActorId = applicationActorIdFromUserId(authUserId);
    const idempotencyKey = c.req.header("Idempotency-Key");

    // ADR-012 Amendment 1 S8: Idempotency-Key is mandatory on service sub-ticket
    // create as well as top-level ticket create.
    if (isService === true && !idempotencyKey?.trim()) {
      return c.json(
        {
          error: "IDEMPOTENCY_KEY_REQUIRED",
          message: "Idempotency-Key header is required for service keys",
        },
        400,
      );
    }

    const fieldsCheck = validateFieldsPayload(input.fields);
    if (!fieldsCheck.ok) {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: "Validation failed",
          fields: { fields: fieldsCheck.reason },
        },
        422,
      );
    }

    // docs/specs/third-party-api-origin-tagging.md R4/§V -- sub-tickets follow
    // the exact same tagging rules as top-level tickets (see tickets.ts's
    // identical check for the full rationale, and for a service's identity
    // standing in as the client, #1558).
    const originOidcClientId =
      isService === true
        ? actingPersonId
        : await resolveOriginOidcClientId(tenantId, applicationActorId);
    if (isService !== true && !originOidcClientId) {
      return c.json({ error: "UNAUTHORIZED", message: "Invalid API key" }, 401);
    }

    // deletedAt filtered out here (unlike a plain existence check) so a
    // soft-deleted parent 404s at this route the same way getEntity already
    // does for the sibling GET route — otherwise it would pass this access
    // check, then fail inside createChildRelation's own re-fetch with a
    // differently-shaped error, reopening the existence-oracle leak the
    // design doc's Round 2 finding required closed.
    const [parent] = await withTenantContext(tenantId, (tx) =>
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
            eq(entityInstances.id, parentId),
            eq(entityInstances.tenantId, tenantId),
            isNull(entityInstances.deletedAt),
          ),
        )
        .limit(1),
    );

    if (!parent) {
      return notFound(c);
    }

    const serviceAccess = {
      isService,
      serviceSourceSlug,
      serviceSlugTransferredAt,
    };
    const allowed = await withTenantContext(tenantId, (tx) =>
      hasEntityAccess(tx, tenantId, parent, actingPersonId, [], serviceAccess),
    );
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
            resourceId: parentId,
            action: "child.access_denied",
          }),
        );
      } catch (auditErr) {
        logger.warn(
          { auditErr, tenantId, parentId },
          "third-party sub-ticket create: denied-attempt audit write failed",
        );
      }
      return notFound(c);
    }

    // Integration contract D3 / R2: work items closed before (or at) a slug transfer
    // are read-only to the successor service.
    if (isTransferredClosedItem(parent, serviceAccess)) {
      return c.json(
        {
          error: "SOURCE_TRANSFERRED_READ_ONLY",
          message:
            "Work item closed before or at slug transfer is read-only to the successor service",
        },
        403,
      );
    }

    // assignedTo resolution -- same rationale/behavior as tickets.ts's
    // identical check (accepts either a raw user id or a username). Runs
    // only after the parent-access check above -- ported alongside the
    // sibling AuthNexus fork's own security-review fix, which moved this
    // here specifically so the org-lookup (and the accepted real-org-member
    // oracle it exposes) can't be probed via a nonexistent or inaccessible
    // parent ticket id.
    // Policy (ported from the sibling AuthNexus fork, revised from an
    // earlier 422-on-failure design tried the same day): an unresolvable
    // assignedTo no longer blocks sub-ticket creation. The sub-ticket is
    // always created (unassigned if resolution failed), and the caller
    // learns about the failure only via a system-generated comment
    // notification below, never via a synchronous 422. assignedTo is
    // mandatory (CreateThirdPartyChildSchema) but that only means the
    // caller must send something -- resolution can still fail, orthogonally.
    let resolvedAssignedTo: string | undefined;
    let assignedToUnresolved = false;
    // PR #576 review (PrabhuVijit, F3) -- same guard as tickets.ts's
    // identical check: orgId is optional on AuthContext, and without this
    // guard an absent orgId would silently treat every assignedTo as
    // unresolved rather than skipping resolution outright.
    if (!orgId) {
      logger.warn(
        { tenantId },
        "third-party sub-ticket create: assignedTo resolution skipped -- orgId absent from auth context",
      );
      if (isMachineActorId(input.assignedTo)) {
        assignedToUnresolved = true;
      } else {
        resolvedAssignedTo = input.assignedTo;
      }
    } else {
      const assignedToResolution = await resolveOrgMemberUserId(
        orgId,
        input.assignedTo,
      );
      if (assignedToResolution.ok) {
        resolvedAssignedTo = assignedToResolution.userId;
      } else {
        assignedToUnresolved = true;
      }
    }

    const response = await withIdempotency(
      {
        tenantId,
        applicationActorId,
        actingPersonId,
        idempotencyKey,
      },
      {
        parentId,
        entityTypeId: input.entityTypeId,
        fields: input.fields,
        assignedTo: resolvedAssignedTo ?? null,
        dueDate: input.dueDate,
        remark: input.remark,
      },
      async () => {
        try {
          // The create event names the same actor as the audit row below (#1473).
          const childActor = thirdPartyAuditActor(applicationActorId, {
            userId: actingPersonId,
            isService,
          });
          const result = await withTenantContext(tenantId, async (tx) => {
            const created = await createChildRelation(tx, tenantId, {
              parentId,
              entityTypeId: input.entityTypeId,
              childFields: input.fields,
              assignedTo: resolvedAssignedTo,
              dueDate: input.dueDate,
              remark: input.remark,
              createdBy: actingPersonId,
              actorType: childActor.actorType,
              actingPersonId: childActor.actingPersonId,
              auditMetadata: childActor.metadata,
              maxAncestorDepth: 1,
              originMechanism: "api",
              originOidcClientId: originOidcClientId ?? undefined,
              originPerformerUserId: actingPersonId,
            });
            await writeAuditEntry(tx, {
              tenantId,
              ...thirdPartyAuditActor(
                applicationActorId,
                { userId: actingPersonId, isService },
                { parentId },
              ),
              resourceType: "ticket",
              resourceId: created.instance.id,
              action: "child.created",
            });
            // ADR-012 Phase G, spec R7 -- same redact-then-strip pass the
            // GET routes apply, so a create response is never a second,
            // unfiltered path to the same ticket data (pii/financial values,
            // and the internal __accessUsers ACL object createChildRelation
            // always seeds from the parent's grants + assignee).
            const redactedFields = await redactEntityFieldsForThirdParty(
              tx,
              tenantId,
              created.instance.entityTypeId,
              created.instance.fields,
            );
            return {
              ...created,
              instance: {
                ...created.instance,
                fields: stripInternalFields(redactedFields),
              },
            };
          });

          // Best-effort, outside the create transaction (already committed
          // by this point) -- a failure here must never surface as a failed
          // sub-ticket creation. See post-remark-comment.ts.
          if (result.instance.workflowId) {
            try {
              await withTenantContext(tenantId, (tx) =>
                postRemarkComment(tx, {
                  tenantId,
                  instanceId: result.instance.id,
                  workflowId: result.instance.workflowId as string,
                  currentState: result.instance.currentState,
                  actorId: applicationActorId,
                  text: input.remark,
                }),
              );
            } catch (remarkErr) {
              logger.error(
                { remarkErr, tenantId, instanceId: result.instance.id },
                "third-party sub-ticket create: failed to post remark as first comment",
              );
            }
          } else {
            // PR #659 review (Vijit), G9: remark is mandatory in
            // CreateThirdPartyChildSchema, so a null workflowId here means
            // it's silently dropped with no trace -- log it rather than
            // return 201 with no signal anything was skipped.
            logger.warn(
              { tenantId, instanceId: result.instance.id },
              "third-party sub-ticket create: remark not posted -- no workflowId on newly created child",
            );
          }

          // PR #576 review (PrabhuVijit, F1) -- deliberately OUTSIDE the
          // transaction above, in its own withTenantContext call. See
          // tickets.ts's identical fix for the full rationale: running this
          // inside the main transaction meant any failure in
          // postSystemComment's inserts left Postgres in an aborted-
          // transaction state that the try/catch could not undo, so the
          // subsequent COMMIT would fail and roll back the sub-ticket
          // creation too. See resolveOrgMemberUserId call above and
          // post-system-comment.ts -- notify the creator that assignedTo
          // didn't resolve via a system comment, never via the API response
          // itself. Top-level (no replyTo) -- could reply to the remark
          // comment just posted above, but that coupling is deliberately
          // not made here.
          if (assignedToUnresolved && result.instance.workflowId) {
            try {
              await withTenantContext(tenantId, (tx) =>
                postSystemComment(tx, {
                  tenantId,
                  instanceId: result.instance.id,
                  // TS discards the outer `if` guard's narrowing of
                  // result.instance.workflowId once it's read inside this
                  // nested arrow function -- the guard above already
                  // ensures it's truthy here.
                  workflowId: result.instance.workflowId as string,
                  currentState: result.instance.currentState,
                  // PR #576 review (PrabhuVijit, F2) -- same rationale as
                  // tickets.ts's identical fix: never echo the caller-
                  // supplied assignedTo value into a System-attributed
                  // record.
                  text: "The assignedTo value you provided could not be resolved to an org member -- this sub-ticket was created unassigned.",
                  notifyUserId: actingPersonId,
                }),
              );
            } catch (systemCommentErr) {
              logger.error(
                {
                  systemCommentErr,
                  tenantId,
                  instanceId: result.instance.id,
                },
                "third-party sub-ticket create: failed to post assignedTo-unresolved system comment",
              );
            }
          }
          return { status: 201, body: { data: result.instance } };
        } catch (err) {
          if (
            err instanceof EntityError &&
            err.code === "CHILD_DEPTH_EXCEEDED" &&
            err.meta?.reason === "caller_max_ancestor_depth"
          ) {
            return {
              status: 400,
              body: {
                error: "SUBTICKET_NESTING_EXCEEDED",
                message:
                  "An API-created sub-ticket cannot itself have a sub-ticket created via this API",
              },
            };
          }
          const errResponse = handleEntityError(c, err);
          const status = isIdempotencyStatus(errResponse.status)
            ? errResponse.status
            : 500;
          return {
            status,
            body: (await errResponse.json()) as unknown,
            doNotCache: status >= 500,
          };
        }
      },
    );

    forwardResponseHeaders(c, response);

    return c.json(response.body as object, response.status);
  },
);
