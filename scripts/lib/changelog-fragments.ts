/**
 * A PR records its user-facing change as one file in `changelog.d/`, named `YYYY-MM-DD-slug.md`, holding exactly the
 * section it would have added to `CHANGELOG.md`. Two PRs then never edit the same lines (every PR used to add a section
 * at the top of one file, so each merge conflicted the rest). `pnpm changelog:build` assembles the fragments into
 * `CHANGELOG.md` and deletes them.
 */

export interface Fragment {
  /** File name inside `changelog.d/`, e.g. `2026-12-21-ci-scripts-checks.md`. */
  name: string;
  text: string;
}

const NAME = /^(\d{4}-\d{2}-\d{2})-[a-z0-9][a-z0-9-]*\.md$/;
const HEADING = /^## \[/;

/** What is wrong with a fragment, in words a contributor can act on. Empty when it is fine. */
export function fragmentProblems(fragment: Fragment): string[] {
  const problems: string[] = [];
  if (!NAME.test(fragment.name)) {
    problems.push(
      `${fragment.name}: the file name must be YYYY-MM-DD-slug.md (lower case letters, digits and hyphens)`,
    );
  }
  const lines = fragment.text.split("\n");
  const headings = lines.filter((line) => HEADING.test(line));
  if (headings.length !== 1) {
    problems.push(
      `${fragment.name}: expected exactly one "## [..." section heading, found ${headings.length}`,
    );
  } else if (!HEADING.test(lines.find((line) => line.trim() !== "") ?? "")) {
    problems.push(
      `${fragment.name}: the "## [..." heading must be the first line`,
    );
  }
  const body = lines.filter(
    (line) => line.trim() !== "" && !HEADING.test(line),
  );
  if (body.length === 0) {
    problems.push(
      `${fragment.name}: the section has no content under its heading`,
    );
  }
  return problems;
}

/** Newest first by the date in the file name; the same day keeps a stable order by name. */
export function sortFragments(fragments: readonly Fragment[]): Fragment[] {
  const day = (fragment: Fragment): string =>
    NAME.exec(fragment.name)?.[1] ?? "0000-00-00";
  return [...fragments].sort(
    (a, b) => day(b).localeCompare(day(a)) || a.name.localeCompare(b.name),
  );
}

/** Puts the fragments above the first existing section; with no fragments the changelog is returned unchanged. */
export function assemble(
  changelog: string,
  fragments: readonly Fragment[],
): string {
  if (fragments.length === 0) return changelog;
  const at = changelog.search(/^## \[/m);
  if (at === -1) {
    throw new Error(
      'CHANGELOG.md has no "## [" section to put the fragments above',
    );
  }
  const block = sortFragments(fragments)
    .map((fragment) => `${fragment.text.trim()}\n`)
    .join("\n");
  return `${changelog.slice(0, at)}${block}\n${changelog.slice(at)}`;
}

const VERSION_SECTION = /^## \[\d+\.\d+\.\d+\]/;

/**
 * Turns everything unreleased into one `## [0.1.0] - 2027-01-05` section. Each unreleased section becomes a `###`
 * heading inside it, and the headings below move down one level with it. Released sections are left alone.
 */
export function releaseChangelog(
  changelog: string,
  version: string,
  date: string,
): string {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => HEADING.test(line));
  if (start === -1 || VERSION_SECTION.test(lines[start] ?? "")) {
    throw new Error("CHANGELOG.md has nothing unreleased");
  }
  const released = lines.findIndex((line) => VERSION_SECTION.test(line));
  const end = released === -1 ? lines.length : released;
  let inFence = false;
  const body = lines.slice(start, end).map((line) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence || !/^#{2,5} /.test(line)) return line;
    const unreleased =
      /^## \[Unreleased(?:\s*[—–-]\s*(.+))?\](?:\s*[—–-]\s*(.+))?\s*$/.exec(
        line,
      );
    if (unreleased) {
      return `### ${unreleased[1] ?? unreleased[2] ?? "Other changes"}`;
    }
    return `#${line}`;
  });
  return [
    ...lines.slice(0, start),
    `## [${version}] - ${date}`,
    "",
    ...body,
    ...lines.slice(end),
  ].join("\n");
}
