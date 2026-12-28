/**
 * ADR-032 slice S5: the identity adapter is the only way to the Zitadel management calls. A new file
 * that imports the module, or a new raw re-export from the package, fails here. It lives in apps/api
 * because CI runs this app's architecture tests on every pull request.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const MODULE = join(root, "packages/auth/src/zitadel-management");
const INDEX = "packages/auth/src/index.ts";

/** The adapter, and the package index for two helpers that make no provider call. */
const MAY_IMPORT_VALUES = [
  "packages/auth/src/identity-provider/zitadel-adapter.ts",
  INDEX,
];
const INDEX_VALUES = [
  "SANDBOX_GRANTED_ROLE_KEYS",
  "parseProvisioningServiceAccountKey",
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) {
      return [];
    }
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mts|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

function reachesModule(file: string, specifier: string): boolean {
  if (/^@platform\/auth\/.*zitadel-management/.test(specifier)) return true;
  if (!specifier.startsWith(".")) return false;
  return resolve(dirname(file), specifier).replace(/\.(js|ts)$/, "") === MODULE;
}

/** The values a file takes from the module, `*` for all of them. Type-only bindings are left out. */
function valuesTaken(file: string, code: string): string[] {
  const taken: string[] = [];
  const isModule = (node: ts.Node | undefined): boolean =>
    node !== undefined &&
    ts.isStringLiteralLike(node) &&
    reachesModule(file, node.text);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isModule(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause) taken.push("*");
      else if (!clause.isTypeOnly) {
        if (clause.name) taken.push("*");
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) taken.push("*");
        else if (bindings) {
          for (const el of bindings.elements) {
            if (!el.isTypeOnly) taken.push((el.propertyName ?? el.name).text);
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      isModule(node.moduleSpecifier) &&
      !node.isTypeOnly
    ) {
      const clause = node.exportClause;
      if (!clause || !ts.isNamedExports(clause)) taken.push("*");
      else {
        for (const el of clause.elements) {
          if (!el.isTypeOnly) taken.push((el.propertyName ?? el.name).text);
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      isModule(node.arguments[0])
    ) {
      taken.push("*");
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true));
  return taken;
}

describe("the identity adapter is the only way to the Zitadel management calls (ADR-032 S5)", () => {
  const taken = new Map<string, string[]>(
    ["apps", "packages", "scripts"]
      .flatMap((top) => sources(join(root, top)))
      .map((file): [string, string[]] => [
        relative(root, file).split(sep).join("/"),
        valuesTaken(file, readFileSync(file, "utf8")),
      ])
      .filter(([, values]) => values.length > 0),
  );

  it("is imported only by the adapter and the package index", () => {
    expect([...taken.keys()].sort()).toEqual(MAY_IMPORT_VALUES);
  });

  it("lets the package index take only the two helpers that call no provider", () => {
    expect([...(taken.get(INDEX) ?? [])].sort()).toEqual(INDEX_VALUES);
  });

  it("sees each way of reaching the module, and leaves types alone", () => {
    const file = join(root, "packages/auth/src/new-caller.ts");
    const code = [
      "import {\n  // the adapter's one exception;\n  deleteUser,\n} from './zitadel-management.js';",
      "export * as raw from './zitadel-management.js';",
      "const late = () => import('@platform/auth/dist/zitadel-management.js');",
      "import type { OrgUser } from './zitadel-management.js';",
      "export { type UserStateRead } from './zitadel-management.js';",
    ].join("\n");
    expect(valuesTaken(file, code)).toEqual(["deleteUser", "*", "*"]);
  });
});
