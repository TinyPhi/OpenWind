/**
 * demo:apply --wipe is refused when the sandbox has the standard modules, and only then (#1547).
 * The CLI runs on import, so each case sets the arguments, imports it, and waits for its exit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const state = vi.hoisted(() => ({ installed: [] as unknown[] }));
const mockReset = vi.hoisted(() => vi.fn());

vi.mock("drizzle-orm", () => ({ eq: vi.fn() }));
vi.mock("@platform/auth", () => ({ ensureSandboxUserRoles: vi.fn() }));
vi.mock("@platform/config", () => ({ env: { DEMO_PACKS_DIR: "/packs" } }));
vi.mock("@platform/db", () => ({
  tenants: {},
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () =>
            Promise.resolve([
              { config: { installed_modules: state.installed } },
            ]),
        }),
      }),
    }),
  },
}));
vi.mock("./apply.js", () => ({
  assertApplicableTenant: vi.fn(),
  // Ends the run right after the wipe: what follows is not under test.
  applyPack: vi.fn().mockRejectedValue(new Error("stop after the wipe")),
}));
vi.mock("./verify.js", () => ({ verifyPack: vi.fn() }));
vi.mock("./grant-roles.js", () => ({ grantPersonaRoles: vi.fn() }));
vi.mock("./loader.js", () => ({
  PackLoadError: class extends Error {},
  formatIssues: vi.fn(),
  resolvePackDir: vi.fn(),
  loadPack: () =>
    Promise.resolve({ manifest: { mode: "demo", requiresModules: [] } }),
}));
vi.mock("../sandbox-reset-worker.js", () => ({
  processSandboxResetJob: mockReset,
  stopSandboxResetWorker: vi.fn(),
}));

const argv = process.argv;

/** Runs the CLI with --wipe and returns what it wrote to stderr. */
async function runWipe(installed: unknown[]): Promise<string> {
  state.installed = installed;
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as unknown as typeof process.exit);
  process.argv = ["node", "cli", "apply", "p", "--tenant", TENANT_ID, "--wipe"];
  await import("./cli.js");
  await vi.waitFor(() => {
    expect(exit).toHaveBeenCalled();
  });
  return errors.mock.calls.flat().map(String).join("\n");
}

beforeEach(() => {
  vi.resetModules();
  mockReset.mockReset();
});

afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
});

describe("demo:apply --wipe", () => {
  it("is refused for a sandbox with a standard module, naming it", async () => {
    expect(await runWipe(["crm", 5])).toContain(
      "this sandbox has core modules installed (crm)",
    );
    expect(mockReset).not.toHaveBeenCalled();
  });

  it("runs when the list holds only entries that are not module slugs", async () => {
    expect(await runWipe([5, null, "", ["crm"]])).toContain(
      "stop after the wipe",
    );
    expect(mockReset).toHaveBeenCalledOnce();
  });
});
