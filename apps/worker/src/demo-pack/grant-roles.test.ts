import { describe, expect, it, vi } from "vitest";
import { grantPersonaRoles, type GrantTarget } from "./grant-roles.js";

const people: GrantTarget[] = [
  { userId: "u-admin", role: "admin", email: "a@x.test" },
  { userId: "u-agent", role: "agent", email: "b@x.test" },
  { userId: "u-user", role: "user", email: "c@x.test" },
];

describe("grantPersonaRoles", () => {
  it("grants admin and agent, skips user, and reports no problem", async () => {
    const ensure = vi.fn().mockResolvedValue(true);
    const lines: string[] = [];

    const result = await grantPersonaRoles("org-1", people, ensure, (l) =>
      lines.push(l),
    );

    expect(ensure).toHaveBeenCalledTimes(2);
    expect(ensure).toHaveBeenCalledWith("u-admin", "org-1", ["admin"]);
    expect(ensure).toHaveBeenCalledWith("u-agent", "org-1", ["agent"]);
    expect(result).toEqual({ granted: 2, failed: 0, summary: null });
    expect(lines).toEqual([
      "  granted admin to a@x.test",
      "  granted agent to b@x.test",
    ]);
  });

  it("counts a refused grant as failed and names the likely cause and the way out", async () => {
    const ensure = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const lines: string[] = [];

    const result = await grantPersonaRoles("org-1", people, ensure, (l) =>
      lines.push(l),
    );

    expect(result.granted).toBe(1);
    expect(result.failed).toBe(1);
    expect(lines).toContain("  did NOT grant agent to b@x.test");
    expect(result.summary).toContain("1 of 2 role grants did not happen");
    expect(result.summary).toContain("pnpm demo:instance-standup");
    expect(result.summary).toContain("Zitadel console");
  });

  it("fails every grant it was asked for when the tenant has no Zitadel organisation, and calls nothing", async () => {
    const ensure = vi.fn();
    const lines: string[] = [];

    const result = await grantPersonaRoles(null, people, ensure, (l) =>
      lines.push(l),
    );

    expect(ensure).not.toHaveBeenCalled();
    expect(result.failed).toBe(2);
    expect(result.summary).toContain("2 of 2 role grants did not happen");
    expect(lines[0]).toContain("no Zitadel organisation");
  });

  it("has nothing to do, and nothing to complain about, when every persona is a plain user", async () => {
    const ensure = vi.fn();

    const result = await grantPersonaRoles(
      null,
      [{ userId: "u", role: "user" }],
      ensure,
      () => undefined,
    );

    expect(ensure).not.toHaveBeenCalled();
    expect(result).toEqual({ granted: 0, failed: 0, summary: null });
  });

  it("falls back to the user id when a persona has no e-mail", async () => {
    const lines: string[] = [];

    await grantPersonaRoles(
      "org-1",
      [{ userId: "u-9", role: "agent", email: null }],
      vi.fn().mockResolvedValue(true),
      (l) => lines.push(l),
    );

    expect(lines).toEqual(["  granted agent to u-9"]);
  });
});
