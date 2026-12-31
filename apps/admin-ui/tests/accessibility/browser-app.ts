import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { build, preview } from "vite";
import { mockApiResponse, USER_ID } from "./mock-api.js";

const ROOT = join(import.meta.dirname, "../..");
const ISSUER = "http://identity.invalid";
const CLIENT_ID = "a11y-check";

export type Theme = "light" | "dark";

export interface BrowserApp {
  open: (
    path: string,
    options: { theme: Theme; signedIn: boolean },
  ) => Promise<{ page: Page; pageErrors: string[] }>;
  close: () => Promise<void>;
}

/** Starts the Chrome or Edge already on the machine; nothing is downloaded. Null when there is neither. */
export async function launchInstalledBrowser(): Promise<Browser | null> {
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await chromium.launch({ channel });
    } catch {
      // Not installed: try the next one.
    }
  }
  return null;
}

/** Builds the admin UI, serves it, and opens its pages with a signed-in admin and mocked API answers. */
export async function startBrowserApp(browser: Browser): Promise<BrowserApp> {
  const outDir = await mkdtemp(join(tmpdir(), "openwind-a11y-"));
  await build({
    root: ROOT,
    logLevel: "error",
    build: { outDir, emptyOutDir: true },
  });
  const server = await preview({
    root: ROOT,
    logLevel: "error",
    build: { outDir },
    preview: { host: "127.0.0.1", port: 0 },
  });
  const origin = new URL(server.resolvedUrls?.local[0] ?? "").origin;

  return {
    open: async (path, { theme, signedIn }) => {
      // A context per page: theme and session live in localStorage, which pages of one context share.
      const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        locale: "en-US",
        reducedMotion: "reduce",
      });
      // Only this server is reachable; everything else is refused unless a later route answers it.
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      await context.route("**/env.js", (route) =>
        route.fulfill({
          contentType: "application/javascript",
          body: `window.__CONFIG__ = ${JSON.stringify({ ZITADEL_ISSUER: ISSUER, ZITADEL_OIDC_CLIENT_ID: CLIENT_ID })};`,
        }),
      );
      await context.route(`${origin}/api/**`, (route) =>
        route.fulfill({
          json: mockApiResponse(
            new URL(route.request().url()).pathname.replace(/^\/api/, ""),
          ),
        }),
      );
      const user = {
        access_token: "a11y-check",
        token_type: "Bearer",
        expires_at: Math.floor(Date.now() / 1000) + 36_000,
        profile: {
          sub: USER_ID,
          name: "Asha Rao",
          email: "asha@example.com",
          "urn:zitadel:iam:org:project:roles": { admin: {} },
        },
      };
      const storage: Array<[string, string]> = [
        ["ow_theme", theme],
        // The sign-in page keeps its own copy under this name.
        ["ow-theme", theme],
      ];
      if (signedIn) {
        storage.push([
          `oidc.user:${ISSUER}:${CLIENT_ID}`,
          JSON.stringify(user),
        ]);
      }
      await context.addInitScript((entries) => {
        for (const [key, value] of entries) localStorage.setItem(key, value);
      }, storage);

      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(origin + path);
      return { page, pageErrors };
    },
    close: async () => {
      await server.close();
      await rm(outDir, { recursive: true, force: true });
    },
  };
}
