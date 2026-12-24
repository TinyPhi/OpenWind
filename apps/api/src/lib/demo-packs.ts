import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { env } from "@platform/config";
import { logger } from "@platform/logger";

/**
 * The demo packs installed on this host, for the platform-admin pack picker (ADR-022 Amendment 1, #1261).
 *
 * Only the manifest is read here: enough to name a pack and to refuse a combination the worker would refuse.
 * The worker (`apps/worker/src/demo-pack`) loads and fully validates a pack when it applies it, and a pack that
 * does not validate fails there, with the reason, before anything is created. The API cannot import the worker,
 * so this keeps a deliberately small copy of the id rule and of the manifest fields it needs.
 *
 * A pack id from a request is only ever matched against this list. It is never joined onto a path.
 */

/** The loader's own rule (PACK_ID_PATTERN in apps/worker/src/demo-pack/schema.ts) and the tenants.demo_pack CHECK. */
export const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_MANIFEST_BYTES = 256 * 1024;

const ManifestSummarySchema = z.object({
  id: z.string().regex(PACK_ID_PATTERN),
  version: z.number().int().min(1),
  title: z.string().min(1).max(200),
  mode: z.enum(["demo", "solution"]).default("demo"),
  requiresModules: z.array(z.string().min(1)).default([]),
});

export interface DemoPackSummary {
  id: string;
  title: string;
  /** Text, as tenants.demo_pack_version stores it. */
  version: string;
  /** Core modules the sandbox must have installed. An empty list means it must be created without them. */
  requiresModules: string[];
}

function workspaceRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export function packsRoot(): string {
  return isAbsolute(env.DEMO_PACKS_DIR)
    ? env.DEMO_PACKS_DIR
    : resolve(workspaceRoot(), env.DEMO_PACKS_DIR);
}

/** The manifest of one pack folder, or null when it is not a readable, well-formed pack of that name. */
function readManifest(root: string, id: string): DemoPackSummary | null {
  let fd: number;
  try {
    // O_NOFOLLOW: a symbolic link in place of pack.json is not followed. O_NONBLOCK: a named pipe put there
    // cannot hold the open (and with it the API's event loop) until something writes to it.
    fd = openSync(
      join(root, id, "pack.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return null;
    const parsed = ManifestSummarySchema.safeParse(
      JSON.parse(readFileSync(fd, "utf8")),
    );
    // The folder name is the id: a manifest that says otherwise is not offered.
    if (!parsed.success || parsed.data.id !== id) return null;
    // Solution packs target real tenants only and must never appear in the sandbox picker.
    if (parsed.data.mode !== "demo") return null;
    return {
      id: parsed.data.id,
      title: parsed.data.title,
      version: String(parsed.data.version),
      requiresModules: parsed.data.requiresModules,
    };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** Every pack folder with a readable manifest, sorted by id. An absent packs directory is simply no packs. */
export async function listDemoPacks(
  root: string = packsRoot(),
): Promise<DemoPackSummary[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    const missing =
      error instanceof Error && "code" in error && error.code === "ENOENT";
    if (!missing) {
      logger.error(
        { err: error },
        "demo packs: could not read the packs directory",
      );
    }
    return [];
  }
  const packs: DemoPackSummary[] = [];
  for (const entry of entries) {
    // isDirectory() is false for a symbolic link, so a link to somewhere else is never followed.
    if (!entry.isDirectory() || !PACK_ID_PATTERN.test(entry.name)) continue;
    const manifest = readManifest(root, entry.name);
    if (manifest) packs.push(manifest);
    else
      logger.warn(
        { packId: entry.name },
        "demo packs: folder has no readable manifest, not offered",
      );
  }
  return packs.sort((a, b) => a.id.localeCompare(b.id));
}

/** The pack with this id, or null. The id is compared with the list, never used to build a path. */
export async function findDemoPack(
  id: string,
  root: string = packsRoot(),
): Promise<DemoPackSummary | null> {
  return (await listDemoPacks(root)).find((p) => p.id === id) ?? null;
}

/**
 * Why a pack cannot go into a sandbox created with this "standard business modules" choice, or null when it can.
 * A pack that lists required modules needs them installed. A pack that lists none brings its own configuration, and
 * a sandbox that also holds the seven standard modules would show their sample records beside the pack's data and,
 * on reset, reseed them over it.
 */
export function packCoreModulesConflict(
  pack: DemoPackSummary,
  installCoreModules: boolean,
): string | null {
  if (pack.requiresModules.length > 0 && !installCoreModules) {
    return `"${pack.title}" needs the standard business modules (${pack.requiresModules.join(", ")}): tick "Include the standard business modules".`;
  }
  if (pack.requiresModules.length === 0 && installCoreModules) {
    return `"${pack.title}" brings its own configuration: untick "Include the standard business modules" so the sandbox holds only the pack's data.`;
  }
  return null;
}
