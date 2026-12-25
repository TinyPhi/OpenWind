/**
 * Content lint for pack files (docs/specs/demo-packs.md R1, §V): packs hold synthetic data only, so
 * an email address, a phone-looking number or a name from the local denylist is a hard error. The
 * denylist (`<packs dir>/.denylist`, one word or phrase per line, `#` comments) lives in the
 * gitignored packs directory, so customer names never need to be written into a tracked file.
 */
import type { OutboundActionDeclaration, PackIssue } from "./schema.js";

export interface LintOptions {
  mode?: "demo" | "solution";
  outboundActions?: readonly OutboundActionDeclaration[];
}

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

// Pack config SQL is TRUSTED code: it comes from a directory the operator controls and is reviewed
// like a module seed file, and it runs as app_user under the tenant's row-level security. This
// lint is a guard against mistakes and against copying in something that does not belong, NOT a
// sandbox: it cannot make untrusted SQL safe, and a pack must never be accepted from an untrusted
// source on the strength of it. What it refuses is anything a config file has no reason to do:
// change the role, session or any custom setting (the tenant id lives in one), grant or alter the
// schema, run a procedural block, end the transaction, or reach outside the database. The whole file is matched, not
// one line at a time, so a statement split across lines does not slip through; comments are
// checked too, because stripping them would let a quoted "--" hide the rest of a line and a false
// positive on a word in a comment is the safe way to fail. After the SQL runs, the apply step also
// asserts in the same transaction that the tenant setting and the role are unchanged (apply.ts).
const FORBIDDEN_SQL = new RegExp(
  [
    String.raw`\bset\s+(?:local\s+|session\s+)?(?:role|session\s+authorization)\b`,
    String.raw`\breset\s+(?:role|session\s+authorization|all|[a-z_]+\.[a-z_]+)\b`,
    // any custom setting (app.tenant_id and friends), however it is set
    String.raw`\bset\s+(?:local\s+|session\s+)?[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_.]*\s*(?:=|to\b)`,
    String.raw`\bset_config\b`,
    String.raw`\b(?:drop|truncate|alter|grant|revoke|copy|vacuum)\b`,
    String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:role|user|function|procedure|trigger|extension|table|index|policy|schema|view)\b`,
    // a procedural block, in any of its forms: DO $$ ..., DO 'text', DO LANGUAGE plpgsql ...
    String.raw`\bdo\s+(?:language\b|\$|')`,
    String.raw`\b(?:pg_read_file|pg_ls_dir|lo_import|lo_export|dblink\w*)\b`,
    // a session-level advisory lock outlives the rollback on a pooled connection; pg_sleep holds locks
    String.raw`\b(?:pg_(?:try_)?advisory_lock\w*|pg_sleep\w*)\b`,
    // transaction control: the post-run guard cannot undo a COMMIT, so it is refused here
    String.raw`\b(?:commit|rollback|abort|savepoint)\b`,
    String.raw`\b(?:start\s+transaction|prepare\s+transaction|begin\s+(?:work|transaction|isolation|read))\b`,
    String.raw`(?:^|;)\s*(?:begin|end)\s*(?:;|$)`,
  ].join("|"),
  "gi",
);

// Integration contract T20 (D9, V6): whether a service may make a transition is set only through the
// workflow API, which refuses it on a transition into a final step and audits every change. A pack's
// SQL never names the column. Pack SQL is trusted operator code (see above), so this guards against
// a mistake, not an attacker.
const SERVICE_PERMITTED_SQL = /\bservice_permitted\b/gi;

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

const SQL_OUTBOUND_URL = /https?:\/\/[^\s'"`,;)]+/gi;
const OUTBOUND_TYPE_PATTERN =
  "(webhook|connector(?:[._-][a-z0-9_-]+)?|http(?:[._-][a-z0-9_-]+)?|slack|email|notify|sms|whatsapp|dispatch_severity_notification)";
const SQL_OUTBOUND_TYPE = new RegExp(
  String.raw`"type"\s*:\s*"${OUTBOUND_TYPE_PATTERN}"`,
  "gi",
);
const SQL_JSONB_BUILD_OBJECT = /\bjsonb_build_object\s*\(/gi;
// An E'' or N'' prefix is still a string literal, so `'type', E'webhook'` is the same pair.
const SQL_JSONB_TYPE_PAIR = new RegExp(
  String.raw`[EN]?'type'\s*,\s*[EN]?'${OUTBOUND_TYPE_PATTERN}'`,
  "gi",
);

const DOLLAR_QUOTE_TAG = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;
// Postgres identifiers may hold any letter, so `üe'...'` is an identifier then a plain string.
const IDENTIFIER_CHAR = /[\p{L}\p{N}_$]/u;

/**
 * Returns the index just past the string literal or comment starting at `i`, or `i` itself
 * when none starts there. Parentheses inside these never count toward call depth.
 */
/**
 * Returns the index just past a quoted run whose body starts at `j`, closed by `quote`; a doubled
 * `quote` is an escaped one, and with `backslashEscapes` (an `E'...'` string) so is `\` + any char.
 */
function skipQuoted(
  text: string,
  j: number,
  quote: string,
  backslashEscapes: boolean,
): number {
  while (j < text.length) {
    if (backslashEscapes && text[j] === "\\") {
      j += 2;
      continue;
    }
    if (text[j] === quote) {
      if (text[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j++;
  }
  return text.length;
}

function skipSqlLiteralOrComment(text: string, i: number): number {
  const ch = text[i];
  if (ch === "'") return skipQuoted(text, i + 1, "'", false);
  if (
    (ch === "E" || ch === "e") &&
    text[i + 1] === "'" &&
    (i === 0 || !IDENTIFIER_CHAR.test(text[i - 1] ?? ""))
  ) {
    return skipQuoted(text, i + 2, "'", true);
  }
  if (ch === '"') return skipQuoted(text, i + 1, '"', false);
  if (ch === "-" && text[i + 1] === "-") {
    const end = text.indexOf("\n", i + 2);
    return end === -1 ? text.length : end + 1;
  }
  if (ch === "/" && text[i + 1] === "*") {
    let depth = 1;
    let j = i + 2;
    while (j < text.length && depth > 0) {
      if (text[j] === "/" && text[j + 1] === "*") {
        depth++;
        j += 2;
      } else if (text[j] === "*" && text[j + 1] === "/") {
        depth--;
        j += 2;
      } else {
        j++;
      }
    }
    return j;
  }
  if (ch === "$" && (i === 0 || !IDENTIFIER_CHAR.test(text[i - 1] ?? ""))) {
    DOLLAR_QUOTE_TAG.lastIndex = i;
    const open = DOLLAR_QUOTE_TAG.exec(text);
    if (open) {
      const close = text.indexOf(open[0], i + open[0].length);
      return close === -1 ? text.length : close + open[0].length;
    }
  }
  return i;
}

/**
 * Finds `'type', '<outbound>'` literals inside any `jsonb_build_object(...)` call,
 * tracking balanced parentheses while skipping single-quoted, `E'...'` and dollar-quoted strings,
 * double-quoted identifiers, and line and (nested) block comments, so nested calls like
 * `jsonb_build_object('config', jsonb_build_object('a', 1), 'type', 'webhook')` are still caught.
 * Review aid only, not a hard security guarantee (SQL can build JSON dynamically).
 */
function findJsonbOutboundTypes(
  text: string,
): Array<{ index: number; type: string }> {
  const results: Array<{ index: number; type: string }> = [];
  const seen = new Set<string>();
  for (const call of text.matchAll(SQL_JSONB_BUILD_OBJECT)) {
    const start = call.index + call[0].length;
    let depth = 1;
    let i = start;
    while (i < text.length && depth > 0) {
      const skipped = skipSqlLiteralOrComment(text, i);
      if (skipped !== i) {
        i = skipped;
        continue;
      }
      const ch = text[i];
      if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
      }
      i++;
    }
    const body = text.slice(start, depth === 0 ? i - 1 : text.length);
    for (const pair of body.matchAll(SQL_JSONB_TYPE_PAIR)) {
      const absIndex = start + pair.index;
      const type = (pair[1] as string).toLowerCase();
      const key = `${absIndex}:${type}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({ index: absIndex, type });
      }
    }
  }
  return results;
}

function isTargetDeclared(
  target: string,
  declared: readonly OutboundActionDeclaration[],
): boolean {
  return declared.some((entry) => {
    if (typeof entry === "string") {
      return entry !== "*" && entry === target;
    }
    return entry.target !== "*" && entry.target === target;
  });
}

function isTypeDeclared(
  type: string,
  declared: readonly OutboundActionDeclaration[],
): boolean {
  return declared.some((entry) => {
    if (typeof entry === "string") {
      return entry !== "*" && (entry === type || entry.startsWith(`${type}:`));
    }
    return entry.target !== "*" && entry.type === type;
  });
}

export function lintPackFiles(
  files: readonly PackTextFile[],
  denylist: readonly string[],
  options: LintOptions = {},
): PackIssue[] {
  const isSolution = options.mode === "solution";
  const outboundActions = options.outboundActions ?? [];
  const issues: PackIssue[] = [];
  const denyPatterns = denylist.map((word) => ({
    word,
    re: new RegExp(
      `(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}($|[^\\p{L}\\p{N}])`,
      "iu",
    ),
  }));

  for (const file of files) {
    if (file.path.endsWith(".sql")) {
      for (const match of file.text.matchAll(FORBIDDEN_SQL)) {
        const line = file.text.slice(0, match.index).split("\n").length;
        issues.push({
          file: file.path,
          path: `line ${line}`,
          message: `"${match[0].replace(/\s+/g, " ").trim()}" is not allowed in pack config SQL — only insert, update and delete of the tenant's own rows`,
        });
      }
      for (const match of file.text.matchAll(SERVICE_PERMITTED_SQL)) {
        const line = file.text.slice(0, match.index).split("\n").length;
        issues.push({
          file: file.path,
          path: `line ${line}`,
          message:
            "service_permitted is not allowed in pack config SQL — whether a service may make a transition is set by a workflow admin through the API",
        });
      }
      if (isSolution) {
        for (const match of file.text.matchAll(SQL_OUTBOUND_URL)) {
          const url = match[0];
          if (!isTargetDeclared(url, outboundActions)) {
            const line = file.text.slice(0, match.index).split("\n").length;
            issues.push({
              file: file.path,
              path: `line ${line}`,
              message: `undeclared outbound action URL "${url}" in solution pack SQL`,
            });
          }
        }
        for (const match of file.text.matchAll(SQL_OUTBOUND_TYPE)) {
          const type = (match[1] as string).toLowerCase();
          if (!isTypeDeclared(type, outboundActions)) {
            const line = file.text.slice(0, match.index).split("\n").length;
            issues.push({
              file: file.path,
              path: `line ${line}`,
              message: `undeclared outbound action "${type}" in solution pack SQL`,
            });
          }
        }
        for (const hit of findJsonbOutboundTypes(file.text)) {
          if (!isTypeDeclared(hit.type, outboundActions)) {
            const line = file.text.slice(0, hit.index).split("\n").length;
            issues.push({
              file: file.path,
              path: `line ${line}`,
              message: `undeclared outbound action "${hit.type}" in solution pack SQL`,
            });
          }
        }
      }
    }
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
