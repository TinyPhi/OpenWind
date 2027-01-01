import { z } from "zod";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { requireAuth, requireActingPerson } from "@platform/auth";
import {
  withTenantContext,
  db,
  entityInstances,
  registeredServices,
  unmatchedPeople,
  workflowEvents,
  workflows,
} from "@platform/db";
import { findActivePersonByVerifiedEmail } from "@platform/org-directory";
import { writeAuditEntry } from "@platform/audit";
import {
  getValidationSchema,
  transformZodErrors,
} from "@platform/entity-engine";
import { zValidator } from "../../lib/validator.js";
import { factory } from "./factory.js";
import { requireTicketScope } from "./require-ticket-scope.js";
import { forwardResponseHeaders } from "./utils.js";
import { notFound } from "./not-found.js";
import {
  matchesServiceOwner,
  isTransferredClosedItem,
} from "../../lib/entity-access.js";
import { withIdempotency, isIdempotencyStatus } from "../../lib/idempotency.js";
import { applicationActorIdFromUserId } from "../../lib/application-actor-id.js";
import { thirdPartyAuditActor } from "./audit-actor.js";
import {
  EXTERNAL_REF_MAX_LENGTH,
  SOURCE_VERSION_MAX_LENGTH,
  SUPPORTED_CONTRACT_VERSIONS,
  isSupportedContractVersion,
  validateSummaryPayload,
} from "./source-block.js";

// eslint-disable-next-line no-control-regex -- intentional: this IS the control-character check.
const FORBIDDEN_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

const SourceUpdateBodySchema = z.object({
  contractVersion: z.number().int(),
  sourceVersion: z
    .string()
    .min(1)
    .max(SOURCE_VERSION_MAX_LENGTH)
    .refine((v) => !FORBIDDEN_CHAR_PATTERN.test(v), {
      message: "sourceVersion contains a null byte or control character",
    }),
  sourceRevision: z.number().int().min(1),
  sourceUpdatedAt: z.string().datetime({ offset: true }).optional(),
  summary: z.record(z.string(), z.unknown()).default({}),
  performedBy: z
    .object({
      email: z.string().trim().email().max(320),
    })
    .optional(),
});

const SourceUpdateByKeyBodySchema = SourceUpdateBodySchema.extend({
  externalRef: z
    .string()
    .min(1)
    .max(EXTERNAL_REF_MAX_LENGTH)
    .refine((v) => !FORBIDDEN_CHAR_PATTERN.test(v), {
      message: "externalRef contains a null byte or control character",
    }),
});

type SourceUpdateOutcome =
  | { kind: "not_found" }
  | { kind: "transferred_read_only" }
  | { kind: "invalid_summary"; fields: Record<string, string> }
  | { kind: "ignored"; reason: "older_revision" | "same_revision" }
  | { kind: "conflict" }
  | { kind: "applied" };

async function applySourceUpdateInTx(
  tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  params: {
    tenantId: string;
    instanceId: string;
    serviceActorId: string;
    serviceId: string;
    serviceSourceSlug: string;
    serviceSlugTransferredAt: Date | null;
    applicationActorId: string;
    sourceVersion: string;
    sourceRevision: number;
    sourceUpdatedAt?: string | undefined;
    summary: Record<string, unknown>;
    performedBy?: { email: string } | undefined;
  },
): Promise<SourceUpdateOutcome> {
  const {
    tenantId,
    instanceId,
    serviceActorId,
    serviceId,
    serviceSourceSlug,
    serviceSlugTransferredAt,
    applicationActorId,
    sourceVersion,
    sourceRevision,
    sourceUpdatedAt,
    summary,
    performedBy,
  } = params;

  const [instance] = await tx
    .select()
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .for("update")
    .limit(1);

  if (!instance?.workflowId || !instance.sourceSystem) {
    return { kind: "not_found" };
  }

  const serviceAccess = {
    isService: true,
    serviceSourceSlug,
    serviceSlugTransferredAt,
  };
  if (!matchesServiceOwner(instance, serviceActorId, serviceAccess)) {
    return { kind: "not_found" };
  }

  if (isTransferredClosedItem(instance, serviceAccess)) {
    return { kind: "transferred_read_only" };
  }

  const storedRevision = instance.sourceRevision ?? 0;
  if (sourceRevision < storedRevision) {
    await tx
      .update(registeredServices)
      .set({
        ignoredSourceUpdatesCount: sql`${registeredServices.ignoredSourceUpdatesCount} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(registeredServices.id, serviceId),
          eq(registeredServices.tenantId, tenantId),
        ),
      );
    return { kind: "ignored", reason: "older_revision" };
  }

  if (sourceRevision === storedRevision) {
    if (sourceVersion === instance.sourceVersion) {
      await tx
        .update(registeredServices)
        .set({
          ignoredSourceUpdatesCount: sql`${registeredServices.ignoredSourceUpdatesCount} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(registeredServices.id, serviceId),
            eq(registeredServices.tenantId, tenantId),
          ),
        );
      return { kind: "ignored", reason: "same_revision" };
    }
    await tx
      .update(registeredServices)
      .set({
        revisionConflictCount: sql`${registeredServices.revisionConflictCount} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(registeredServices.id, serviceId),
          eq(registeredServices.tenantId, tenantId),
        ),
      );
    return { kind: "conflict" };
  }

  const [wf] = await tx
    .select({ copiedFields: workflows.copiedFields })
    .from(workflows)
    .where(
      and(
        eq(workflows.id, instance.workflowId),
        or(eq(workflows.tenantId, tenantId), isNull(workflows.tenantId)),
      ),
    )
    .limit(1);

  const summaryCheck = validateSummaryPayload(summary, wf?.copiedFields ?? []);
  if (!summaryCheck.ok) {
    return { kind: "invalid_summary", fields: summaryCheck.fields };
  }

  const summaryKeys = new Set(Object.keys(summaryCheck.sanitized));
  const nextFields = {
    ...(instance.fields as Record<string, unknown>),
    ...summaryCheck.sanitized,
  };

  // Validate updated summary values against the entity type's Zod schema
  // (type/format/enum checks on the partial payload, plus required-field checks
  // scoped to keys touched by this update so legacy records missing unrelated
  // fields are not blocked).
  if (summaryKeys.size > 0) {
    const partialSchema = await getValidationSchema(
      tx,
      instance.entityTypeId,
      tenantId,
      "update",
    );
    const partialResult = partialSchema.safeParse(summaryCheck.sanitized, {
      reportInput: true,
    });
    if (!partialResult.success) {
      const fields: Record<string, string> = {};
      for (const e of transformZodErrors(partialResult.error)) {
        fields[e.field] = e.message;
      }
      return { kind: "invalid_summary", fields };
    }

    const fullSchema = await getValidationSchema(
      tx,
      instance.entityTypeId,
      tenantId,
      "create",
    );
    const fullResult = fullSchema.safeParse(nextFields, {
      reportInput: true,
    });
    if (!fullResult.success) {
      const touchedErrors = transformZodErrors(fullResult.error).filter((e) =>
        summaryKeys.has(e.field),
      );
      if (touchedErrors.length > 0) {
        const fields: Record<string, string> = {};
        for (const e of touchedErrors) {
          fields[e.field] = e.message;
        }
        return { kind: "invalid_summary", fields };
      }
    }
  }

  const now = new Date();

  await tx
    .update(entityInstances)
    .set({
      sourceVersion,
      sourceRevision,
      sourceUpdatedAt: sourceUpdatedAt
        ? new Date(sourceUpdatedAt)
        : instance.sourceUpdatedAt,
      fields: nextFields,
      updatedAt: now,
    })
    .where(
      and(
        eq(entityInstances.id, instance.id),
        eq(entityInstances.tenantId, tenantId),
      ),
    );

  await tx
    .update(registeredServices)
    .set({ lastSourceUpdateAt: now, updatedAt: now })
    .where(
      and(
        eq(registeredServices.id, serviceId),
        eq(registeredServices.tenantId, tenantId),
      ),
    );

  let timelineComment = "Source record updated";
  let performedByMetadata: Record<string, unknown> = {};
  if (performedBy) {
    const [svc] = await tx
      .select({ name: registeredServices.name })
      .from(registeredServices)
      .where(
        and(
          eq(registeredServices.id, serviceId),
          eq(registeredServices.tenantId, tenantId),
        ),
      )
      .limit(1);
    const serviceName = svc?.name ?? serviceSourceSlug;
    const match = await findActivePersonByVerifiedEmail(
      tenantId,
      performedBy.email,
      tx,
    );
    if (match.matched) {
      timelineComment = `reported by ${serviceName}, performed by ${match.name}`;
      performedByMetadata = {
        performedByMatched: true,
        performedByUserId: match.userId,
        performedByName: match.name,
      };
    } else {
      timelineComment = `reported by ${serviceName}, performed by ${performedBy.email} (unmatched)`;
      performedByMetadata = {
        performedByMatched: false,
        performedByEmail: performedBy.email,
      };
      const normalizedUnmatchedEmail = performedBy.email.trim().toLowerCase();
      const [existingUnmatched] = await tx
        .select({ id: unmatchedPeople.id })
        .from(unmatchedPeople)
        .where(
          and(
            eq(unmatchedPeople.tenantId, tenantId),
            sql`lower(${unmatchedPeople.email}) = ${normalizedUnmatchedEmail}`,
            eq(unmatchedPeople.kind, "performed_by"),
            eq(unmatchedPeople.workItemId, instance.id),
            isNull(unmatchedPeople.resolvedAt),
          ),
        )
        .limit(1);
      if (!existingUnmatched) {
        await tx.insert(unmatchedPeople).values({
          tenantId,
          email: performedBy.email,
          kind: "performed_by",
          sourceServiceId: serviceId,
          workItemId: instance.id,
        });
      }
    }
  }

  await tx.insert(workflowEvents).values({
    tenantId,
    instanceId: instance.id,
    workflowId: instance.workflowId,
    fromState: instance.currentState,
    toState: instance.currentState,
    triggeredBy: "api",
    actorId: serviceActorId,
    comment: timelineComment,
    metadata: {
      type: "source_update",
      actorType: "service",
      apiKeyId: applicationActorId,
      previousSourceVersion: instance.sourceVersion,
      sourceVersion,
      previousSourceRevision: storedRevision,
      sourceRevision,
      updatedKeys: Object.keys(summaryCheck.sanitized),
      ...performedByMetadata,
    },
    originMechanism: "api",
    originOidcClientId: serviceActorId,
    originPerformerUserId: serviceActorId,
  });

  await writeAuditEntry(tx, {
    tenantId,
    ...thirdPartyAuditActor(
      applicationActorId,
      { userId: serviceActorId, isService: true },
      {
        previousSourceRevision: storedRevision,
        sourceRevision,
        updatedKeys: Object.keys(summaryCheck.sanitized),
      },
    ),
    resourceType: "ticket",
    resourceId: instance.id,
    action: "source.updated",
  });

  return { kind: "applied" };
}

function outcomeToResponse(outcome: SourceUpdateOutcome): {
  status: number;
  body: Record<string, unknown>;
} {
  switch (outcome.kind) {
    case "not_found":
      return {
        status: 404,
        body: { error: "NOT_FOUND", message: "Record not found" },
      };
    case "transferred_read_only":
      return {
        status: 403,
        body: {
          error: "SOURCE_TRANSFERRED_READ_ONLY",
          message:
            "This work item closed before the source slug transfer and is read-only to the successor service",
        },
      };
    case "invalid_summary":
      return {
        status: 422,
        body: {
          error: "VALIDATION_ERROR",
          message: "Validation failed",
          fields: outcome.fields,
        },
      };
    case "ignored":
      return {
        status: 200,
        body: { data: { applied: false, reason: outcome.reason } },
      };
    case "conflict":
      return {
        status: 409,
        body: {
          error: "SOURCE_REVISION_CONFLICT",
          message:
            "A different sourceVersion was already recorded at this sourceRevision; send a higher sourceRevision to recover",
        },
      };
    case "applied":
      return { status: 200, body: { data: { applied: true } } };
  }
}

/**
 * PUT /api/v1/tickets/:id/source — integration contract T5 (R5, V10).
 */
export const updateSourceByIdHandler = factory.createHandlers(
  requireAuth(db),
  requireActingPerson(),
  requireTicketScope("transition"),
  zValidator("json", SourceUpdateBodySchema),
  async (c) => {
    const instanceId = c.req.param("id") ?? "";
    const { tenantId, userId: authUserId } = c.get("auth");
    const {
      userId: actingPersonId,
      isService,
      serviceSourceSlug,
      serviceSlugTransferredAt,
    } = c.get("actingPerson");
    const input = c.req.valid("json");
    const applicationActorId = applicationActorIdFromUserId(authUserId);
    const idempotencyKey = c.req.header("Idempotency-Key");

    if (isService !== true || !serviceSourceSlug) {
      return c.json(
        {
          error: "SOURCE_NOT_REGISTERED",
          message:
            "Only a registered service with a source_slug may send source updates",
        },
        422,
      );
    }
    if (!isSupportedContractVersion(input.contractVersion)) {
      return c.json(
        {
          error: "CONTRACT_VERSION_UNSUPPORTED",
          message: `Unsupported contractVersion ${input.contractVersion}. Supported versions: ${SUPPORTED_CONTRACT_VERSIONS.join(", ")}`,
          supportedVersions: [...SUPPORTED_CONTRACT_VERSIONS],
        },
        422,
      );
    }

    const serviceId = actingPersonId.slice("service:".length);
    const response = await withIdempotency(
      { tenantId, applicationActorId, actingPersonId, idempotencyKey },
      { instanceId, ...input },
      async () => {
        const outcome = await withTenantContext(tenantId, (tx) =>
          applySourceUpdateInTx(tx, {
            tenantId,
            instanceId,
            serviceActorId: actingPersonId,
            serviceId,
            serviceSourceSlug,
            serviceSlugTransferredAt: serviceSlugTransferredAt ?? null,
            applicationActorId,
            sourceVersion: input.sourceVersion,
            sourceRevision: input.sourceRevision,
            sourceUpdatedAt: input.sourceUpdatedAt,
            summary: input.summary,
            performedBy: input.performedBy,
          }),
        );
        const mapped = outcomeToResponse(outcome);
        const status = isIdempotencyStatus(mapped.status) ? mapped.status : 500;
        return { status, body: mapped.body, doNotCache: status >= 500 };
      },
    );

    forwardResponseHeaders(c, response);
    return c.json(response.body as object, response.status);
  },
);

/**
 * POST /api/v1/workflows/:workflowId/source-updates — integration contract T5 (R5, V10).
 * Resolves by (workflowId, caller's source_slug, externalRef in body): open item first,
 * else most recently closed item (skipping items closed before a slug transfer), else 404.
 */
export const updateSourceByKeyHandler = factory.createHandlers(
  requireAuth(db),
  requireActingPerson(),
  requireTicketScope("transition"),
  zValidator("json", SourceUpdateByKeyBodySchema),
  async (c) => {
    const workflowId = c.req.param("workflowId") ?? "";
    const { tenantId, userId: authUserId } = c.get("auth");
    const {
      userId: actingPersonId,
      isService,
      serviceSourceSlug,
      serviceSlugTransferredAt,
    } = c.get("actingPerson");
    const input = c.req.valid("json");
    const applicationActorId = applicationActorIdFromUserId(authUserId);
    const idempotencyKey = c.req.header("Idempotency-Key");

    if (isService !== true || !serviceSourceSlug) {
      return c.json(
        {
          error: "SOURCE_NOT_REGISTERED",
          message:
            "Only a registered service with a source_slug may send source updates",
        },
        422,
      );
    }
    if (!isSupportedContractVersion(input.contractVersion)) {
      return c.json(
        {
          error: "CONTRACT_VERSION_UNSUPPORTED",
          message: `Unsupported contractVersion ${input.contractVersion}. Supported versions: ${SUPPORTED_CONTRACT_VERSIONS.join(", ")}`,
          supportedVersions: [...SUPPORTED_CONTRACT_VERSIONS],
        },
        422,
      );
    }

    const uuidCheck = z.guid().safeParse(workflowId);
    if (!uuidCheck.success) {
      return notFound(c);
    }

    const serviceId = actingPersonId.slice("service:".length);
    const response = await withIdempotency(
      { tenantId, applicationActorId, actingPersonId, idempotencyKey },
      { workflowId, ...input },
      async () => {
        const outcome = await withTenantContext(tenantId, async (tx) => {
          const baseFilters = and(
            eq(entityInstances.tenantId, tenantId),
            eq(entityInstances.workflowId, workflowId),
            eq(entityInstances.sourceSystem, serviceSourceSlug),
            eq(entityInstances.externalRef, input.externalRef),
            isNull(entityInstances.deletedAt),
          );
          const visibilityFilter = serviceSlugTransferredAt
            ? or(
                isNull(entityInstances.closedAt),
                gt(entityInstances.closedAt, serviceSlugTransferredAt),
              )
            : undefined;

          const [target] = await tx
            .select({ id: entityInstances.id })
            .from(entityInstances)
            .where(
              visibilityFilter
                ? and(baseFilters, visibilityFilter)
                : baseFilters,
            )
            .orderBy(
              sql`${entityInstances.closedAt} IS NOT NULL ASC`,
              desc(entityInstances.closedAt),
            )
            .limit(1);

          if (!target) return { kind: "not_found" as const };

          return applySourceUpdateInTx(tx, {
            tenantId,
            instanceId: target.id,
            serviceActorId: actingPersonId,
            serviceId,
            serviceSourceSlug,
            serviceSlugTransferredAt: serviceSlugTransferredAt ?? null,
            applicationActorId,
            sourceVersion: input.sourceVersion,
            sourceRevision: input.sourceRevision,
            sourceUpdatedAt: input.sourceUpdatedAt,
            summary: input.summary,
            performedBy: input.performedBy,
          });
        });

        const mapped = outcomeToResponse(outcome);
        const status = isIdempotencyStatus(mapped.status) ? mapped.status : 500;
        return { status, body: mapped.body, doNotCache: status >= 500 };
      },
    );

    forwardResponseHeaders(c, response);
    return c.json(response.body as object, response.status);
  },
);
