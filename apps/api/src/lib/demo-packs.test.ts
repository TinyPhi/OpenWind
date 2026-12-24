import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@platform/config", () => ({ env: { DEMO_PACKS_DIR: "demo-packs" } }));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { findDemoPack, listDemoPacks } = await import("./demo-packs.js");

let root: string;

function pack(id: string, manifest: Record<string, unknown> | string): void {
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(
    join(root, id, "pack.json"),
    typeof manifest === "string" ? manifest : JSON.stringify(manifest),
  );
}

const goodManifest = (id: string): Record<string, unknown> => ({
  id,
  version: 3,
  title: `Title of ${id}`,
  vertical: "x",
  personas: [{ id: "a", label: "A", role: "admin" }],
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "demo-packs-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("listDemoPacks", () => {
  it("lists each valid pack with its title, version as text and required modules, sorted by id", async () => {
    pack("zebra-pack", {
      ...goodManifest("zebra-pack"),
      requiresModules: ["helpdesk"],
    });
    pack("alpha-pack", goodManifest("alpha-pack"));

    expect(await listDemoPacks(root)).toEqual([
      {
        id: "alpha-pack",
        title: "Title of alpha-pack",
        version: "3",
        requiresModules: [],
      },
      {
        id: "zebra-pack",
        title: "Title of zebra-pack",
        version: "3",
        requiresModules: ["helpdesk"],
      },
    ]);
  });

  it("is empty, not an error, when the packs directory does not exist", async () => {
    expect(await listDemoPacks(join(root, "nope"))).toEqual([]);
  });

  it("does not offer a folder whose manifest is damaged, wrongly shaped or names a different id", async () => {
    pack("broken-json", "{not json");
    pack("no-title", { id: "no-title", version: 1 });
    pack("bad-version", { ...goodManifest("bad-version"), version: 0 });
    pack("renamed", goodManifest("something-else"));
    pack("fine", goodManifest("fine"));

    expect((await listDemoPacks(root)).map((p) => p.id)).toEqual(["fine"]);
  });

  it("skips a folder name that is not a valid pack id, and a plain file", async () => {
    pack("Upper_Case", goodManifest("Upper_Case"));
    writeFileSync(join(root, "README.md"), "x");

    expect(await listDemoPacks(root)).toEqual([]);
  });

  it("does not follow a symbolic link, either as the pack folder or as pack.json", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "demo-packs-elsewhere-"));
    try {
      mkdirSync(join(elsewhere, "linked"), { recursive: true });
      writeFileSync(
        join(elsewhere, "linked", "pack.json"),
        JSON.stringify(goodManifest("linked")),
      );
      symlinkSync(join(elsewhere, "linked"), join(root, "linked"));

      mkdirSync(join(root, "link-manifest"));
      writeFileSync(
        join(elsewhere, "m.json"),
        JSON.stringify(goodManifest("link-manifest")),
      );
      symlinkSync(
        join(elsewhere, "m.json"),
        join(root, "link-manifest", "pack.json"),
      );

      expect(await listDemoPacks(root)).toEqual([]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("returns at once, offering nothing, when pack.json is a named pipe that nothing writes to", async () => {
    mkdirSync(join(root, "fifo-pack"));
    // mkfifo is POSIX; a platform without it has no named pipe to guard against.
    const made = spawnSync("mkfifo", [join(root, "fifo-pack", "pack.json")]);
    if (made.status !== 0) return;

    const started = Date.now();
    const packs = await listDemoPacks(root);

    expect(packs).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("does not read a manifest larger than the limit", async () => {
    pack("huge", { ...goodManifest("huge"), padding: "x".repeat(300 * 1024) });

    expect(await listDemoPacks(root)).toEqual([]);
  });

  it("excludes solution packs from the sandbox demo-pack picker", async () => {
    pack("real-tenant-pack", {
      ...goodManifest("real-tenant-pack"),
      mode: "solution",
      personas: [],
    });
    pack("sandbox-pack", goodManifest("sandbox-pack"));

    expect((await listDemoPacks(root)).map((p) => p.id)).toEqual([
      "sandbox-pack",
    ]);
  });
});

describe("findDemoPack", () => {
  it("finds a listed pack and returns null for anything else, including a path-shaped id", async () => {
    pack("housekeeping", goodManifest("housekeeping"));

    expect((await findDemoPack("housekeeping", root))?.title).toBe(
      "Title of housekeeping",
    );
    expect(await findDemoPack("missing", root)).toBeNull();
    expect(await findDemoPack("../housekeeping", root)).toBeNull();
    expect(await findDemoPack("housekeeping/../housekeeping", root)).toBeNull();
    expect(await findDemoPack("", root)).toBeNull();
  });
});
