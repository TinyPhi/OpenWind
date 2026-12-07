/**
 * superset-selfcheck-probe.ts
 *
 * The questions the Superset self-check asks Superset (its status route, a no-op erase for a tenant
 * that cannot exist), kept apart from the self-check's BullMQ worker so the reconcile sweep can ask
 * them too without starting that worker (#1231). Nothing here reads or writes the stored result.
 */

import { z } from "zod";
import type { SupersetErasureMode } from "@platform/config";
import { logger } from "@platform/logger";
import {
  eraseOnce,
  openSession,
  supersetUrl,
  type SupersetSession,
} from "./superset-erasure.js";

const STATUS_TIMEOUT_MS = 15_000;

/** A v4-shaped uuid no tenant can have: the erase finds no role for it. */
export const SMOKE_TENANT_ID = "00000000-0000-4000-8000-00000000de1e";

const StatusSchema = z.object({
  stage2: z.boolean(),
  erasure: z.boolean(),
  owsubMarker: z.boolean(),
  version: z.string(),
});
export type SupersetStatus = z.infer<typeof StatusSchema>;

export interface EnablementComparison {
  mismatch: boolean;
  reason: string | null;
}

/**
 * Superset's report against this service's setting. Stage 2 on in Superset with a local mode other
 * than "full" is the dangerous direction (erasure would only flush the cache). The reverse is
 * harmless for erasure, since the job still runs, but it is drift that will bite on the next
 * change, so it is flagged too.
 */
export function compareEnablement(
  status: Pick<SupersetStatus, "stage2">,
  local: SupersetErasureMode,
): EnablementComparison {
  const localStage2 = local === "full";
  if (status.stage2 === localStage2) return { mismatch: false, reason: null };
  return {
    mismatch: true,
    reason: status.stage2
      ? `Superset has Stage 2 on but this service's mode is "${local}" (SUPERSET_DEPLOYMENT=on and SUPERSET_OAUTH_CLIENT_ID must both be set here)`
      : `this service has SUPERSET_DEPLOYMENT=on and SUPERSET_OAUTH_CLIENT_ID set but Superset has Stage 2 off`,
  };
}

export async function fetchStatus(
  session: SupersetSession,
): Promise<SupersetStatus> {
  const res = await fetch(supersetUrl("/openwind/erasure/status"), {
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      "X-CSRFToken": session.csrfToken,
      Cookie: session.cookie,
    },
    signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
  });
  if (!res.ok)
    throw new Error(`Superset status call failed with ${res.status}`);
  return StatusSchema.parse(await res.json());
}

/** The smoke erase must match nobody and delete nothing. Anything else is a failure. */
export async function smokeErase(session: SupersetSession): Promise<void> {
  const reply = await eraseOnce(session, {
    kind: "user",
    tenantId: SMOKE_TENANT_ID,
    subject: `smoke-${crypto.randomUUID()}`,
  });
  if (
    reply.matchedUsers !== 0 ||
    reply.heldUsers !== 0 ||
    reply.deletedRows !== 0 ||
    reply.more
  ) {
    throw new Error("smoke erase for the synthetic tenant was not a no-op");
  }
}

/**
 * Asks Superset now whether Stage 2 is off and its erasure route works, for the one action that must
 * not rest on the stored self-check: closing erasure requests as "not owed" (#1217, #1231). The
 * stored result sits in Redis, unsigned, so anyone who can write Redis could plant "Stage 2 off, ok"
 * there; this call goes to Superset itself and never reads or writes that key.
 *
 * Returns the time of the check when Superset answered that Stage 2 is off, has erasure available,
 * and the smoke erase was a no-op; null for anything else, including any failure to ask. Never
 * throws. It is the same bar as a stored result with outcome "ok" and `stage2: false` in mode
 * "cache-only", which is the only mode the close acts in.
 */
export async function confirmStage2Off(
  now: () => number = Date.now,
): Promise<number | null> {
  try {
    const session = await openSession();
    const status = await fetchStatus(session);
    if (status.stage2) return null;
    if (!status.erasure) return null;
    await smokeErase(session);
    return now();
  } catch (err) {
    logger.warn(
      { err: String(err) },
      "superset live check: Superset could not confirm that Stage 2 is off",
    );
    return null;
  }
}
