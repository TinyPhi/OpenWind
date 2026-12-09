import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  checkAdrReferences,
  extractReferences,
  isFailure,
  migrationExists,
  normalizePath,
  pathExists,
} from "./adr-references.js";

let root: string;

function touch(rel: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, "");
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "adr-refs-"));
  touch("packages/db/src/schema/platform.ts");
  touch("packages/db/migrations/0001_rls_and_tenancy.sql");
  touch("docs/specs/real.md");
  touch("packages/audit/src/index.ts");
});

after(() => rmSync(root, { recursive: true, force: true }));

describe("normalizePath", () => {
  it("drops anchors, line numbers, symbol suffixes and trailing punctuation", () => {
    assert.equal(normalizePath("docs/a.md#section"), "docs/a.md");
    assert.equal(
      normalizePath("packages/x/src/a.ts:42"),
      "packages/x/src/a.ts",
    );
    assert.equal(
      normalizePath("packages/x/src/a.ts:42-50"),
      "packages/x/src/a.ts",
    );
    assert.equal(
      normalizePath("packages/x/src/engine.ts::executeTransition"),
      "packages/x/src/engine.ts",
    );
    assert.equal(normalizePath("docs/a.md."), "docs/a.md");
    assert.equal(normalizePath("docs/a.md,"), "docs/a.md");
  });

  it("skips globs, placeholders, templates, ranges and elisions", () => {
    for (const raw of [
      "packages/*/src/index.ts",
      "modules/{crm,hrms}/seed",
      "packages/db/migrations/0NNN_name.sql",
      "apps/<app>/src",
      "modules/tender/seed/001–003",
      "docs/specs/....md",
    ]) {
      assert.equal(normalizePath(raw), null, raw);
    }
  });
});

describe("extractReferences", () => {
  it("reads backticked repo paths and migration names only", () => {
    const refs = extractReferences(
      [
        "See `docs/specs/real.md` and `packages/audit/src/index.ts:12`.",
        "Plain text docs/specs/not-backticked.md is ignored.",
        "Migration `0001_rls_and_tenancy` and 0148_something_else.sql are cited.",
        "A command `pnpm test` and a url `https://example.com/docs/x` are not paths.",
        "A path with a trailing note `docs/specs/real.md §I` still counts.",
      ].join("\n"),
    );
    assert.deepEqual(refs.paths, [
      "docs/specs/real.md",
      "packages/audit/src/index.ts",
    ]);
    assert.deepEqual(refs.migrations, [
      "0001_rls_and_tenancy",
      "0148_something_else",
    ]);
  });

  it("does not take a longer word's digits for a migration", () => {
    assert.deepEqual(
      extractReferences("id 10001_abc and x0001_abc").migrations,
      [],
    );
  });
});

describe("existence", () => {
  it("finds a file, a directory, an extensionless path and a migration", () => {
    assert.equal(pathExists(root, "docs/specs/real.md"), true);
    assert.equal(pathExists(root, "packages/audit"), true);
    assert.equal(pathExists(root, "packages/db/src/schema/platform"), true);
    assert.equal(pathExists(root, "docs/specs/missing.md"), false);
    assert.equal(migrationExists(root, "0001_rls_and_tenancy"), true);
    assert.equal(migrationExists(root, "0002_nothing"), false);
  });
});

describe("checkAdrReferences", () => {
  const adr = (text: string): Array<{ name: string; text: string }> => [
    { name: "docs/decisions/ADR-900-test.md", text },
  ];

  it("passes when every reference exists", () => {
    const result = checkAdrReferences(
      root,
      adr("`docs/specs/real.md` and `0001_rls_and_tenancy`"),
      {},
    );
    assert.deepEqual(result.dead, []);
    assert.equal(isFailure(result), false);
  });

  it("reports a missing path and a missing migration, with the ADR that cites them", () => {
    const result = checkAdrReferences(
      root,
      adr("`docs/specs/gone.md` and `0042_nothing_here`"),
      {},
    );
    assert.deepEqual(result.dead, [
      {
        file: "docs/decisions/ADR-900-test.md",
        reference: "docs/specs/gone.md",
        kind: "path",
      },
      {
        file: "docs/decisions/ADR-900-test.md",
        reference: "0042_nothing_here",
        kind: "migration",
      },
    ]);
    assert.equal(isFailure(result), true);
  });

  it("lets an allow-listed reference through", () => {
    const result = checkAdrReferences(root, adr("`docs/specs/gone.md`"), {
      "docs/specs/gone.md": "planned",
    });
    assert.deepEqual(result.dead, []);
    assert.equal(isFailure(result), false);
  });

  it("fails an allow-list entry whose path now exists", () => {
    const result = checkAdrReferences(root, adr("`docs/specs/real.md`"), {
      "docs/specs/real.md": "was planned",
    });
    assert.deepEqual(result.staleAllowed, ["docs/specs/real.md"]);
    assert.equal(isFailure(result), true);
  });

  it("fails an allow-list entry that no ADR cites", () => {
    const result = checkAdrReferences(root, adr("nothing cited"), {
      "docs/specs/gone.md": "planned",
    });
    assert.deepEqual(result.unusedAllowed, ["docs/specs/gone.md"]);
    assert.equal(isFailure(result), true);
  });
});
