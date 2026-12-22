/**
 * Nothing in the API may hand `tenants.config` to a caller whole (issue #1269, ADR-025).
 *
 * `tenants.config` is one JSON column that many features write into. ADR-025 keeps each user's
 * WhatsApp consent and agreed phone number there (`whatsapp_consent`, `whatsapp_summary`), so a route
 * that returned the column, or a whole tenant row, would give every opted-in user's number to whoever
 * can read that endpoint. Today every route selects named columns; this keeps it so.
 *
 * It fails when a new source file:
 *   - names `tenants.config`,
 *   - selects the whole row (`.select().from(tenants)`, `getTableColumns(tenants)`, `db.query.tenants`),
 *   - or runs raw SQL that selects `*` or `config` from `tenants`,
 * unless the file is listed below with the reason it cannot return the column. The route-level check
 * that no response carries the keys is tests/isolation/tenant-config-exposure.isolation.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const API_SRC = join(__dirname, "..");
const REPO_ROOT = join(API_SRC, "..", "..", "..");

const EXPOSES_CONFIG: RegExp[] = [
  /\btenants\.config\b/,
  /\.select\(\s*\)\s*\.from\(\s*tenants\s*\)/,
  /getTableColumns\(\s*tenants\s*\)/,
  /\bquery\.tenants\b/,
  /select\s+\*\s+from\s+tenants\b/i,
  /select\b[^;]{0,200}\bconfig\b[^;]{0,200}\bfrom\s+tenants\b/is,
];

const ALLOWED: Record<string, string> = {
  "apps/api/src/routes/admin/tenants.ts":
    "reads config under a row lock to merge the retention keys, and answers with the retention policy only",
  "apps/api/src/services/module-service.ts":
    "reads the whole row for `installed_modules` only; it returns the module list, never the config",
  "apps/api/src/lib/tenant-lifecycle.ts":
    "loadTenant reads the whole row for the status checks; the public functions return ids, slugs and dates",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (["node_modules", "dist", ".turbo"].includes(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry))
      out.push(full);
  }
  return out;
}

function repoPath(file: string): string {
  return relative(REPO_ROOT, file).split(sep).join("/");
}

const found = walk(API_SRC)
  .filter((file) => {
    const source = readFileSync(file, "utf8");
    return EXPOSES_CONFIG.some((re) => re.test(source));
  })
  .map(repoPath)
  .sort();

describe("places that can read tenants.config (#1269)", () => {
  it("finds every one, and each says why it cannot return the column", () => {
    expect(
      found.filter((f) => !(f in ALLOWED)),
      "A new file reads tenants.config or a whole tenant row. Select the named columns it needs. If it truly needs the column, list it here with the reason it never returns it.",
    ).toEqual([]);
  });

  it("lists only files that still read it", () => {
    expect(Object.keys(ALLOWED).filter((f) => !found.includes(f))).toEqual([]);
  });

  it("keeps the platform admin's tenant columns free of config", () => {
    const source = readFileSync(
      join(API_SRC, "routes", "admin", "tenants.ts"),
      "utf8",
    );
    const block = /const TENANT_COLUMNS = \{[\s\S]*?\} as const;/.exec(source);
    expect(
      block,
      "TENANT_COLUMNS not found in admin/tenants.ts",
    ).not.toBeNull();
    expect(block?.[0]).not.toMatch(/config/);
  });
});
