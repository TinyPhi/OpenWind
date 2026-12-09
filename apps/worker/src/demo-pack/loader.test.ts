import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  formatIssues,
  loadPack,
  PackLoadError,
  resolvePackDir,
} from "./loader.js";

let root: string;
let packDir: string;

const MANIFEST = {
  id: "demo",
  version: 1,
  title: "Demo",
  vertical: "test",
  personas: [
    { id: "boss", label: "Boss", role: "admin" },
    { id: "staff", label: "Staff", role: "user" },
  ],
};

function write(rel: string, content: string): void {
  const full = join(packDir, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

async function issuesOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof PackLoadError) return formatIssues(err.issues);
    throw err;
  }
  throw new Error("expected PackLoadError");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "demo-packs-"));
  packDir = join(root, "demo");
  mkdirSync(packDir);
  write("pack.json", JSON.stringify(MANIFEST));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("resolvePackDir", () => {
  it("joins a valid id under the packs directory", () => {
    expect(resolvePackDir("/srv/packs", "housekeeping-residential")).toBe(
      "/srv/packs/housekeeping-residential",
    );
  });

  it("refuses ids that could escape the packs directory", () => {
    for (const bad of ["../etc", "a/b", "A", "", ".hidden", "x".repeat(65)]) {
      expect(() => resolvePackDir("/srv/packs", bad)).toThrow(PackLoadError);
    }
  });
});

describe("loadPack", () => {
  it("loads a valid pack and merges data files in name order", async () => {
    write("config/001_types.sql", "SELECT 1;");
    write(
      "data/10_a.json",
      JSON.stringify({ entities: [{ key: "a", type: "T", title: "A" }] }),
    );
    write(
      "data/20_b.json",
      JSON.stringify({ entities: [{ key: "b", type: "T", title: "B" }] }),
    );
    write("DEMO.md", "# Demo\n");
    const pack = await loadPack(packDir, root);
    expect(pack.manifest.id).toBe("demo");
    expect(pack.plan.entities.map((e) => e.key)).toEqual(["a", "b"]);
    expect(pack.configSql.map((f) => f.path)).toEqual(["config/001_types.sql"]);
    expect(pack.demoGuide).toContain("Demo");
  });

  it("reports every problem at once, each with its file and path", async () => {
    write(
      "data/a.json",
      JSON.stringify({ entities: [{ key: "a", type: "T" }] }),
    );
    write("data/b.json", "{ not json");
    write(
      "data/c.json",
      JSON.stringify({
        entities: [{ key: "x", type: "T", title: "X", refs: { f: "nope" } }],
      }),
    );
    const out = await issuesOf(() => loadPack(packDir, root));
    expect(out).toContain("data/a.json › entities.0.title");
    expect(out).toContain("data/b.json › (root): not valid JSON");
    expect(out).toContain('"nope" is not an entity key defined earlier');
  });

  it("rejects a pack whose files contain an email or a denylisted name", async () => {
    write(
      "data/a.json",
      JSON.stringify({
        entities: [{ key: "a", type: "T", title: "Mail a@b.co" }],
      }),
    );
    write("DEMO.md", "Show it to Initech first");
    writeFileSync(join(root, ".denylist"), "# private\nInitech\n");
    const out = await issuesOf(() => loadPack(packDir, root));
    expect(out).toContain("email-looking");
    expect(out).toContain('denylisted term "initech"');
  });

  it("does not lint the denylist file itself", async () => {
    writeFileSync(join(root, ".denylist"), "Initech\n");
    await expect(loadPack(packDir, root)).resolves.toBeDefined();
  });

  it("refuses a symbolic link inside the pack", async () => {
    writeFileSync(join(root, "secret.txt"), "outside");
    mkdirSync(join(packDir, "data"));
    symlinkSync(join(root, "secret.txt"), join(packDir, "data", "link.json"));
    const out = await issuesOf(() => loadPack(packDir, root));
    expect(out).toContain("symbolic links are not allowed");
  });

  it("refuses a pack whose config or data directory is a symbolic link to somewhere else", async () => {
    mkdirSync(join(root, "elsewhere"));
    writeFileSync(join(root, "elsewhere", "evil.sql"), "SELECT 1;");
    symlinkSync(join(root, "elsewhere"), join(packDir, "config"));
    const out = await issuesOf(() => loadPack(packDir, root));
    expect(out).toContain("directory resolves outside the pack");
  });

  it("refuses an oversized file", async () => {
    write(
      "data/big.json",
      JSON.stringify({ entities: [], pad: "x".repeat(1024 * 1024 + 1) }),
    );
    const out = await issuesOf(() => loadPack(packDir, root));
    expect(out).toContain("larger than");
  });

  it("fails clearly when the pack directory or its manifest is missing", async () => {
    expect(await issuesOf(() => loadPack(join(root, "nope"), root))).toContain(
      "does not exist",
    );
    rmSync(join(packDir, "pack.json"));
    expect(await issuesOf(() => loadPack(packDir, root))).toContain(
      "pack.json",
    );
  });
});
