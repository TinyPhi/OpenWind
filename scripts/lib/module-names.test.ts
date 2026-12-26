import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import {
  compareToBaseline,
  countSlugHits,
  isFailure,
  readModuleSlugs,
  scanModuleNames,
  shrinkBaseline,
  type Baseline,
} from "./module-names.js";

let root: string;

function write(rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

before(() => {
  root = mkdtempSync(join(tmpdir(), "module-names-"));
  mkdirSync(join(root, "modules", "helpdesk"), { recursive: true });
  mkdirSync(join(root, "modules", "vendor-approval"), { recursive: true });
  write("packages/engine/src/clean.ts", "export const a = 1;\n");
  write("packages/engine/src/leak.ts", 'export const slug = "helpdesk";\n');
  write("packages/engine/src/leak.test.ts", 'const x = "helpdesk";\n');
  write("packages/engine/tests/leak.ts", 'const x = "helpdesk";\n');
  write(
    "apps/api/src/routes/camel.ts",
    "export const vendorApprovalRoute = 1;\n",
  );
  write("apps/api/src/types.d.ts", "declare const helpdesk: string;\n");
  write(
    "apps/api/src/note.ts",
    "// helpdesk is mentioned only in a comment\n/* vendor-approval too */\nexport const b = 2;\n",
  );
});

after(() => rmSync(root, { recursive: true, force: true }));

describe("countSlugHits", () => {
  const slugs = ["helpdesk", "vendor-approval", "crm"];

  it("finds a slug in any spelling of a multi-word name", () => {
    assert.deepEqual(
      countSlugHits(
        "const a = vendorApproval; const b = vendor_approval; 'vendor-approval'",
        slugs,
      ),
      {
        "vendor-approval": 3,
      },
    );
  });

  it("finds a slug inside a longer identifier at a word boundary", () => {
    assert.deepEqual(
      countSlugHits(
        "const helpdeskTicket = 1; const HELPDESK_QUEUE = 2;",
        slugs,
      ),
      { helpdesk: 2 },
    );
  });

  it("does not match inside a longer word", () => {
    assert.deepEqual(
      countSlugHits(
        "const crmx = 1; const ecrm = 2; const procrmation = 3;",
        slugs,
      ),
      {},
    );
  });

  it("ignores full-line comments, block comments and trailing comments", () => {
    const src =
      "// helpdesk\n/* crm\n crm */\nconst a = 1; // vendor-approval\nconst url = 'http://x/helpdesk';\n";
    assert.deepEqual(countSlugHits(src, slugs), { helpdesk: 1 });
  });

  it("ignores comments, but not code, in a file with Windows line endings (#1578)", () => {
    const source =
      "// helpdesk\r\nconst a = 1; // vendor-approval\r\n/* crm\r\n crm */\r\n";
    assert.deepEqual(countSlugHits(source, slugs), {});
    assert.deepEqual(countSlugHits(`${source}const b = "crm";\r\n`, slugs), {
      crm: 1,
    });
  });

  it("does not take the // in a string for a comment with Windows line endings (#1619)", () => {
    const source = "const url = 'http://x/helpdesk';\r\n";
    assert.deepEqual(countSlugHits(source, slugs), { helpdesk: 1 });
  });
});

describe("scanModuleNames", () => {
  it("reads the slugs from the modules directory", () => {
    assert.deepEqual(readModuleSlugs(root), ["helpdesk", "vendor-approval"]);
  });

  it("counts hits per file and slug, and skips tests, tests directories, .d.ts files and comments", () => {
    assert.deepEqual(scanModuleNames(root, readModuleSlugs(root)), {
      "packages/engine/src/leak.ts::helpdesk": 1,
      "apps/api/src/routes/camel.ts::vendor-approval": 1,
    });
  });
});

describe("compareToBaseline", () => {
  const counts = { "a.ts::crm": 2, "b.ts::helpdesk": 1 };

  it("passes when every hit is in the baseline", () => {
    const baseline: Baseline = {
      "a.ts::crm": { max: 2, reason: "r" },
      "b.ts::helpdesk": { max: 1, reason: "r" },
    };
    assert.equal(isFailure(compareToBaseline(counts, baseline, 2)), false);
  });

  it("fails on a hit that is not in the baseline", () => {
    const result = compareToBaseline(
      counts,
      { "a.ts::crm": { max: 2, reason: "r" } },
      2,
    );
    assert.deepEqual(result.excess, [
      { key: "b.ts::helpdesk", found: 1, allowed: 0 },
    ]);
    assert.equal(isFailure(result), true);
  });

  it("fails on a baselined file that has more hits than allowed", () => {
    const result = compareToBaseline(
      counts,
      {
        "a.ts::crm": { max: 1, reason: "r" },
        "b.ts::helpdesk": { max: 1, reason: "r" },
      },
      2,
    );
    assert.deepEqual(result.excess, [
      { key: "a.ts::crm", found: 2, allowed: 1 },
    ]);
  });

  it("fails on a baseline entry whose hits went down or away", () => {
    const result = compareToBaseline(
      counts,
      {
        "a.ts::crm": { max: 3, reason: "r" },
        "b.ts::helpdesk": { max: 1, reason: "r" },
        "gone.ts::tender": { max: 1, reason: "r" },
      },
      2,
    );
    assert.deepEqual(result.stale, [
      { key: "a.ts::crm", found: 2, allowed: 3 },
      { key: "gone.ts::tender", found: 0, allowed: 1 },
    ]);
    assert.equal(isFailure(result), true);
  });
});

describe("shrinkBaseline", () => {
  it("lowers an entry, drops one that reached zero, and never adds or raises", () => {
    const baseline: Baseline = {
      "a.ts::crm": { max: 3, reason: "kept reason" },
      "gone.ts::tender": { max: 1, reason: "r" },
    };
    const next = shrinkBaseline(
      { "a.ts::crm": 2, "new.ts::hrms": 5 },
      baseline,
    );
    assert.deepEqual(next, { "a.ts::crm": { max: 2, reason: "kept reason" } });
  });
});

describe("this repository", () => {
  it("has no module name in engine or app source beyond scripts/module-name-baseline.json", () => {
    const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const raw: Record<string, unknown> = JSON.parse(
      readFileSync(join(repo, "scripts", "module-name-baseline.json"), "utf8"),
    );
    const baseline: Baseline = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key === "_comment") continue;
      assert.ok(
        typeof value === "object" && value !== null,
        `${key} must be an object`,
      );
      const { max, reason } = value as { max?: unknown; reason?: unknown };
      assert.ok(
        typeof max === "number" &&
          typeof reason === "string" &&
          reason.trim() !== "",
        `${key} needs a max and a reason`,
      );
      baseline[key] = { max, reason };
    }
    const result = compareToBaseline(
      scanModuleNames(repo, readModuleSlugs(repo)),
      baseline,
      0,
    );
    assert.deepEqual(
      { excess: result.excess, stale: result.stale },
      { excess: [], stale: [] },
    );
  });
});
