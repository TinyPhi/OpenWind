/**
 * Architectural guard for #1269 (ADR-025 Decisions 4 and 5): tenants.config
 * holds every opted-in user's WhatsApp number (`whatsapp_consent`) and summary
 * schedule (`whatsapp_summary`). No route returns config today; that only
 * holds because no code path selects it for a response. This test makes the
 * fact self-enforcing for apps/api: it fails the moment a new read of the
 * whole tenant row, a new read of `tenants.config`, a `.returning()` of the
 * whole row or a relational `query.tenants` read appears outside the known,
 * reviewed sites below.
 *
 * The request-level half of the guard (calling the routes against a seeded
 * consent entry) is tests/isolation/tenant-config-exposure.isolation.test.ts.
 *
 * Adding a site to an allow-list needs a reason here and a check that the
 * values read never reach a response body, a log line or an audit snapshot.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const API_SRC = join(REPO_ROOT, "apps", "api", "src");

/**
 * `select()` of the whole tenant row. Each site reads one field internally:
 * tenant-lifecycle.ts loadTenant() reads `status` for the transition check;
 * module-service.ts reads `config.installed_modules` (list, install,
 * uninstall). None returns the row.
 */
const WHOLE_ROW_READS: Readonly<Record<string, number>> = {
  "apps/api/src/lib/tenant-lifecycle.ts": 1,
  "apps/api/src/services/module-service.ts": 3,
};

/**
 * `tenants.config` named in code. routes/admin/tenants.ts reads it under a row
 * lock to update the retention keys, and answers and audits only the
 * retention values.
 */
const CONFIG_READS: Readonly<Record<string, number>> = {
  "apps/api/src/routes/admin/tenants.ts": 1,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".turbo") {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** Source without comments, so a comment that names config does not count. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function countBy(pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const file of walk(API_SRC)) {
    const matches = code(file).match(pattern);
    if (matches !== null) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      found[rel] = matches.length;
    }
  }
  return found;
}

describe("tenants.config exposure guard (#1269, ADR-025)", () => {
  it("reads the whole tenant row only at the known internal sites", () => {
    expect(countBy(/\.select\(\s*\)\s*\.from\(\s*tenants\s*\)/g)).toEqual(
      WHOLE_ROW_READS,
    );
  });

  it("names tenants.config only at the known site", () => {
    expect(countBy(/\btenants\.config\b/g)).toEqual(CONFIG_READS);
  });

  it("never returns the whole tenant row from an insert or update", () => {
    expect(
      countBy(/\.(?:insert|update)\(\s*tenants\s*\)[^;]*?\.returning\(\s*\)/g),
    ).toEqual({});
  });

  it("never reads tenants through the relational query API", () => {
    expect(countBy(/\bquery\.tenants\b/g)).toEqual({});
  });
});
