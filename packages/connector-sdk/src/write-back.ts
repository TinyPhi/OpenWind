/**
 * write-back.ts
 *
 * Integration contract T19 (R4, D1, V1) and ADR-012 Amendment 2 Decision C8:
 * OpenWind writes back status and notes ONLY — never a domain field.
 *
 * Pure Zod schema and registration/delivery guards (no I/O, no DB, no BullMQ),
 * matching outbound-envelope.ts so both registerConnector() and
 * validateActionOutput() fail closed on any disallowed key.
 */

import { z } from "zod";
import type { ActionDefinition } from "./types.js";

export const WRITE_BACK_MAX_NOTE_LENGTH = 4000;
export const WRITE_BACK_MAX_STATE_LENGTH = 200;
export const WRITE_BACK_MAX_LINK_LENGTH = 2048;

export const WRITE_BACK_ALLOWED_FIELDS = [
  "state",
  "note",
  "link",
  "sequence",
] as const;

const WRITE_BACK_ALLOWED_FIELD_SET: ReadonlySet<string> = new Set(
  WRITE_BACK_ALLOWED_FIELDS,
);

function isHttpsUrlWithoutUserInfo(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

/**
 * The §I write-back payload contract (contractVersion 1).
 *
 * `.strict()` rejects every key outside { state, note, link, sequence } at
 * runtime so a domain field can never leave OpenWind through a write-back
 * connector action. `note` allows `null` so the outbound personal-data
 * register (T21 R1) can withhold free-text notes without breaking the schema.
 */
export const WriteBackPayloadSchema = z
  .object({
    state: z.string().min(1).max(WRITE_BACK_MAX_STATE_LENGTH),
    note: z.string().max(WRITE_BACK_MAX_NOTE_LENGTH).nullable().optional(),
    link: z
      .string()
      .min(1)
      .max(WRITE_BACK_MAX_LINK_LENGTH)
      .refine(
        isHttpsUrlWithoutUserInfo,
        "link must be an https URL without embedded credentials",
      ),
    sequence: z.number().int().min(1),
  })
  .strict();

export type WriteBackPayload = z.infer<typeof WriteBackPayloadSchema>;

/**
 * Ensures a resolved connector action is explicitly marked `kind: "write_back"`
 * before a write-back delivery proceeds (issue #1708, R4, ADR-012 Amendment 2 C8).
 *
 * Fails closed so an unmarked action cannot silently bypass
 * `WriteBackPayloadSchema` in `validateActionOutput()`.
 */
export function assertWriteBackAction(
  connectorId: string,
  action: Pick<ActionDefinition, "id" | "kind">,
): void {
  if (action.kind !== "write_back") {
    throw new Error(
      `Connector "${connectorId}" action "${action.id}" is not marked kind: "write_back" and cannot be used for write-back delivery`,
    );
  }
}

/**
 * Validates that a connector action's declared `output` schema allows only
 * the §I write-back keys (R4, ADR-012 Amendment 2 C8).
 *
 * Fails closed if the schema is not a `z.ZodObject`, if it allows unknown keys
 * via `.passthrough()` / `.catchall(...)`, or if any declared key falls
 * outside `WRITE_BACK_ALLOWED_FIELDS`.
 */
export function assertWriteBackOutputSchema(
  connectorId: string,
  action: Pick<ActionDefinition, "id" | "kind" | "output">,
): void {
  if (action.kind !== "write_back") return;

  if (!(action.output instanceof z.ZodObject)) {
    throw new Error(
      `Connector "${connectorId}" write-back action "${action.id}" must declare a z.object() output schema`,
    );
  }

  const catchall = action.output.def.catchall;
  if (catchall !== undefined && !(catchall instanceof z.ZodNever)) {
    throw new Error(
      `Connector "${connectorId}" write-back action "${action.id}" output schema must not allow unknown keys (remove passthrough/catchall)`,
    );
  }

  const disallowedKeys = Object.keys(action.output.shape).filter(
    (key) => !WRITE_BACK_ALLOWED_FIELD_SET.has(key),
  );
  if (disallowedKeys.length > 0) {
    throw new Error(
      `Connector "${connectorId}" write-back action "${action.id}" output schema declares disallowed field(s): ${disallowedKeys.sort().join(", ")}`,
    );
  }
}
