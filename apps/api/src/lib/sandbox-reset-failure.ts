/**
 * What a failed sandbox reset job tells the platform admin (#1261, review of #1384).
 *
 * The reset worker refuses a pack with a coded message it keeps free of filesystem paths and engine detail
 * (`SANDBOX_RESET_PACK_...: <reason>`), and the API used to answer every failure with one generic 500. A refusal the
 * admin can act on (the sandbox already has a pack, the pack is invalid, the standard modules are installed) now
 * reaches them with its own code and reason, and a real failure keeps its code too.
 */
export type ResetFailureStatus = 409 | 422 | 500;

export interface ResetFailure {
  status: ResetFailureStatus;
  error: string;
  message: string;
}

const KNOWN: Readonly<
  Record<
    string,
    { status: ResetFailureStatus; error: string; fallback: string }
  >
> = {
  SANDBOX_RESET_PACK_SWITCH_UNSUPPORTED: {
    status: 409,
    error: "PACK_SWITCH_UNSUPPORTED",
    fallback:
      "A reset keeps the sandbox's teams and settings, so it cannot be switched to another pack.",
  },
  SANDBOX_RESET_PACK_SANDBOX_NOT_EMPTY: {
    status: 409,
    error: "PACK_SANDBOX_NOT_EMPTY",
    fallback:
      "This sandbox already has teams, which a reset keeps, so a pack cannot be added to it.",
  },
  SANDBOX_RESET_PACK_MODULES_CONFLICT: {
    status: 409,
    error: "PACK_MODULES_CONFLICT",
    fallback:
      "This sandbox has the standard modules installed and the pack brings its own configuration.",
  },
  SANDBOX_RESET_PACK_INVALID: {
    status: 422,
    error: "PACK_INVALID",
    fallback: "The demo pack did not validate.",
  },
  SANDBOX_RESET_PACK_UNREADABLE: {
    status: 500,
    error: "PACK_UNREADABLE",
    fallback: "The demo pack could not be read on the server.",
  },
  SANDBOX_RESET_PACK_APPLY_FAILED: {
    status: 500,
    error: "PACK_APPLY_FAILED",
    fallback: "The demo pack did not apply; the reason is in the worker log.",
  },
  SANDBOX_RESET_PACK_ROLE_GRANT_FAILED: {
    status: 500,
    error: "PACK_ROLE_GRANT_FAILED",
    fallback: "Some of the pack's people could not be given their role.",
  },
};

const MAX_MESSAGE = 400;

/** The coded failure in a job's failure message, or null for anything else (which keeps the generic answer). */
export function describeResetFailure(
  failedReason: string,
): ResetFailure | null {
  const match = /^([A-Z][A-Z_]+)(?:: ([\s\S]*))?$/.exec(failedReason.trim());
  if (!match) return null;
  const known = KNOWN[match[1] ?? ""];
  if (!known) return null;
  const reason = (match[2] ?? "").trim();
  return {
    status: known.status,
    error: known.error,
    message: reason ? reason.slice(0, MAX_MESSAGE) : known.fallback,
  };
}
