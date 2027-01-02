import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { releaseProblems, type ReleaseState } from "./release.js";

const READY: ReleaseState = {
  version: "0.2.0",
  tags: ["v0.1.0", "v0.1.10", "v0.1.9"],
  dirty: false,
  head: "abc",
  main: "abc",
  ci: "success",
};

describe("releaseProblems", () => {
  it("allows a newer version from a clean, passing main", () => {
    assert.deepEqual(releaseProblems(READY), []);
    assert.deepEqual(releaseProblems({ ...READY, version: "0.1.11" }), []);
    assert.deepEqual(
      releaseProblems({ ...READY, tags: [], version: "0.1.0" }),
      [],
    );
  });

  for (const version of ["v0.2.0", "0.2", "0.02.0", "0.2.0-rc1", "next"]) {
    it(`refuses "${version}" as a version`, () => {
      assert.match(
        releaseProblems({ ...READY, version }).join(),
        /not a version/,
      );
    });
  }

  it("refuses a version that is released already or older, comparing numbers and not text", () => {
    for (const version of ["0.1.10", "0.1.9", "0.1.2"]) {
      assert.match(
        releaseProblems({ ...READY, version }).join(),
        /last release, 0\.1\.10/,
      );
    }
  });

  it("refuses uncommitted changes, another commit than main, and a main that has not passed CI", () => {
    assert.match(
      releaseProblems({ ...READY, dirty: true }).join(),
      /uncommitted/,
    );
    assert.match(
      releaseProblems({ ...READY, head: "old" }).join(),
      /latest origin\/main/,
    );
    for (const ci of ["failure", "in_progress", "no run found"]) {
      assert.match(releaseProblems({ ...READY, ci }).join(), new RegExp(ci));
    }
  });
});

describe("release-env.sh", () => {
  /** Runs `steps` in a throwaway repository with one commit and returns the version the script exports. */
  function version(steps: string): string {
    const commands = [
      "set -eu",
      'script="$PWD/release-env.sh"',
      "work=$(mktemp -d)",
      "trap 'rm -rf \"$work\"' EXIT",
      'cd "${work:?}"',
      "git init -q .",
      "git config user.email t@example.invalid",
      "git config user.name t",
      "git config commit.gpgsign false",
      "git config tag.gpgsign false",
      "echo a > file; echo A=1 > .env; mkdir sub",
      "git add . && git commit -qm one",
      steps,
      '. "$script" > /dev/null',
      '[ "$OPENWIND_COMMIT" = "$(git rev-parse HEAD)" ]',
      // A child process, so that this fails if the script sets the version without exporting it.
      `bash -c 'echo "$OPENWIND_VERSION"'`,
      "",
    ].join("\n");
    const run = spawnSync("bash", ["-s"], {
      cwd: resolve(import.meta.dirname, ".."),
      input: commands,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  }

  it("is the tag on a release, also when the server has its own .env", () => {
    assert.equal(version("git tag v0.1.0"), "v0.1.0");
    assert.equal(version("git tag v0.1.0; echo A=2 > .env"), "v0.1.0");
  });

  it("names the commit after a release or before the first one", () => {
    assert.match(
      version("git tag v0.1.0; echo b > file; git commit -qam two"),
      /^v0\.1\.0-1-g[0-9a-f]{7,}$/,
    );
    assert.match(version(":"), /^[0-9a-f]{7,}$/);
  });

  it("marks a checkout with local changes, from any directory in it", () => {
    assert.equal(version("git tag v0.1.0; echo b > file"), "v0.1.0-dirty");
    assert.equal(
      version("git tag v0.1.0; echo b > file; cd sub"),
      "v0.1.0-dirty",
    );
  });

  it("ignores tags that are not releases", () => {
    assert.equal(version("git tag v0.1.0; git tag -a demo -m demo"), "v0.1.0");
  });
});
