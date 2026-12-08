import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

function read(rel: string): string {
  return readFileSync(join(here, rel), "utf8");
}

function importSpecifiers(source: string): string[] {
  return [...source.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)].map(
    (m) => m[1] as string,
  );
}

describe("@platform/scheduler/rules-below-floor.js subpath (#1208)", () => {
  it("is exported, so scripts/list-rules-below-floor.ts can import it", () => {
    const pkg = JSON.parse(read("../package.json")) as {
      exports: Record<string, string>;
    };
    expect(pkg.exports["./rules-below-floor.js"]).toBe(
      "./dist/rules-below-floor.js",
    );
    expect(pkg.exports["."]).toBe("./dist/index.js");
  });

  it("reaches no workspace package, so importing it does not parse the app env", () => {
    // The package index pulls in @platform/config, which parses every app env var at import.
    // The operator script needs only DATABASE_URL, so its import chain must stay free of it.
    const chain = ["rules-below-floor.ts", "cron.ts"];
    for (const file of chain) {
      const specs = importSpecifiers(read(file));
      expect(
        specs.filter((s) => s.startsWith("@platform/")),
        file,
      ).toEqual([]);
      for (const s of specs.filter((s) => s.startsWith("./"))) {
        expect(chain, `${file} imports ${s}`).toContain(
          s.replace("./", "").replace(/\.js$/, ".ts"),
        );
      }
    }
  });

  it("does not pull postgres into the library", () => {
    const pkg = JSON.parse(read("../package.json")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies).not.toHaveProperty("postgres");
  });
});
