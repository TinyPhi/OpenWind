/**
 * `demo:apply --grant-roles`: give the agent and admin personas their role in Zitadel.
 *
 * A sandbox account holds `user`; a pack's workflows gate steps to `agent` and `admin`. A grant that does not happen
 * leaves a persona who can sign in and cannot do their part of the demo, so the command reports it and exits non-zero
 * instead of printing a line that is easy to read past.
 */

export interface GrantTarget {
  userId: string;
  role: "admin" | "agent" | "user";
  email?: string | null | undefined;
}

export type EnsureRoles = (
  userId: string,
  orgId: string,
  roles: ("admin" | "agent")[],
) => Promise<boolean>;

export interface GrantOutcome {
  granted: number;
  failed: number;
  /** What to print after the persona table when something failed, else null. */
  summary: string | null;
}

export async function grantPersonaRoles(
  orgId: string | null,
  personas: readonly GrantTarget[],
  ensure: EnsureRoles,
  out: (line: string) => void,
): Promise<GrantOutcome> {
  // A sandbox account already carries the user role.
  const targets = personas.filter(
    (p): p is GrantTarget & { role: "admin" | "agent" } => p.role !== "user",
  );
  let granted = 0;
  let failed = 0;
  if (targets.length > 0 && orgId === null) {
    failed = targets.length;
    out("  --grant-roles: the tenant has no Zitadel organisation");
  } else if (orgId !== null) {
    for (const p of targets) {
      const who = p.email ?? p.userId;
      if (await ensure(p.userId, orgId, [p.role])) {
        granted++;
        out(`  granted ${p.role} to ${who}`);
      } else {
        failed++;
        out(`  did NOT grant ${p.role} to ${who}`);
      }
    }
  }
  if (failed === 0) return { granted, failed, summary: null };
  return {
    granted,
    failed,
    summary: [
      "",
      `${failed} of ${targets.length} role grants did not happen. Those people can sign in but cannot do the agent or admin steps of the demo.`,
      "Most likely the provisioning key is missing: run `pnpm demo:instance-standup`, then `docker compose up -d --force-recreate ow-backend ow-worker`, then repeat this command.",
      "If the log says the tenant is not a sandbox or the user belongs to another organisation, do not grant the role by hand. Otherwise set it in the Zitadel console (Users, the person, Authorizations).",
    ].join("\n"),
  };
}
