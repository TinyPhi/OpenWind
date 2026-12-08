/**
 * Content lint for pack files (docs/specs/demo-packs.md R1, §V): packs hold synthetic data only, so
 * an email address, a phone-looking number or a name from the local denylist is a hard error. The
 * denylist (`<packs dir>/.denylist`, one word or phrase per line, `#` comments) lives in the
 * gitignored packs directory, so customer names never need to be written into a tracked file.
 */
import type { PackIssue } from "./schema.js";

export interface PackTextFile {
  /** Path relative to the pack directory. */
  path: string;
  text: string;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const PHONE = /(?:\+\d{1,3}[\s-]?)?\b\d{5}[\s-]?\d{5}\b/;
const UUID =
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/;
const UNSUPPORTED_PLACEHOLDER = /\{(MODULE_ID|WORKFLOW_NAME)\}/;

// Config SQL only needs to insert, update and delete the tenant's own configuration rows (the
// module seed files do exactly that). Anything that changes the session role, the schema, grants
// or reaches outside the database has no place in a pack and would let a pack escape the tenant's
// row-level security. Comments are checked too: stripping them would let a quoted "--" hide the
// rest of a line, and a false positive on a word in a comment is the safe way to fail.
const FORBIDDEN_SQL = new RegExp(
  [
    String.raw`\bset\s+(?:local\s+|session\s+)?(?:role|session\s+authorization)\b`,
    String.raw`\breset\s+(?:role|session\s+authorization|all)\b`,
    String.raw`\bset_config\s*\(`,
    String.raw`\b(?:drop|truncate|alter|grant|revoke|copy|vacuum)\b`,
    String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:role|user|function|procedure|trigger|extension|table|index|policy|schema|view)\b`,
    String.raw`\bdo\s+\$`,
    String.raw`\b(?:pg_read_file|pg_ls_dir|lo_import|lo_export|dblink\w*)\b`,
  ].join("|"),
  "i",
);

export function parseDenylist(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"))
    .map((l) => l.toLowerCase());
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function lintPackFiles(
  files: readonly PackTextFile[],
  denylist: readonly string[],
): PackIssue[] {
  const issues: PackIssue[] = [];
  const denyPatterns = denylist.map((word) => ({
    word,
    re: new RegExp(
      `(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}($|[^\\p{L}\\p{N}])`,
      "iu",
    ),
  }));

  for (const file of files) {
    const lines = file.text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const where = `line ${idx + 1}`;
      if (EMAIL.test(line)) {
        issues.push({
          file: file.path,
          path: where,
          message: "email-looking string — packs hold synthetic data only",
        });
      }
      if (PHONE.test(line)) {
        issues.push({
          file: file.path,
          path: where,
          message: "phone-looking number — packs hold synthetic data only",
        });
      }
      for (const { word, re } of denyPatterns) {
        if (re.test(line)) {
          issues.push({
            file: file.path,
            path: where,
            message: `contains denylisted term "${word}"`,
          });
        }
      }
      if (file.path.endsWith(".sql")) {
        const forbidden = FORBIDDEN_SQL.exec(line);
        if (forbidden) {
          issues.push({
            file: file.path,
            path: where,
            message: `"${forbidden[0].trim()}" is not allowed in pack config SQL — only insert, update and delete of the tenant's own rows`,
          });
        }
        if (UUID.test(line)) {
          issues.push({
            file: file.path,
            path: where,
            message:
              "hard-coded UUID — config SQL must use gen_random_uuid() and {TENANT_ID}",
          });
        }
        if (UNSUPPORTED_PLACEHOLDER.test(line)) {
          issues.push({
            file: file.path,
            path: where,
            message:
              "{MODULE_ID} and {WORKFLOW_NAME} are not available to a pack — only {TENANT_ID}",
          });
        }
      }
    });
  }
  return issues;
}
