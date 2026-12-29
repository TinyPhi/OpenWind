import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

interface TurboTask {
  cache?: boolean;
  inputs?: string[];
}

const { tasks } = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "..", "..", "turbo.json"), "utf8"),
) as { tasks: Record<string, TurboTask> };

describe("turbo.json never replays a test result that a change could alter", () => {
  // They run against a real database, whose contents no file hash can describe.
  for (const task of ["test:isolation", "test:e2e"]) {
    it(`${task} always runs`, () => {
      assert.equal(tasks[task]?.cache, false);
    });
  }

  it("test counts the files outside a package that unit tests read", () => {
    for (const path of [
      "modules/*/seed/**", // apps/api, apps/worker
      "docker/observability/**", // packages/telemetry
      "docker-compose*.yml", // apps/worker, packages/openbao-deploy
      "Dockerfile.bootstrap", // packages/openbao-deploy
      "apps/admin-ui/src/lib/identity-claims.ts", // packages/auth
      "packages/auth/src/claims.ts", // apps/admin-ui
      "apps/worker/tests/isolation/fixtures/**", // apps/api
      "docs/runbooks/superset-erasure.md", // apps/worker
    ]) {
      assert.ok(tasks["test"]?.inputs?.includes(`$TURBO_ROOT$/${path}`), path);
    }
  });
});
