export interface ReleaseState {
  /** The version asked for, without the `v`. */
  version: string;
  /** Existing release tags, such as `v0.1.0`. */
  tags: readonly string[];
  dirty: boolean;
  head: string;
  main: string;
  /** What CI said about `head` on main; `success` when it passed. */
  ci: string;
}

type Version = readonly [number, number, number];

function parse(version: string): Version | undefined {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : undefined;
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Why a release must not be cut from this state, in words the person running it can act on. Empty when it may. */
export function releaseProblems(state: ReleaseState): string[] {
  const problems: string[] = [];
  const wanted = parse(state.version);
  if (!wanted) {
    problems.push(
      `"${state.version}" is not a version: use three numbers without a "v", such as 0.1.0`,
    );
  } else {
    const latest = state.tags
      .map((tag) => parse(tag.replace(/^v/, "")))
      .filter((tag) => tag !== undefined)
      .sort(compare)
      .at(-1);
    if (latest && compare(wanted, latest) <= 0) {
      problems.push(
        `${state.version} is not newer than the last release, ${latest.join(".")}`,
      );
    }
  }
  if (state.dirty) {
    problems.push("the checkout has uncommitted changes");
  }
  if (state.head !== state.main) {
    problems.push(
      "the checkout is not at the latest origin/main: a release is cut from there",
    );
  } else if (state.ci !== "success") {
    problems.push(
      `CI on main for this commit: ${state.ci}. It must pass first`,
    );
  }
  return problems;
}
