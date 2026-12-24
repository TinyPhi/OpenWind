import { logger } from "@platform/logger";
import { listProjectRoles, readUserRoles } from "./zitadel-management.js";

/**
 * ADR-030 Decisions 3 and 4. A transition's `allowedRoles` names project roles, and the identity provider
 * owns them: OpenWind only checks that a name exists and counts who in one organisation holds it.
 */

export type RoleStatus =
  | "held"
  | "held_by_nobody"
  | "not_defined"
  | "unverified";

export interface RoleDirectory {
  /** The roles the project defines; null when they could not be read (no token, no project id, outage). */
  defined: ReadonlySet<string> | null;
  /** Holders per role in one organisation; null when that organisation's grants were not read in full. */
  holders: ReadonlyMap<string, number> | null;
}

export interface RoleWarning {
  code: "ROLE_HELD_BY_NOBODY";
  role: string;
}

export interface RoleCheckOutcome {
  verified: boolean;
  warnings: RoleWarning[];
}

export class UnknownProjectRoleError extends Error {
  constructor(readonly roles: string[]) {
    super(`Roles not defined in the project: ${roles.join(", ")}`);
    this.name = "UnknownProjectRoleError";
  }
}

export async function loadRoleDirectory(
  orgId: string | undefined,
): Promise<RoleDirectory> {
  let defined: ReadonlySet<string> | null = null;
  try {
    // `listProjectRoles` returns an empty list when it cannot read the project, so empty means unreadable.
    const roles = await listProjectRoles();
    if (roles.length > 0) defined = new Set(roles);
  } catch (err) {
    logger.warn({ err }, "Project roles could not be read");
  }
  if (defined === null || !orgId) return { defined, holders: null };

  try {
    const list = await readUserRoles(orgId);
    if (!list.complete) return { defined, holders: null };
    const holders = new Map<string, number>();
    for (const roles of list.rolesByUserId.values()) {
      for (const role of new Set(roles)) {
        holders.set(role, (holders.get(role) ?? 0) + 1);
      }
    }
    return { defined, holders };
  } catch (err) {
    logger.warn({ orgId, err }, "Role holders could not be read");
    return { defined, holders: null };
  }
}

export function roleStatus(name: string, dir: RoleDirectory): RoleStatus {
  if (dir.defined === null) return "unverified";
  if (!dir.defined.has(name)) return "not_defined";
  if (dir.holders === null) return "unverified";
  return (dir.holders.get(name) ?? 0) > 0 ? "held" : "held_by_nobody";
}

export function holderCount(name: string, dir: RoleDirectory): number | null {
  if (dir.defined === null || dir.holders === null) return null;
  return dir.holders.get(name) ?? 0;
}

/**
 * The role names a save introduces: every name on a new transition, and the names an existing transition
 * did not carry before. A name that was already there is not checked again, so a workflow that already
 * carries a role the project does not define can still be saved for an unrelated edit.
 */
export function rolesAddedBySave(
  incoming: readonly { id: string; allowedRoles: readonly string[] }[],
  prior: ReadonlyMap<string, { allowedRoles: readonly string[] }>,
): string[] {
  const added = new Set<string>();
  for (const t of incoming) {
    const before = new Set(prior.get(t.id)?.allowedRoles ?? []);
    for (const role of t.allowedRoles) {
      if (!before.has(role)) added.add(role);
    }
  }
  return [...added];
}

/**
 * Refuses a name the project does not define (throws `UnknownProjectRoleError`); accepts a defined role that
 * nobody in the organisation holds yet, with a warning. When the project's roles are unreadable it checks
 * nothing and says so, so an outage never blocks a save.
 */
export function checkAddedRoles(
  added: readonly string[],
  dir: RoleDirectory,
): RoleCheckOutcome {
  const names = [...new Set(added)];
  if (names.length === 0) return { verified: true, warnings: [] };
  const defined = dir.defined;
  if (defined === null) return { verified: false, warnings: [] };

  const unknown = names.filter((n) => !defined.has(n));
  if (unknown.length > 0) throw new UnknownProjectRoleError(unknown);

  const warnings: RoleWarning[] = names
    .filter((n) => roleStatus(n, dir) === "held_by_nobody")
    .map((role) => ({ code: "ROLE_HELD_BY_NOBODY", role }));
  return { verified: true, warnings };
}
