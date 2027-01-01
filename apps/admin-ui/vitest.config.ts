import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Node 25+ defines its own global localStorage, which is undefined without --localstorage-file and
// shadows jsdom's, so code reading localStorage throws (#1189, #758). CI runs Node 22, which does not
// know the flag and exits on it, so it is passed only where it exists.
const NODE_MAJOR = Number(process.versions.node.split(".")[0]);

export default defineConfig({
  plugins: [react()],
  test: {
    execArgv: NODE_MAJOR >= 25 ? ["--no-webstorage"] : [],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "jsdom",
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
        },
      },
      {
        // Each file drives a real browser, so they run one at a time after the unit tests:
        // side by side they slow each other into timeouts.
        extends: true,
        test: {
          name: "browser",
          environment: "node",
          include: ["tests/**/*.browser.test.ts"],
          globalSetup: ["tests/accessibility/build-app.ts"],
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
    // Vitest stubs every stylesheet as empty. index.css is read as text by the 44px touch-target test
    // (line-items-editor.test.tsx), so it alone is let through as `?inline`.
    css: { include: [/index\.css(\?inline)?$/] },
    // #873: under the full parallel `pnpm test` (about 40 packages at once) individual admin-ui
    // tests intermittently hit vitest's 5000ms default and fail with "Test timed out", then pass
    // when the suite runs alone. The slowest test takes about 0.55s unloaded, so a failure at 5s
    // means a ~10x slowdown from machine contention, not a slow test. 15s keeps a real hang
    // failing while leaving ~30x headroom.
    testTimeout: 15_000,
  },
});
