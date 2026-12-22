/**
 * Every place that reads or writes a record's `fields` outside the entity engine (issue #1259, ADR-026).
 *
 * A line-items table sits inside `entity_instances.fields`, together with the reserved revision key
 * `__rev`. The engine shapes both on its own get and list paths (rows on a get, only a count and totals
 * on a list, never the revision key), but a route, a worker or another package that selects the column
 * itself would return the whole table, or the revision key, as it is stored: past the 4 KB bound and
 * outside the privacy rules (spec R15).
 *
 * So the type stays switched off (`LINE_ITEMS_FIELD_ENABLED`) until each site below has been looked at
 * and given one of two answers:
 *   - "audited": it never returns the table to a caller (it counts, deletes, scrubs or reads one key);
 *   - "todo":    not yet reviewed. Shape it through the engine, or add an exemption with a reason.
 *
 * This test fails when a new site appears (it must be classified), when a listed file no longer reads
 * the column (the list must stay true), and when the type is switched on with any "todo" left.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");

/** A repo-relative path with forward slashes, the form SITES, WRITERS and SHAPER use (`relative` gives backslashes on Windows). */
function repoPath(file: string): string {
  return relative(REPO_ROOT, file).split(sep).join("/");
}

/**
 * The gate, read from the source text and not imported: importing `@platform/entity-engine` needs every
 * package it depends on to be built, and this guard also runs on commits where nothing is (a docs-only
 * change), where the import failed and turned main red.
 */
export function readGate(): boolean {
  const source = readFileSync(
    join(REPO_ROOT, "packages/entity-engine/src/line-items-wiring.ts"),
    "utf8",
  );
  const m =
    /export const LINE_ITEMS_FIELD_ENABLED\s*:\s*boolean\s*=\s*(true|false)\s*;/.exec(
      source,
    );
  if (m === null) {
    throw new Error(
      "could not read LINE_ITEMS_FIELD_ENABLED from line-items-wiring.ts",
    );
  }
  return m[1] === "true";
}
const LINE_ITEMS_FIELD_ENABLED = readGate();

type Verdict = "audited" | "todo";

const SITES: Record<string, Verdict> = {
  // Count, delete or scrub: never returned to a caller.
  "packages/entity-engine/src/line-items-usage.ts": "audited",
  "apps/worker/src/retention-sweep.ts": "audited",
  "apps/worker/src/whatsapp-summary.ts": "audited", // counts open/high/overdue tickets via FROM entity_instances; never reads fields
  "apps/api/src/services/user-erasure.ts": "audited",
  // Selects named columns (ids, dates, state, severity, assignee) and counts or groups them. The one read of
  // `fields` is the title of a needs-attention row: `subject`, `title` or `name`, taken only when the stored
  // value is a JSON string, so a line-items table that happens to carry one of those names is never read.
  "apps/api/src/routes/dashboard/overview.ts": "audited",
  // Returned fields, shaped through `shapeFieldsForList` (a table as its count and totals, no revision key):
  // tested against a real database in tests/isolation/line-items-read-sites.isolation.test.ts.
  "apps/api/src/routes/entities/my-tickets.ts": "audited",
  "packages/entity-engine/src/search.ts": "audited",
  "packages/entity-engine/src/child-relations.ts": "audited", // listChildInstances shapes; a created child cannot hold a table (#1346)
  // Read the access list only (`__accessUsers`), through the shared helpers in workflow-engine's
  // entity-access.ts or inline, to decide who may see the record; the response never carries the fields.
  "apps/api/src/routes/entities/add-comment.ts": "audited",
  "apps/api/src/routes/entities/create-alert.ts": "audited",
  "apps/api/src/routes/entities/create-attachment.ts": "audited",
  "apps/api/src/routes/entities/get-access.ts": "audited",
  "apps/api/src/routes/entities/grant-access.ts": "audited",
  "apps/api/src/routes/entities/list-alerts.ts": "audited",
  "apps/api/src/routes/entities/list-attachments.ts": "audited",
  "apps/api/src/routes/entities/list-notification-failures.ts": "audited",
  "apps/api/src/routes/entities/resolve-access-request.ts": "audited",
  "apps/api/src/routes/entities/revoke-access.ts": "audited",
  "apps/api/src/routes/entities/scoped-access.ts": "audited", // a SQL predicate on `__accessUsers`
  "apps/api/src/routes/entities/update-access.ts": "audited",
  "apps/api/src/routes/entities/update-alert.ts": "audited",
  "apps/api/src/routes/files/download.ts": "audited",
  "apps/api/src/routes/files/status.ts": "audited",
  "apps/api/src/routes/third-party/attachments-download.ts": "audited",
  "apps/api/src/routes/third-party/attachments-presign.ts": "audited",
  "apps/api/src/routes/third-party/comments.ts": "audited",
  "apps/api/src/websocket/notifications.ts": "audited",
  "apps/worker/src/mention-resolution-worker.ts": "audited",
  "apps/worker/src/notification-recipients.ts": "audited",
  // The parent is read for the access check only; the create response is the new child (which cannot hold a
  // table, #1346) after the partner API's redact-then-strip pass.
  "apps/api/src/routes/third-party/children.ts": "audited",
  // Locks the row and runs the transition; returns the workflow event, not the record.
  "apps/api/src/routes/third-party/transitions.ts": "audited",
  // Reads one key to decide something, or only a title that is text.
  "apps/api/src/routes/admin/schedule-rules.ts": "audited", // `title`, stringified into a label
  "apps/api/src/routes/dashboard/my-view.ts": "audited", // deriveTitle: `title`, `subject` or `name`, only if text
  "apps/api/src/routes/dashboard/view-builder.ts": "audited", // deriveTitle, as above
  "apps/worker/src/demo-pack/verify.ts": "audited", // matches a record by `fields->>'title'`; returns nothing
  "apps/worker/src/whatsapp-alert-worker.ts": "audited", // reads fields.title only when typeof === "string" (opt-in per org)
  "packages/automation-engine/src/actions/dispatch-severity-notification.ts":
    "audited", // reads `team_id`
  // Evaluates transition conditions against the stored fields; never returns them.
  "packages/workflow-engine/src/engine.ts": "audited",
  // An operator demo script reading `external_ref` and two keys for existence; its output is its own log.
  "apps/api/src/scripts/vendor-approval-demo.ts": "audited",
  // Copies one named field of the referenced record, and never an engine key or a table (see lookupValue).
  "packages/entity-engine/src/lookup-resolver.ts": "audited",
};

/**
 * Writers of entity_instances outside the engine, each with why it cannot damage a table. A write that
 * rebuilds the whole `fields` column from a stale read could undo a table write and roll its revision
 * back; these write one key (`jsonb_set` on `__accessUsers`), scrub, or change something other than `fields`.
 */
const WRITERS: Record<string, string> = {
  "apps/api/src/routes/entities/update-access.ts": "one key: __accessUsers",
  "apps/api/src/routes/entities/add-comment.ts": "one key: __accessUsers",
  "apps/api/src/routes/entities/revoke-access.ts": "one key: __accessUsers",
  "apps/api/src/routes/entities/resolve-access-request.ts":
    "one key: __accessUsers",
  "apps/api/src/routes/entities/grant-access.ts": "one key: __accessUsers",
  "apps/worker/src/mention-resolution-worker.ts": "one key: __accessUsers",
  "apps/api/src/services/user-erasure.ts":
    "scrubs a user id from named keys, never a table (a table has no user column)",
  "apps/worker/src/demo-pack/apply.ts":
    "shifts timestamps of records the engine created; never fields",
  "packages/workflow-engine/src/engine.ts":
    "sets the state of a record; never fields",
  "packages/workflow-engine/src/workflow-crud.ts":
    "workflow definitions and state moves; never fields",
  "packages/entity-engine/src/archive.ts":
    "soft delete and restore; never fields",
  "packages/entity-engine/src/child-relations.ts":
    "inserts a child: refuses a payload that names a line-items table",
};

const WRITES_FIELDS =
  /\.(insert|update)\(entityInstances\)|(INSERT INTO|UPDATE)\s+entity_instances/i;

/** The column read as a value, or a whole row selected from entity_instances. */
const READS_FIELDS =
  /entityInstances\.fields|\.select\(\)\s*\.from\(entityInstances\)|from entity_instances|entity_instances\b[^;]{0,200}\bfields\b/is;

const ROOTS = ["apps/api/src", "apps/worker/src", "packages"];
// The engine's own get and list paths shape the fields; that file is the shaper, not a bypass.
const SHAPER = "packages/entity-engine/src/engine.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (
      ["node_modules", "dist", ".turbo", "tests", "migrations"].includes(entry)
    )
      continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry))
      out.push(full);
  }
  return out;
}

function foundSites(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const file of walk(join(REPO_ROOT, root))) {
      const rel = repoPath(file);
      if (rel === SHAPER) continue;
      if (READS_FIELDS.test(readFileSync(file, "utf8"))) found.push(rel);
    }
  }
  return found.sort();
}

function foundWriters(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const file of walk(join(REPO_ROOT, root))) {
      const rel = repoPath(file);
      if (rel === SHAPER) continue;
      if (WRITES_FIELDS.test(readFileSync(file, "utf8"))) found.push(rel);
    }
  }
  return found.sort();
}

describe("places that write entity_instances outside the engine (#1259)", () => {
  const found = foundWriters();

  it("finds every one, and each says why it cannot damage a table", () => {
    expect(
      found.filter((f) => !(f in WRITERS)),
      "A new place writes entity_instances. A write that rebuilds the whole fields column from an earlier read can undo a line-items table write and roll its revision back: write one key, or go through the engine, and list it here with the reason.",
    ).toEqual([]);
  });

  it("lists only files that still write it", () => {
    expect(Object.keys(WRITERS).filter((f) => !found.includes(f))).toEqual([]);
  });
});

describe("places that read a record's fields outside the engine (#1259)", () => {
  const found = foundSites();

  it("finds every one, and each is classified", () => {
    const unclassified = found.filter((f) => !(f in SITES));
    expect(
      unclassified,
      "A new place reads entity_instances.fields. Decide whether it can return a line-items table or the __rev key, shape it through the engine if so, and list it here.",
    ).toEqual([]);
  });

  it("lists only files that still read the column", () => {
    expect(Object.keys(SITES).filter((f) => !found.includes(f))).toEqual([]);
  });

  it("keeps the line-items type switched off while any site is unreviewed", () => {
    const todo = Object.entries(SITES)
      .filter(([, verdict]) => verdict === "todo")
      .map(([file]) => file);
    if (LINE_ITEMS_FIELD_ENABLED) {
      expect(
        todo,
        "LINE_ITEMS_FIELD_ENABLED is on with sites still unreviewed",
      ).toEqual([]);
    }
    expect(typeof LINE_ITEMS_FIELD_ENABLED).toBe("boolean");
  });
});

/**
 * What the regex above cannot see (found by the independent review of the read-site audit, #1259).
 *
 * 1. The engine's own file is exempt from the scan, so a return path inside it that skips the shaper is
 *    invisible. `rowToInstance` copies the stored fields; every return to a caller must go through
 *    `rowToShapedInstance` (which calls it) or shape on its own. PATCH /entities/:id/severity returned the
 *    raw row for a while.
 * 2. A generic table descriptor names the column as a string (`keys: [..., "fields", ...]`), which no
 *    `entityInstances.fields` match catches.
 */
describe("reads the column scan cannot see (#1259)", () => {
  const engine = readFileSync(join(REPO_ROOT, SHAPER), "utf8");

  it("engine.ts calls rowToInstance in the five places reviewed, and in no new one", () => {
    // create (the response is shaped below), get (shaped after formulas), the update path (shaped before
    // returning), list (summary-shaped per row), and rowToShapedInstance itself. A sixth call is a new
    // path that may return the stored fields: shape it, then raise this number with the reason.
    const calls = engine.match(/\browToInstance\(/g)?.length ?? 0;
    const definitions = engine.match(/function rowToInstance\(/g)?.length ?? 0;
    expect(
      calls - definitions,
      "A new rowToInstance( call in engine.ts: make sure what it returns to a caller is shaped (rowToShapedInstance or shapeLineItemsForRead), then update this count.",
    ).toBe(5);
  });

  const DESCRIPTOR_READERS: Record<string, string> = {
    "packages/entity-engine/src/user-data-export.ts":
      "audited: a data-subject export gives the person's own table rows back in full on purpose; the engine's __rev and the access list are removed",
  };

  it("finds every generic table descriptor that names the fields column, and each is classified", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(join(REPO_ROOT, root))) {
        const rel = repoPath(file);
        if (/keys:\s*\[[^\]]*["']fields["']/s.test(readFileSync(file, "utf8")))
          found.push(rel);
      }
    }
    expect(
      found.sort(),
      "A table descriptor names the fields column. Decide whether it can return a line-items table or the __rev key, and list it here with the answer.",
    ).toEqual(Object.keys(DESCRIPTOR_READERS).sort());
  });
});
