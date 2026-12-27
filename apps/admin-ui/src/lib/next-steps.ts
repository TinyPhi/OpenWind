import { API_URL, fetchWithAuth } from "./api.js";

/**
 * The answer of GET /entities/:id/next-steps (ADR-033, docs/specs/next-steps.md). The server sends
 * codes, never sentences, so every line a person reads comes from a translation key (ADR-024).
 */
export type NextStepStatus = "ready" | "needs_input" | "blocked";

export const REASON_CODES = [
  "ROLE_MISSING",
  "CREATOR_RULE",
  "ASSIGNEE_RULE",
  "PRIOR_ACTOR_RULE",
  "CONDITION_NOT_MET",
  "SERVICE_NOT_PERMITTED",
  "SERVICE_NOT_PERMITTED_TERMINAL",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export interface NextStepRequirement {
  kind: "field" | "comment";
  name?: string;
  label?: string;
  fieldType?: string;
  satisfied: boolean;
  waitingForScan?: boolean;
}

export interface NextStep {
  transitionId: string;
  label: string | null;
  toState: string;
  status: NextStepStatus;
  requirements: NextStepRequirement[];
  blockedBy: Array<{ code: string }>;
}

export interface NextStepsAnswer {
  state: { name: string; label: string; isFinal: boolean };
  steps: NextStep[];
  waitingOn: {
    roles: string[] | null;
    anyone: boolean;
    assignee: { userId: string } | null;
    someoneElse: boolean;
  } | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** A shape check at the trust boundary: a body that is not an answer is an error, not a blank page (R8). */
export function isNextStepsAnswer(v: unknown): v is NextStepsAnswer {
  if (!isRecord(v) || !isRecord(v["state"]) || !Array.isArray(v["steps"])) {
    return false;
  }
  return v["steps"].every(
    (s) =>
      isRecord(s) &&
      typeof s["transitionId"] === "string" &&
      typeof s["toState"] === "string" &&
      (s["status"] === "ready" ||
        s["status"] === "needs_input" ||
        s["status"] === "blocked") &&
      Array.isArray(s["requirements"]) &&
      Array.isArray(s["blockedBy"]),
  );
}

export async function fetchNextSteps(
  recordId: string,
): Promise<NextStepsAnswer> {
  const body = await fetchWithAuth(
    `${API_URL}/entities/${recordId}/next-steps`,
  );
  const data = isRecord(body) ? body["data"] : undefined;
  if (!isNextStepsAnswer(data)) {
    throw new Error("Unexpected next-steps response");
  }
  return data;
}

/** The translation key for a reason code; a code this client does not know yet reads as a generic block. */
export function reasonKey(code: string): string {
  return (REASON_CODES as readonly string[]).includes(code)
    ? `nextSteps.reason.${code}`
    : "nextSteps.reason.UNKNOWN";
}

/** The requirements of a step the person still has to supply. */
export function unsatisfied(step: NextStep): NextStepRequirement[] {
  return step.requirements.filter((r) => !r.satisfied);
}

const RECORD_PAGE_FIELD_TYPES: ReadonlySet<string> = new Set([
  "file",
  "files",
  "line_items",
]);

/**
 * True when a step needs a field the board's small move dialog cannot fill: a file (it needs the
 * upload picker, and only a file attached to the record counts) or a line-items table. The board
 * sends the person to the record, whose "What to do next" asks for these properly (ADR-033, spec R7).
 */
export function needsRecordPage(
  requiresFields: readonly string[],
  defs: ReadonlyArray<{ name: string; fieldType: string }>,
): boolean {
  return requiresFields.some((name) => {
    const def = defs.find((d) => d.name === name);
    return def !== undefined && RECORD_PAGE_FIELD_TYPES.has(def.fieldType);
  });
}
