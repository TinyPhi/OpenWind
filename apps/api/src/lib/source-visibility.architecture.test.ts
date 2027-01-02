/**
 * Architectural guard for the integration contract's Option C (PR #1705 review, G-1):
 * `externalRef` and `sourceUrl` reach only tenant admins on internal routes. The
 * stripping is done per route with `applyInternalSourceVisibility`, and routes have
 * missed it more than once (`update-severity`, `set-child-status`, `set-state`, then
 * `create`, `create-child`, `list-children` and `bulk-create`). This makes the rule self-enforcing:
 * every internal route file that calls an entity-engine function returning a work
 * item either calls the helper or is listed below with the reason it returns none.
 *
 * Third-party routes are out of scope: they format the source block themselves for
 * the owning service (`formatSourceBlock`), which is a different rule.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROUTES_DIR = join(__dirname, "..", "routes");
const ENGINE_DIR = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "packages",
  "entity-engine",
);

// The work-item type whose source fields must not reach non-admins.
const INSTANCE_TYPE = "EntityInstance";

function carriesInstance(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
  seen: Set<ts.Type>,
): boolean {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (symbol?.getName() === INSTANCE_TYPE) return true;
  if (depth > 6 || seen.has(type)) return false;
  seen.add(type);
  if (type.isUnionOrIntersection()) {
    return type.types.some((t) => carriesInstance(checker, t, depth + 1, seen));
  }
  const typeArguments = [
    ...((type as ts.TypeReference).target
      ? checker.getTypeArguments(type as ts.TypeReference)
      : []),
    ...(type.aliasTypeArguments ?? []),
  ];
  if (typeArguments.some((t) => carriesInstance(checker, t, depth + 1, seen))) {
    return true;
  }
  if (depth < 3 && type.flags & ts.TypeFlags.Object) {
    return checker
      .getPropertiesOfType(type)
      .some((p) =>
        carriesInstance(checker, checker.getTypeOfSymbol(p), depth + 1, seen),
      );
  }
  return false;
}

/**
 * Every function @platform/entity-engine exports whose awaited result carries an
 * EntityInstance (directly, in an array, a page or a result object). Derived from the
 * engine's types, so a new instance-returning function is guarded without editing this file.
 */
function instanceReturningEngineFunctions(): string[] {
  const configPath = join(ENGINE_DIR, "tsconfig.json");
  const config = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => {},
    },
  );
  const entry = join(ENGINE_DIR, "src", "index.ts");
  const program = ts.createProgram([entry], {
    ...(config?.options ?? {}),
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const moduleSymbol = source ? checker.getSymbolAtLocation(source) : undefined;
  if (!moduleSymbol)
    throw new Error("could not load the entity-engine entry point");

  const names: string[] = [];
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const symbol =
      exported.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(exported)
        : exported;
    if (!(symbol.flags & ts.SymbolFlags.Function)) continue;
    const signatures = checker.getTypeOfSymbol(symbol).getCallSignatures();
    const returnsInstance = signatures.some((signature) => {
      const returned = checker.getReturnTypeOfSignature(signature);
      const awaited = checker.getAwaitedType(returned) ?? returned;
      return carriesInstance(checker, awaited, 0, new Set());
    });
    if (returnsInstance) names.push(exported.getName());
  }
  return names.sort();
}

let INSTANCE_RETURNING: string[] = [];
let CALLS_INSTANCE_FUNCTION = /$^/;

beforeAll(() => {
  INSTANCE_RETURNING = instanceReturningEngineFunctions();
  CALLS_INSTANCE_FUNCTION = new RegExp(
    `\\b(${INSTANCE_RETURNING.join("|")})\\(`,
  );
}, 120_000);

// Route files that call one of the functions above but never put the work item in
// a response. Paths are relative to apps/api/src/routes.
const RETURNS_NO_INSTANCE: Record<string, string> = {
  "entities/add-tag.ts": "access check only; returns the tag",
  "entities/create-label.ts": "access check only; returns the label",
  "entities/create-reference.ts": "access check only; returns the relations",
  "entities/create-relation.ts": "access check only; returns the relation",
  "entities/delete-reference.ts": "access check only; returns no body",
  "entities/list-events.ts": "access check only; returns events",
  "entities/list-labels.ts": "access check only; returns labels",
  "entities/list-relations.ts": "access check only; returns relations",
  "entities/list-tags.ts": "access check only; returns tags",
  "entities/list-transitions.ts": "access check only; returns transitions",
  "entities/list-workflow-events.ts":
    "access check only; returns workflow events",
  "entities/next-steps.ts":
    "access check only; returns a NextStepsResponseSchema-parsed body",
  "entities/override-state.ts": "access check only; returns the event",
  "entities/remove-tag.ts": "access check only; returns no body",
  "entity-types/export.ts":
    "writes fixed columns and entity fields only, never the source block",
  "unmatched-people/index.ts":
    "calls updateEntity to assign waiting items; returns counts only, never a work item",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

function internalRouteFilesReturningInstances(): string[] {
  return walk(ROUTES_DIR)
    .map((file) => ({
      rel: relative(ROUTES_DIR, file).replace(/\\/g, "/"),
      contents: readFileSync(file, "utf8"),
    }))
    .filter(({ rel }) => !rel.startsWith("third-party/"))
    .filter(({ contents }) => CALLS_INSTANCE_FUNCTION.test(contents))
    .map(({ rel }) => rel);
}

describe("source-field visibility guard (integration contract Option C)", () => {
  it("every internal route returning a work item strips the source fields", () => {
    const missing = internalRouteFilesReturningInstances().filter((rel) => {
      if (rel in RETURNS_NO_INSTANCE) return false;
      const contents = readFileSync(join(ROUTES_DIR, rel), "utf8");
      return !contents.includes("applyInternalSourceVisibility(");
    });
    expect(missing).toEqual([]);
  });

  it("every allowlisted route still exists, calls an instance function and skips the helper", () => {
    const callers = new Set(internalRouteFilesReturningInstances());
    const stale = Object.keys(RETURNS_NO_INSTANCE).filter((rel) => {
      if (!callers.has(rel)) return true;
      const contents = readFileSync(join(ROUTES_DIR, rel), "utf8");
      return contents.includes("applyInternalSourceVisibility(");
    });
    expect(stale).toEqual([]);
  });

  it("derives the instance-returning engine functions from their types", () => {
    for (const name of [
      "createEntity",
      "getEntity",
      "updateEntity",
      "listEntities",
      "setEntityState",
      "createChildRelation",
      "listChildInstances",
      "searchEntities",
      "bulkCreateEntities",
      "bulkUpdateEntities",
      "setEntityInstanceSeverity",
    ]) {
      expect(INSTANCE_RETURNING).toContain(name);
    }
    // Returns ids and errors only, so it must not be picked up.
    expect(INSTANCE_RETURNING).not.toContain("bulkSetState");
  });

  it("finds the routes it is meant to guard", () => {
    const callers = internalRouteFilesReturningInstances();
    for (const rel of [
      "entities/create.ts",
      "entities/create-child.ts",
      "entities/list-children.ts",
      "entities/set-state.ts",
      "entities/get.ts",
      "entities/bulk-create.ts",
      "entities/bulk-update.ts",
      "entities/update-severity.ts",
    ]) {
      expect(callers).toContain(rel);
    }
  });
});
