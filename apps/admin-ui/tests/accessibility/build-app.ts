import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import type { TestProject } from "vitest/node";
import { launchInstalledBrowser, ROOT } from "./browser-app.js";

declare module "vitest" {
  interface ProvidedContext {
    /** The folder with the built admin UI. Empty when there is no browser to open it in. */
    builtApp: string;
  }
}

/** Builds the admin UI once for all browser tests, and removes the build after the last one. */
export default async function setup(
  project: TestProject,
): Promise<(() => Promise<void>) | undefined> {
  const browser = await launchInstalledBrowser();
  if (browser === null) {
    project.provide("builtApp", "");
    return undefined;
  }
  await browser.close();

  const outDir = await mkdtemp(join(tmpdir(), "openwind-a11y-"));
  await build({
    root: ROOT,
    logLevel: "error",
    build: { outDir, emptyOutDir: true },
  });
  project.provide("builtApp", outDir);
  return () => rm(outDir, { recursive: true, force: true });
}
