/**
 * Reads a demo pack from disk and validates it (docs/specs/demo-packs.md R1). Pack files are local
 * and trusted to the extent that the operator put them there, but the loader still refuses
 * anything that could read outside the pack directory: symlinks, oversized files, unexpected
 * names and path traversal in the pack id.
 */
import { constants as fsConstants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { lintPackFiles, parseDenylist, type PackTextFile } from "./lint.js";
import {
  DataPlanSchema,
  PACK_ID_PATTERN,
  PackManifestSchema,
  VerifySchema,
  zodIssues,
  type DataPlan,
  type PackIssue,
  type PackManifest,
  type Verify,
} from "./schema.js";
import { validateDataPlan } from "./validate.js";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES_PER_DIR = 100;
const DENYLIST_FILE = ".denylist";

export interface LoadedPack {
  dir: string;
  manifest: PackManifest;
  /** config/*.sql in name order. */
  configSql: { path: string; sql: string }[];
  plan: DataPlan;
  /** Optional demo path for `demo:verify` (verify.json). */
  verify: Verify | null;
  demoGuide: string | null;
}

export class PackLoadError extends Error {
  readonly issues: PackIssue[];
  constructor(issues: PackIssue[]) {
    super(
      `pack is invalid (${issues.length} issue${issues.length === 1 ? "" : "s"})`,
    );
    this.name = "PackLoadError";
    this.issues = issues;
  }
}

export function formatIssues(issues: readonly PackIssue[]): string {
  return issues.map((i) => `  ${i.file} › ${i.path}: ${i.message}`).join("\n");
}

function workspaceRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/** Resolves DEMO_PACKS_DIR (relative paths are workspace-relative) and a pack id to a directory. */
export function resolvePackDir(packsDir: string, packId: string): string {
  if (!PACK_ID_PATTERN.test(packId)) {
    throw new PackLoadError([
      {
        file: "(argument)",
        path: "pack",
        message: `"${packId}" is not a valid pack id (lowercase letters, digits, hyphens)`,
      },
    ]);
  }
  const root = isAbsolute(packsDir)
    ? packsDir
    : resolve(workspaceRoot(), packsDir);
  return join(root, packId);
}

function isInside(root: string, path: string): boolean {
  return path === root || path.startsWith(root + sep);
}

/**
 * `root` must already be a real (symlink-free) path, so realpath comparisons below are exact.
 *
 * The file is opened once, refusing a symbolic link at the last component (O_NOFOLLOW), and every
 * later check and the read use that open handle, so the file cannot be swapped for a link or a
 * bigger file between the check and the read. A symlinked parent directory is caught by comparing
 * the handle's identity (device and inode) with the real path inside the pack.
 */
async function readSafeFile(root: string, rel: string): Promise<string> {
  const full = resolve(root, rel);
  if (!isInside(root, full)) {
    throw new PackLoadError([
      {
        file: rel,
        path: "(path)",
        message: "resolves outside the pack directory",
      },
    ]);
  }
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(full, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch (err) {
    // O_NOFOLLOW reports a symbolic link as ELOOP (EMLINK on some BSDs).
    const code = (err as { code?: string }).code; // a Node fs error carries a string code
    if (code === "ELOOP" || code === "EMLINK") {
      throw new PackLoadError([
        {
          file: rel,
          path: "(path)",
          message: "symbolic links are not allowed in a pack",
        },
      ]);
    }
    throw err;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) {
      throw new PackLoadError([
        { file: rel, path: "(path)", message: "not a regular file" },
      ]);
    }
    if (st.size > MAX_FILE_BYTES) {
      throw new PackLoadError([
        {
          file: rel,
          path: "(size)",
          message: `larger than ${MAX_FILE_BYTES} bytes`,
        },
      ]);
    }
    // A symlinked parent directory: the real path must be inside the pack AND be this very file.
    const real = await fs.realpath(full);
    const realStat = await fs.stat(real);
    if (
      !isInside(root, real) ||
      realStat.ino !== st.ino ||
      realStat.dev !== st.dev
    ) {
      throw new PackLoadError([
        {
          file: rel,
          path: "(path)",
          message:
            "resolves outside the pack directory (a parent directory is a symbolic link)",
        },
      ]);
    }
    // Read at most one byte past the limit, so a file that grew after the size check is refused.
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, MAX_FILE_BYTES + 1, 0);
    if (bytesRead > MAX_FILE_BYTES) {
      throw new PackLoadError([
        {
          file: rel,
          path: "(size)",
          message: `larger than ${MAX_FILE_BYTES} bytes`,
        },
      ]);
    }
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function listDir(
  root: string,
  sub: string,
  ext: string,
): Promise<string[]> {
  const dir = join(root, sub);
  if (!existsSync(dir)) return [];
  if (!isInside(root, await fs.realpath(dir))) {
    throw new PackLoadError([
      {
        file: sub,
        path: "(path)",
        message: "directory resolves outside the pack (symbolic link)",
      },
    ]);
  }
  const names = (await fs.readdir(dir))
    .filter((n) => n.endsWith(ext))
    .sort((a, b) => a.localeCompare(b));
  if (names.length > MAX_FILES_PER_DIR) {
    throw new PackLoadError([
      {
        file: sub,
        path: "(count)",
        message: `more than ${MAX_FILES_PER_DIR} ${ext} files`,
      },
    ]);
  }
  return names.map((n) => `${sub}/${n}`);
}

function parseJson(
  file: string,
  text: string,
): { value: unknown } | { issue: PackIssue } {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (err) {
    return {
      issue: {
        file,
        path: "(root)",
        message: `not valid JSON: ${err instanceof Error ? err.message : "parse error"}`,
      },
    };
  }
}

function emptyPlan(): DataPlan {
  return {
    entities: [],
    teams: [],
    services: [],
    onCallSchedules: [],
    scheduleRules: [],
    automationRules: [],
  };
}

/**
 * Loads and fully validates a pack. `denylistDir` is the packs directory holding `.denylist`.
 * Throws PackLoadError with every issue found, not just the first.
 */
export async function loadPack(
  packDir: string,
  denylistDir: string = resolve(packDir, ".."),
): Promise<LoadedPack> {
  if (!existsSync(resolve(packDir))) {
    throw new PackLoadError([
      {
        file: packDir,
        path: "(directory)",
        message: "pack directory does not exist",
      },
    ]);
  }
  const root = await fs.realpath(resolve(packDir));
  const issues: PackIssue[] = [];
  const textFiles: PackTextFile[] = [];

  const manifestText = await readSafeFile(root, "pack.json").catch(
    (err: unknown) => {
      if (err instanceof PackLoadError) throw err;
      throw new PackLoadError([
        { file: "pack.json", path: "(file)", message: "missing or unreadable" },
      ]);
    },
  );
  textFiles.push({ path: "pack.json", text: manifestText });
  let manifest: PackManifest | null = null;
  const manifestJson = parseJson("pack.json", manifestText);
  if ("issue" in manifestJson) {
    issues.push(manifestJson.issue);
  } else {
    const parsed = PackManifestSchema.safeParse(manifestJson.value);
    if (parsed.success) manifest = parsed.data;
    else issues.push(...zodIssues("pack.json", parsed.error));
  }

  const configSql: { path: string; sql: string }[] = [];
  for (const rel of await listDir(root, "config", ".sql")) {
    const sql = await readSafeFile(root, rel);
    configSql.push({ path: rel, sql });
    textFiles.push({ path: rel, text: sql });
  }

  const plan = emptyPlan();
  for (const rel of await listDir(root, "data", ".json")) {
    const text = await readSafeFile(root, rel);
    textFiles.push({ path: rel, text });
    const json = parseJson(rel, text);
    if ("issue" in json) {
      issues.push(json.issue);
      continue;
    }
    const parsed = DataPlanSchema.safeParse(json.value);
    if (!parsed.success) {
      issues.push(...zodIssues(rel, parsed.error));
      continue;
    }
    plan.entities.push(...parsed.data.entities);
    plan.teams.push(...parsed.data.teams);
    plan.services.push(...parsed.data.services);
    plan.onCallSchedules.push(...parsed.data.onCallSchedules);
    plan.scheduleRules.push(...parsed.data.scheduleRules);
    plan.automationRules.push(...parsed.data.automationRules);
  }

  let verify: Verify | null = null;
  if (existsSync(join(root, "verify.json"))) {
    const text = await readSafeFile(root, "verify.json");
    textFiles.push({ path: "verify.json", text });
    const json = parseJson("verify.json", text);
    if ("issue" in json) issues.push(json.issue);
    else {
      const parsed = VerifySchema.safeParse(json.value);
      if (parsed.success) verify = parsed.data;
      else issues.push(...zodIssues("verify.json", parsed.error));
    }
  }
  if (verify && manifest && manifest.mode !== "solution") {
    const roleOf = new Map(manifest.personas.map((p) => [p.id, p.role]));
    verify.scenario.steps.forEach((step, i) => {
      if (!roleOf.has(step.as)) {
        issues.push({
          file: "verify.json",
          path: `scenario.steps.${i}.as`,
          message: `unknown persona "${step.as}"`,
        });
      }
    });
  }

  let demoGuide: string | null = null;
  if (existsSync(join(root, "DEMO.md"))) {
    demoGuide = await readSafeFile(root, "DEMO.md");
    textFiles.push({ path: "DEMO.md", text: demoGuide });
  }

  let denylist: string[] = [];
  const denyRoot = existsSync(resolve(denylistDir))
    ? await fs.realpath(resolve(denylistDir))
    : resolve(denylistDir);
  const denyPath = join(denyRoot, DENYLIST_FILE);
  if (existsSync(denyPath)) {
    denylist = parseDenylist(await readSafeFile(denyRoot, DENYLIST_FILE));
  }
  issues.push(
    ...lintPackFiles(textFiles, denylist, {
      mode: manifest?.mode ?? "demo",
      outboundActions: manifest?.outboundActions ?? [],
    }),
  );

  if (manifest) issues.push(...validateDataPlan(manifest, plan));

  if (issues.length > 0 || !manifest) throw new PackLoadError(issues);
  return { dir: root, manifest, configSql, plan, verify, demoGuide };
}
