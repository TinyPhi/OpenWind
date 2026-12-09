#!/usr/bin/env tsx
/**
 * check-adr-references.ts (issue #1258)
 *
 * Fails when an ADR in docs/decisions cites a repo path or a migration that does not exist,
 * unless the reference is on scripts/adr-reference-allowlist.json with a reason. An allow-list
 * entry that now exists, or that no ADR cites, also fails: remove it.
 *
 * Usage:
 *   pnpm check-adr-references
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkAdrReferences,
  isFailure,
  readAdrFiles,
  type Allowlist,
} from "./lib/adr-references.js";

const root = process.cwd();
const allowPath = join(root, "scripts", "adr-reference-allowlist.json");
const parsed: unknown = JSON.parse(readFileSync(allowPath, "utf8"));
const allow: Allowlist =
  typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? Object.fromEntries(
        Object.entries(parsed).filter(
          ([key, value]) => key !== "_comment" && typeof value === "string",
        ),
      )
    : {};

const result = checkAdrReferences(root, readAdrFiles(root), allow);

for (const d of result.dead) {
  console.error(
    `[check-adr-references] ${d.file}: ${d.kind} \`${d.reference}\` does not exist. Fix the ADR, or add it to scripts/adr-reference-allowlist.json with a reason.`,
  );
}
for (const ref of result.staleAllowed) {
  console.error(
    `[check-adr-references] \`${ref}\` now exists: remove it from scripts/adr-reference-allowlist.json.`,
  );
}
for (const ref of result.unusedAllowed) {
  console.error(
    `[check-adr-references] \`${ref}\` is on the allow-list but no ADR cites it: remove it.`,
  );
}

if (isFailure(result)) process.exit(1);
console.log(
  `[check-adr-references] OK: ${result.checkedFiles} ADRs, no dead references (${Object.keys(allow).length} allow-listed).`,
);
