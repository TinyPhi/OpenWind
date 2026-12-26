import { z } from "zod";
import { requireAuth } from "@platform/auth";
import { env } from "@platform/config";
import { withTenantContext } from "@platform/db";
import { getEntity, EntityError } from "@platform/entity-engine";
import {
  getNextSteps,
  TRANSITION_REASON_CODES,
} from "@platform/workflow-engine";
import { factory } from "./factory.js";
import { handleEntityError } from "../../lib/handle-entity-error.js";
import { handleWorkflowError } from "../../lib/handle-workflow-error.js";
// The read gate the transitions list uses: a caller who cannot read the record gets the same 404 as
// for a record that does not exist (ADR-033 Decision 3).
import { hasEntityAccess } from "../../lib/entity-access.js";

/** The contract of GET /entities/:id/next-steps (ADR-033). Codes only, never sentences (ADR-024). */
export const NextStepsResponseSchema = z.object({
  state: z.object({
    name: z.string(),
    label: z.string(),
    isFinal: z.boolean(),
  }),
  steps: z.array(
    z.object({
      transitionId: z.string(),
      label: z.string().nullable(),
      toState: z.string(),
      status: z.enum(["ready", "needs_input", "blocked"]),
      requirements: z.array(
        z.object({
          kind: z.enum(["field", "comment"]),
          name: z.string().optional(),
          label: z.string().optional(),
          fieldType: z.string().optional(),
          satisfied: z.boolean(),
          waitingForScan: z.boolean().optional(),
        }),
      ),
      blockedBy: z.array(z.object({ code: z.enum(TRANSITION_REASON_CODES) })),
    }),
  ),
  waitingOn: z
    .object({
      roles: z.array(z.string()).nullable(),
      anyone: z.boolean(),
      assignee: z.object({ userId: z.string() }).nullable(),
      someoneElse: z.boolean(),
    })
    .nullable(),
});

export type NextStepsResponse = z.infer<typeof NextStepsResponseSchema>;

export const nextStepsHandler = factory.createHandlers(
  requireAuth(),
  async (c) => {
    const instanceId = c.req.param("id") ?? "";
    const { tenantId, userId, roles } = c.get("auth");
    const notFound = (): Response =>
      c.json({ error: "NOT_FOUND", message: "Record not found" }, 404);

    try {
      // One transaction for the access check and the answer, not three: one connection and one tenant
      // context. The statements still read committed data, so a transition that lands between them can
      // show the new state's steps; the next refresh, and executeTransition, decide on the current row.
      const answer = await withTenantContext(tenantId, async (tx) => {
        const instance = await getEntity(tx, tenantId, instanceId);
        if (!(await hasEntityAccess(tx, tenantId, instance, userId, roles))) {
          return null;
        }
        // The answer is always the caller's own: no parameter asks for another person (ADR-033 Decision 3).
        // Internal bookkeeping fields (`__…`) are never shown to a caller, so a condition on one gets the
        // fixed answer (V7).
        const unreadableFields = new Set(
          Object.keys(instance.fields).filter((k) => k.startsWith("__")),
        );
        // It reads the stored row, as executeTransition does, not getEntity's copy, which recomputes lookup
        // and formula fields: the answer and the engine must judge the same values (R6).
        return getNextSteps(tx, tenantId, instanceId, {
          actorId: userId,
          roles,
          unreadableFields,
          skipAvScan: env.SKIP_AV_SCAN,
        });
      });
      if (!answer) return notFound();

      const { waitingOn } = answer;
      const body: NextStepsResponse = {
        state: answer.state,
        steps: answer.steps,
        waitingOn:
          waitingOn === null
            ? null
            : {
                roles: waitingOn.roles,
                anyone: waitingOn.anyone,
                assignee:
                  waitingOn.assigneeUserId === null
                    ? null
                    : { userId: waitingOn.assigneeUserId },
                someoneElse: waitingOn.someoneElse,
              },
      };
      return c.json({ data: NextStepsResponseSchema.parse(body) });
    } catch (err) {
      if (err instanceof EntityError) {
        return handleEntityError(c, err);
      }
      return handleWorkflowError(c, err);
    }
  },
);
