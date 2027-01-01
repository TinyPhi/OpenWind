import { z } from "zod";
import { and, eq, isNull, sql } from "drizzle-orm";
import { requireAuth, requireActingPerson } from "@platform/auth";
import {
  withTenantContext,
  db,
  entityInstances,
  registeredServices,
  unmatchedPeople,
} from "@platform/db";
import { findActivePersonByVerifiedEmail } from "@platform/org-directory";
import {
  getEntity,
  createEntity,
  DEFAULT_TICKET_SEVERITY,
} from "@platform/entity-engine";
import { getWorkflow } from "@platform/workflow-engine";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";
import { requireTicketScope } from "./require-ticket-scope.js";
import { forwardResponseHeaders } from "./utils.js";
import { hasEntityAccess } from "../../lib/entity-access.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { validateFieldsPayload } from "./validate-fields-payload.js";
import {
  referenceAttachments,
  AttachmentReferenceError,
  MAX_ATTACHMENTS_PER_TICKET,
} from "./attachments-reference.js";
import { notFound } from "./not-found.js";
import { redactEntityFieldsForThirdParty } from "../../lib/redact-entity-fields.js";
import { stripInternalFields } from "../../lib/strip-internal-fields.js";
import { withIdempotency, isIdempotencyStatus } from "../../lib/idempotency.js";
import { applicationActorIdFromUserId } from "../../lib/application-actor-id.js";
import { resolveOriginOidcClientId } from "../../lib/resolve-origin-oidc-client-id.js";
import {
  isMachineActorId,
  resolveOrgMemberUserId,
} from "../../lib/resolve-org-member.js";
import { postSystemComment } from "../../lib/post-system-comment.js";
import { postRemarkComment } from "../../lib/post-remark-comment.js";
import { writeAuditEntry } from "@platform/audit";
import { thirdPartyAuditActor } from "./audit-actor.js";
import { logger } from "@platform/logger";
import { isOpenSourceRefViolation } from "../../lib/source-ref-violation.js";
import {
  SourceBlockCreateSchema,
  SUPPORTED_CONTRACT_VERSIONS,
  isSupportedContractVersion,
  formatSourceBlock,
  validateSummaryPayload,
} from "./source-block.js";

function isEntityNotFound(err: unknown): boolean {
  return (
    err instanceof Error &&
    err.name === "EntityError" &&
    (err as Error & { code?: string }).code === "ENTITY_NOT_FOUND"
  );
}

class SummaryValidationError extends Error {
  readonly fields: Record<string, string>;
  constructor(fields: Record<string, string>) {
    super("Summary validation failed");
    this.name = "SummaryValidationError";
    this.fields = fields;
  }
}

/**
 * GET /api/v1/tickets/:id — ADR-012 Phase B, spec R7.
 *
 * Access-list gated via the same shared hasEntityAccess helper the UI's own
 * entity-detail route (entities/get.ts) uses — not a re-implemented inline
 * check. Always 404 on denial, INCLUDING a cross-tenant ticket ID: getEntity
 * already applies an explicit `tenant_id = ?` filter (defense-in-depth
 * alongside entity_instances' own RLS), so a cross-tenant row throws the
 * exact same ENTITY_NOT_FOUND a genuinely nonexistent ID would — no separate
 * cross-tenant branch exists to add here, matching the platform's standard
 * 404-not-403 convention (security.md).
 *
 * The acting person has no internal RBAC role in this system (they never log
 * into OpenWind — that's the whole point of the third-party API) — passing
 * an empty roles array means hasEntityAccess's admin/agent bypass never
 * fires, and access reduces purely to the ACL fields (creator/assignee/
 * __accessUsers) or workflow-admin status, exactly the access-list model
 * the design doc's interview section specifies for this identity.
 */
export const getThirdPartyTicketHandler = factory.createHandlers(
  requireAuth(db),
  requireActingPerson(),
  requireTicketScope("read"),
  async (c) => {
    const id = c.req.param("id") ?? "";
    const { tenantId, userId: authUserId } = c.get("auth");
    const actingPerson = c.get("actingPerson");
    const { userId } = actingPerson;
    const applicationActorId = applicationActorIdFromUserId(authUserId);

    try {
      const instance = await withTenantContext(tenantId, (tx) =>
        getEntity(tx, tenantId, id),
      );

      const allowed = await withTenantContext(tenantId, (tx) =>
        hasEntityAccess(tx, tenantId, instance, userId, [], {
          isService: actingPerson.isService,
          serviceSourceSlug: actingPerson.serviceSourceSlug,
          serviceSlugTransferredAt: actingPerson.serviceSlugTransferredAt,
        }),
      );
      if (!allowed) {
        // Best-effort: an audit-write failure must never turn a correct 404
        // denial into a 500 -- same pattern as transitions.ts's denied
        // branch.
        try {
          await withTenantContext(tenantId, (tx) =>
            writeAuditEntry(tx, {
              tenantId,
              ...thirdPartyAuditActor(applicationActorId, actingPerson),
              resourceType: "ticket",
              resourceId: id,
              action: "ticket.view_denied",
            }),
          );
        } catch (auditErr) {
          logger.warn(
            { auditErr, tenantId, instanceId: id },
            "third-party ticket view: denied-attempt audit write failed",
          );
        }
        return notFound(c);
      }

      // ADR-012 Phase G, spec R7 — redact pii/financial field values before
      // this ever leaves the process; a third party never sees a raw,
      // unredacted dump of ticket fields.
      const redactedFields = await withTenantContext(tenantId, (tx) =>
        redactEntityFieldsForThirdParty(
          tx,
          tenantId,
          instance.entityTypeId,
          instance.fields,
        ),
      );

      // Best-effort, same rationale as the denied branch above -- a logging
      // hiccup must never turn a successful read into a 500.
      try {
        await withTenantContext(tenantId, (tx) =>
          writeAuditEntry(tx, {
            tenantId,
            ...thirdPartyAuditActor(applicationActorId, actingPerson),
            resourceType: "ticket",
            resourceId: id,
            action: "ticket.viewed",
          }),
        );
      } catch (auditErr) {
        logger.warn(
          { auditErr, tenantId, instanceId: id },
          "third-party ticket view: allowed-attempt audit write failed",
        );
      }

      const includeExternalRefAndUrl =
        actingPerson.isService === true &&
        Boolean(actingPerson.serviceSourceSlug) &&
        instance.sourceSystem === actingPerson.serviceSourceSlug;
      const source = formatSourceBlock(instance, { includeExternalRefAndUrl });
      const {
        externalRef: _externalRef,
        sourceUrl: _sourceUrl,
        ...publicInstance
      } = instance;

      return c.json({
        data: {
          ...publicInstance,
          ...(includeExternalRefAndUrl && instance.sourceSystem
            ? {
                externalRef: instance.externalRef ?? null,
                sourceUrl: instance.sourceUrl ?? null,
              }
            : {}),
          ...(source ? { source } : {}),
          fields: stripInternalFields(redactedFields),
        },
      });
    } catch (err) {
      if (isEntityNotFound(err)) {
        return notFound(c);
      }
      throw err;
    }
  },
);

const CreateThirdPartyTicketSchema = z.object({
  workflowId: z.guid(),
  fields: z.record(z.string(), z.unknown()).default({}),
  // Mandatory platform-wide invariant on every creation path (this route,
  // entities/create.ts, third-party/children.ts) -- title, assignedTo, and
  // dueDate are required on every ticket, on every workflow, no exceptions.
  // Previously optional here even though the admin-ui form already blocked
  // submission without them client-side -- trivially bypassed by any direct
  // API call, including this one. Not a per-workflow toggle like a
  // workflow's own custom entity_fields.
  //
  // PR #576 review (PrabhuVijit, F2/M4) -- bounded + trimmed so an
  // unbounded-length or whitespace-padded value never reaches
  // resolveOrgMemberUserId or (on the unresolved path) the log line.
  assignedTo: z.string().trim().min(1).max(256).optional(),
  team: z.string().trim().min(1).max(256).optional(),
  dueDate: z.string().datetime(),
  remark: z.string().trim().min(1).max(4000),
  // Any `state`/`currentState` field the caller sends is intentionally NOT
  // part of this schema — Zod's default "strip unknown keys" behavior drops
  // it silently, with no rejection (spec R6: force-to-initial-state
  // unconditionally, confirmed decision, no error path for this case).
  // ADR-012 Phase D, spec R3 -- references completed attachment uploads
  // presigned without a ticketId (the create-time-attach case).
  attachmentIds: z.array(z.guid()).max(MAX_ATTACHMENTS_PER_TICKET).default([]),
  // Integration contract source block (docs/specs/integration-contract.md §I, R1).
  source: SourceBlockCreateSchema.optional(),
});

/**
 * POST /api/v1/tickets — ADR-012 Phase B, spec R6/R8/R9/R11/R13/R14.
 *
 * Always creates into the workflow's initial state: createEntity is never
 * given a `currentState`, so it falls into entity-engine's own
 * resolve-initial-state branch (packages/entity-engine/src/engine.ts) —
 * there is no separate "force to initial" flag to maintain, and no way for
 * a caller-supplied state to reach the engine at all.
 *
 * Creator identity: actorType is explicitly "api_key" (not inferred as
 * "user" the way the human-UI route's createdBy-based heuristic would),
 * and actingPersonId carries the real person distinctly — resolves the
 * ambiguity flagged since the very first gap analysis (#3) and Round 7's
 * GAP-05. createdBy itself is also stamped with the acting person's id, so
 * the created record's own creator field shows the real person, not the
 * key.
 */
export const createThirdPartyTicketHandler = factory.createHandlers(
  requireAuth(db),
  requireActingPerson(),
  requireTicketScope("create"),
  zValidator("json", CreateThirdPartyTicketSchema),
  async (c) => {
    const { tenantId, orgId, userId: authUserId } = c.get("auth");
    const {
      userId: actingPersonId,
      isService,
      serviceSourceSlug,
    } = c.get("actingPerson");
    const input = c.req.valid("json");
    const applicationActorId = applicationActorIdFromUserId(authUserId);
    const createAuditActor = thirdPartyAuditActor(applicationActorId, {
      userId: actingPersonId,
      isService,
    });
    const idempotencyKey = c.req.header("Idempotency-Key");

    // ADR-012 Amendment 1 S8: Idempotency-Key is mandatory on service create.
    if (isService === true && !idempotencyKey?.trim()) {
      return c.json(
        {
          error: "IDEMPOTENCY_KEY_REQUIRED",
          message: "Idempotency-Key header is required for service keys",
        },
        400,
      );
    }

    // Integration contract R1 / R11 / D3: validate source block ownership and version.
    let resolvedSourceSystem: string | undefined;
    if (isService === true) {
      if (!serviceSourceSlug) {
        return c.json(
          {
            error: "SOURCE_NOT_REGISTERED",
            message:
              "Service has no registered source_slug and cannot create through the contract",
          },
          422,
        );
      }
      if (!input.source) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: {
              source: "source block is required for service-key create",
            },
          },
          422,
        );
      }
      if (!isSupportedContractVersion(input.source.contractVersion)) {
        return c.json(
          {
            error: "CONTRACT_VERSION_UNSUPPORTED",
            message: `Unsupported contractVersion ${input.source.contractVersion}. Supported versions: ${SUPPORTED_CONTRACT_VERSIONS.join(", ")}`,
            supportedVersions: [...SUPPORTED_CONTRACT_VERSIONS],
          },
          422,
        );
      }
      if (
        input.source.sourceSystem !== undefined &&
        input.source.sourceSystem !== serviceSourceSlug
      ) {
        return c.json(
          {
            error: "VALIDATION_ERROR",
            message: "Validation failed",
            fields: {
              sourceSystem:
                "sourceSystem must match the calling service's registered source_slug",
            },
          },
          422,
        );
      }
      resolvedSourceSystem = serviceSourceSlug;
    } else if (input.source !== undefined) {
      return c.json(
        {
          error: "SOURCE_NOT_REGISTERED",
          message:
            "Partner keys acting with a person cannot send a source block",
        },
        422,
      );
    }

    if (!input.source && !input.assignedTo) {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: "Validation failed",
          fields: { assignedTo: "assignedTo is required" },
        },
        422,
      );
    }
    if (input.source && !input.assignedTo && !input.team) {
      return c.json(
        {
          error: "VALIDATION_ERROR",
          message: "Validation failed",
          fields: { assignedTo: "assignedTo or team is required" },
        },
        422,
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

    // docs/specs/third-party-api-origin-tagging.md §V -- every API-originated
    // ticket ALWAYS has a resolvable app+performer identity, never created
    // untagged. The key just authenticated this request (requireAuth already
    // ran), so a null here means it was revoked/deleted in the moment
    // between auth and this line -- treat as unauthorized, not a 500, since
    // the caller's credential is what actually became invalid.
    // A service key has no OIDC client, so its `service:<id>` identity stands
    // in: migration 0091's CHECK needs all three origin columns or none (#1558).
    const originOidcClientId =
      isService === true
        ? actingPersonId
        : await resolveOriginOidcClientId(tenantId, applicationActorId);
    if (isService !== true && !originOidcClientId) {
      return c.json({ error: "UNAUTHORIZED", message: "Invalid API key" }, 401);
    }

    // assignedTo is mandatory (CreateThirdPartyTicketSchema) but the
    // *resolution* of that value can still fail -- it must resolve to a real
    // org member, accepting either their raw Zitadel user id or their
    // username (loginName). Previously an assignedTo value was stored
    // verbatim with zero validation -- a caller-supplied username silently
    // landed in assigned_to and never matched any real user in admin-ui's
    // own lookup (which keys strictly on userId), so the ticket just looked
    // unassigned with no error anywhere.
    //
    // Policy (ported from the sibling AuthNexus fork, revised from an
    // earlier 422-on-failure design tried the same day): an unresolvable
    // assignedTo no longer blocks ticket creation. The ticket is always
    // created (unassigned if resolution failed), and the caller learns
    // about the failure only via a system-generated comment notification
    // (posted below), never via a synchronous 422 -- see
    // post-system-comment.ts for the full rationale (a 422 here is a fast,
    // scriptable "does this identifier exist" oracle). This degrade-
    // gracefully-on-resolution-failure policy is orthogonal to the field
    // being mandatory -- mandatory only means the caller must send
    // something, not that whatever they send is guaranteed to resolve.
    let resolvedAssignedTo: string | undefined;
    let assignedToUnresolved = false;
    let unmatchedAssigneeEmail: string | undefined;
    if (!input.assignedTo) {
      // Contract create with `team` only (Decision C3 / Q-3): unassigned to a person.
      resolvedAssignedTo = undefined;
    } else if (input.source) {
      // Integration contract R12 / D7 / T10: match strictly on verified email in org directory.
      // Never match on an unverified address; never emit a synchronous error on a miss.
      const verifiedMatch = await findActivePersonByVerifiedEmail(
        tenantId,
        input.assignedTo,
      );
      if (verifiedMatch.matched) {
        resolvedAssignedTo = verifiedMatch.userId;
      } else {
        assignedToUnresolved = true;
        unmatchedAssigneeEmail = input.assignedTo;
      }
    } else if (!orgId) {
      logger.warn(
        { tenantId },
        "third-party ticket create: assignedTo resolution skipped -- orgId absent from auth context",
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

    // ADR-012 Phase G, spec R3/R4/R5 -- idempotency wraps only the actual
    // mutating operation, not upstream validation, so a caller retrying a
    // request that already 422'd above re-validates fresh rather than
    // replaying a cached failure forever under the same key.
    const response = await withIdempotency(
      {
        tenantId,
        applicationActorId,
        actingPersonId,
        idempotencyKey,
      },
      {
        workflowId: input.workflowId,
        fields: input.fields,
        assignedTo: resolvedAssignedTo ?? null,
        team: input.team ?? null,
        dueDate: input.dueDate,
        remark: input.remark,
        attachmentIds: input.attachmentIds,
        ...(input.source
          ? {
              source: {
                contractVersion: input.source.contractVersion,
                sourceSystem: resolvedSourceSystem ?? null,
                externalRef: input.source.externalRef,
                sourceUrl: input.source.sourceUrl ?? null,
                sourceVersion: input.source.sourceVersion,
                sourceRevision: input.source.sourceRevision,
                sourceUpdatedAt: input.source.sourceUpdatedAt ?? null,
                summary: input.source.summary ?? null,
              },
            }
          : {}),
      },
      async () => {
        try {
          const instance = await withTenantContext(tenantId, async (tx) => {
            const workflow = await getWorkflow(tx, tenantId, input.workflowId, {
              userId: actingPersonId,
              isGlobalAdmin: false,
            });
            let mergedFields = input.fields;
            if (input.source?.summary !== undefined) {
              const summaryCheck = validateSummaryPayload(
                input.source.summary,
                workflow.copiedFields,
              );
              if (!summaryCheck.ok) {
                throw new SummaryValidationError(summaryCheck.fields);
              }
              mergedFields = { ...input.fields, ...summaryCheck.sanitized };
            }
            const created = await createEntity(tx, tenantId, {
              entityTypeId: workflow.entityTypeId,
              workflowId: workflow.id,
              fields: mergedFields,
              assignedTo: resolvedAssignedTo,
              dueDate: input.dueDate,
              remark: input.remark,
              createdBy: actingPersonId,
              // The engine's own "created" audit row: the service for a
              // service key (#1473), the key and its person otherwise.
              actorId: createAuditActor.actorId,
              actorType: createAuditActor.actorType,
              actingPersonId: createAuditActor.actingPersonId,
              auditMetadata: createAuditActor.metadata,
              originMechanism: "api",
              originOidcClientId: originOidcClientId ?? undefined,
              originPerformerUserId: actingPersonId,
              // docs/specs/ticket-severity-and-tags.md R1 — the third-party
              // API always creates at Medium, unconditionally; no request
              // param can set this (out of scope for this feature's v1).
              severity: DEFAULT_TICKET_SEVERITY,
              ...(input.source && resolvedSourceSystem
                ? {
                    sourceSystem: resolvedSourceSystem,
                    externalRef: input.source.externalRef,
                    sourceUrl: input.source.sourceUrl,
                    sourceVersion: input.source.sourceVersion,
                    sourceRevision: input.source.sourceRevision,
                    sourceUpdatedAt: input.source.sourceUpdatedAt,
                  }
                : {}),
            });
            if (unmatchedAssigneeEmail) {
              let sourceServiceId: string | null = null;
              if (isService === true && actingPersonId.startsWith("service:")) {
                const candidateId = actingPersonId.slice("service:".length);
                const [svc] = await tx
                  .select({ id: registeredServices.id })
                  .from(registeredServices)
                  .where(
                    and(
                      eq(registeredServices.tenantId, tenantId),
                      eq(registeredServices.id, candidateId),
                    ),
                  )
                  .limit(1);
                sourceServiceId = svc?.id ?? null;
              }
              const normalizedUnmatchedEmail = unmatchedAssigneeEmail
                .trim()
                .toLowerCase();
              const [existingUnmatched] = await tx
                .select({ id: unmatchedPeople.id })
                .from(unmatchedPeople)
                .where(
                  and(
                    eq(unmatchedPeople.tenantId, tenantId),
                    sql`lower(${unmatchedPeople.email}) = ${normalizedUnmatchedEmail}`,
                    eq(unmatchedPeople.kind, "assignee"),
                    eq(unmatchedPeople.workItemId, created.id),
                    isNull(unmatchedPeople.resolvedAt),
                  ),
                )
                .limit(1);
              if (!existingUnmatched) {
                await tx.insert(unmatchedPeople).values({
                  tenantId,
                  email: unmatchedAssigneeEmail,
                  kind: "assignee",
                  sourceServiceId,
                  workItemId: created.id,
                });
              }
            }
            // Same transaction as the create above -- a rejected attachment
            // reference rolls back the whole ticket creation, never leaving a
            // ticket with a dangling bad attachmentId (spec R3).
            await referenceAttachments(
              tx,
              tenantId,
              created.id,
              input.attachmentIds,
              actingPersonId,
              applicationActorId,
              isService,
            );
            // ADR-012 Phase G, spec R7 -- same redact-then-strip pass every
            // read endpoint applies, so a create response (which echoes the
            // stored entity straight back) is never a second, unfiltered
            // path to pii/financial values or the internal __accessUsers
            // ACL object.
            const redactedFields = await redactEntityFieldsForThirdParty(
              tx,
              tenantId,
              created.entityTypeId,
              created.fields,
            );
            const source = formatSourceBlock(created, {
              includeExternalRefAndUrl: Boolean(resolvedSourceSystem),
            });
            return {
              created: {
                ...created,
                ...(source ? { source } : {}),
                fields: stripInternalFields(redactedFields),
              },
              workflowId: workflow.id,
            };
          });

          // Best-effort, outside the create transaction (already committed
          // by this point) -- a failure here must never surface as a failed
          // ticket creation. See post-remark-comment.ts. Posted before the
          // assignedTo-unresolved system notice below so the remark is the
          // ticket's genuine first comment.
          try {
            await withTenantContext(tenantId, (tx) =>
              postRemarkComment(tx, {
                tenantId,
                instanceId: instance.created.id,
                workflowId: instance.workflowId,
                currentState: instance.created.currentState,
                actorId: applicationActorId,
                text: input.remark,
              }),
            );
          } catch (remarkErr) {
            logger.error(
              { remarkErr, tenantId, instanceId: instance.created.id },
              "third-party ticket create: failed to post remark as first comment",
            );
          }

          // PR #576 review (PrabhuVijit, F1) -- deliberately OUTSIDE the
          // transaction above, in its own withTenantContext call. Running
          // this inside the main transaction meant any failure in
          // postSystemComment's inserts left Postgres itself in an aborted-
          // transaction state; the try/catch only swallowed the JS error,
          // it could not un-abort Postgres, so the subsequent COMMIT would
          // have failed and rolled back the ticket creation too -- making
          // the "best-effort, must never fail ticket creation" comment
          // factually wrong (nothing had committed yet at that point). Now
          // the ticket is genuinely committed first, so this really is
          // best-effort. See resolveOrgMemberUserId call above and
          // post-system-comment.ts -- notify the creator that assignedTo
          // didn't resolve via a system comment, never via the API response
          // itself. Top-level (no replyTo) -- could reply to the remark
          // comment just posted above, but that coupling is deliberately
          // not made here; keeping the two best-effort writes independent.
          if (assignedToUnresolved) {
            try {
              await withTenantContext(tenantId, (tx) =>
                postSystemComment(tx, {
                  tenantId,
                  instanceId: instance.created.id,
                  workflowId: instance.workflowId,
                  currentState: instance.created.currentState,
                  // PR #576 review (PrabhuVijit, F2) -- deliberately does NOT
                  // echo the caller-supplied assignedTo value back into a
                  // System-attributed record. That value is unvalidated,
                  // unbounded-length, third-party-controlled input; embedding
                  // it verbatim would let a caller plant arbitrary (and
                  // possibly misleading or PII-bearing) content inside a
                  // comment that renders as if the platform itself wrote it.
                  // The recipient already knows which ticket they created and
                  // what value they supplied.
                  text: "The assignedTo value you provided could not be resolved to an org member -- this ticket was created unassigned.",
                  notifyUserId: actingPersonId,
                }),
              );
            } catch (systemCommentErr) {
              logger.error(
                { systemCommentErr, tenantId, instanceId: instance.created.id },
                "third-party ticket create: failed to post assignedTo-unresolved system comment",
              );
            }
          }

          return { status: 201, body: { data: instance.created } };
        } catch (err) {
          if (err instanceof SummaryValidationError) {
            return {
              status: 422,
              body: {
                error: "VALIDATION_ERROR",
                message: "Validation failed",
                fields: err.fields,
              },
            };
          }
          if (err instanceof AttachmentReferenceError) {
            const status = isIdempotencyStatus(err.status) ? err.status : 500;
            return {
              status,
              body: err.body,
              doNotCache: status >= 500,
            };
          }
          const sourceInput = input.source;
          if (
            isOpenSourceRefViolation(err) &&
            resolvedSourceSystem &&
            sourceInput
          ) {
            // Lookup is strictly scoped to the caller's own (tenant, workflow, source_system,
            // external_ref) so 409 SOURCE_REF_OPEN never leaks another caller's or tenant's id.
            const [existing] = await withTenantContext(tenantId, (tx) =>
              tx
                .select({ id: entityInstances.id })
                .from(entityInstances)
                .where(
                  and(
                    eq(entityInstances.tenantId, tenantId),
                    eq(entityInstances.workflowId, input.workflowId),
                    eq(entityInstances.sourceSystem, resolvedSourceSystem),
                    eq(entityInstances.externalRef, sourceInput.externalRef),
                    isNull(entityInstances.closedAt),
                    isNull(entityInstances.deletedAt),
                  ),
                )
                .limit(1),
            );
            return {
              status: 409,
              body: {
                error: "SOURCE_REF_OPEN",
                message:
                  "An open work item already exists for this source reference in this workflow",
                ...(existing ? { existingId: existing.id } : {}),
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
