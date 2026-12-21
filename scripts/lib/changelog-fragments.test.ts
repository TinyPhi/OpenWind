import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import {
  assemble,
  fragmentProblems,
  sortFragments,
  type Fragment,
} from "./changelog-fragments.js";

const GOOD: Fragment = {
  name: "2026-12-21-a-change.md",
  text: "## [Unreleased — a change (#1)]\n\n### Fixed\n\n- **It works.**\n",
};

describe("fragmentProblems", () => {
  it("accepts a fragment with a date name, one heading first and some content", () => {
    assert.deepEqual(fragmentProblems(GOOD), []);
  });

  it("rejects a name without a date or with upper case", () => {
    assert.equal(fragmentProblems({ ...GOOD, name: "a-change.md" }).length, 1);
    assert.equal(
      fragmentProblems({ ...GOOD, name: "2026-12-21-A-Change.md" }).length,
      1,
    );
  });

  it("rejects a fragment with no heading, or with two", () => {
    assert.match(
      fragmentProblems({ ...GOOD, text: "### Fixed\n\n- x\n" }).join(),
      /exactly one/,
    );
    assert.match(
      fragmentProblems({
        ...GOOD,
        text: `${GOOD.text}\n## [Unreleased — another]\n\n- y\n`,
      }).join(),
      /exactly one/,
    );
  });

  it("rejects a heading that is not the first line", () => {
    assert.match(
      fragmentProblems({ ...GOOD, text: `Some prose.\n\n${GOOD.text}` }).join(),
      /first line/,
    );
  });

  it("rejects a heading with nothing under it", () => {
    assert.match(
      fragmentProblems({ ...GOOD, text: "## [Unreleased — empty]\n" }).join(),
      /no content/,
    );
  });
});

describe("sortFragments", () => {
  it("puts the newest day first and keeps the same day in name order", () => {
    const names = sortFragments([
      { ...GOOD, name: "2026-12-20-old.md" },
      { ...GOOD, name: "2026-12-21-b.md" },
      { ...GOOD, name: "2026-12-21-a.md" },
    ]).map((fragment) => fragment.name);
    assert.deepEqual(names, [
      "2026-12-21-a.md",
      "2026-12-21-b.md",
      "2026-12-20-old.md",
    ]);
  });

  it("does not change the array it is given", () => {
    const input = [
      { ...GOOD, name: "2026-12-20-old.md" },
      { ...GOOD, name: "2026-12-21-new.md" },
    ];
    sortFragments(input);
    assert.equal(input[0]?.name, "2026-12-20-old.md");
  });
});

describe("assemble", () => {
  const CHANGELOG = "# Changelog\n\nIntro.\n\n## [Unreleased — old]\n\n- old\n";

  it("puts the fragments above the first section and keeps the preamble", () => {
    const out = assemble(CHANGELOG, [GOOD]);
    assert.ok(
      out.startsWith("# Changelog\n\nIntro.\n\n## [Unreleased — a change"),
    );
    assert.ok(out.indexOf("a change") < out.indexOf("— old"));
    assert.ok(out.endsWith("## [Unreleased — old]\n\n- old\n"));
  });

  it("separates sections with one blank line and orders them newest first", () => {
    const out = assemble(CHANGELOG, [
      {
        ...GOOD,
        name: "2026-12-20-first.md",
        text: "## [Unreleased — first]\n\n- 1\n",
      },
      {
        ...GOOD,
        name: "2026-12-21-second.md",
        text: "## [Unreleased — second]\n\n- 2\n",
      },
    ]);
    assert.ok(
      out.includes(
        "## [Unreleased — second]\n\n- 2\n\n## [Unreleased — first]\n\n- 1\n\n## [Unreleased — old]",
      ),
      out,
    );
  });

  it("returns the changelog unchanged when there are no fragments", () => {
    assert.equal(assemble(CHANGELOG, []), CHANGELOG);
  });

  it("refuses a changelog with no section to put them above", () => {
    assert.throws(() => assemble("# Changelog\n", [GOOD]), /no "## \["/);
  });
});

describe("changelog.d in this repository", () => {
  it("holds only well-formed fragments", () => {
    const dir = resolve(import.meta.dirname, "..", "..", "changelog.d");
    const problems = readdirSync(dir)
      .filter((name) => name.endsWith(".md") && name !== "README.md")
      .flatMap((name) =>
        fragmentProblems({ name, text: readFileSync(join(dir, name), "utf8") }),
      );
    assert.deepEqual(problems, []);
  });
});
