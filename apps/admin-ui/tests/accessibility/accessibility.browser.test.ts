import AxeBuilder from "@axe-core/playwright";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  launchInstalledBrowser,
  startBrowserApp,
  type BrowserApp,
  type Theme,
} from "./browser-app.js";
import {
  KNOWN_CONTRAST_FINDINGS,
  type ContrastFinding,
} from "./known-findings.js";
import { TICKET_ID } from "./mock-api.js";

/**
 * Runs axe-core on the main screens in a real browser (#1743), because jsdom has no layout or colours. The rules are
 * WCAG 2.0 to 2.2, levels A and AA. axe finds only part of all accessibility problems: a clean run is not a
 * statement of conformance.
 */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const THEMES: Theme[] = ["light", "dark"];

interface Screen {
  name: string;
  path: string;
  /** Shown only once the screen has its data, so an error or loading page is never what gets checked. */
  ready: (page: Page) => Promise<void>;
  signedIn?: boolean;
}

const seesText =
  (text: string) =>
  (page: Page): Promise<void> =>
    page.getByText(text).first().waitFor();

const SCREENS: Screen[] = [
  {
    name: "sign-in",
    path: "/login",
    signedIn: false,
    ready: (page) => page.locator(".lp-security").waitFor(),
  },
  {
    name: "dashboard",
    path: "/dashboard",
    ready: seesText("Printer does not start"),
  },
  { name: "overview", path: "/overview", ready: seesText("Asha Rao") },
  { name: "records", path: "/records", ready: seesText("Helpdesk") },
  {
    name: "ticket board",
    path: "/workflows/helpdesk/records",
    ready: seesText("Printer does not start"),
  },
  {
    name: "new ticket",
    path: "/records/ticket/new",
    ready: (page) => page.getByLabel("Title").waitFor(),
  },
  {
    name: "new ticket, other fields",
    path: "/records/ticket/new",
    ready: async (page) => {
      await page.getByRole("button", { name: "Other", exact: true }).click();
      await page.getByLabel("Quantity").waitFor();
    },
  },
  {
    name: "ticket",
    path: `/records/ticket/${TICKET_ID}`,
    ready: seesText("I will look at it today."),
  },
  { name: "users", path: "/users", ready: seesText("ben@example.com") },
  {
    name: "settings",
    path: "/settings",
    ready: (page) => page.getByRole("tab").first().waitFor(),
  },
];

const browser = await launchInstalledBrowser();

it.runIf(process.env["CI"])("finds a browser on the CI machine", () => {
  expect(
    browser,
    "Chrome or Edge must be installed, or the screens go unchecked",
  ).not.toBeNull();
});

describe.skipIf(browser === null)(
  "main screens have no serious accessibility problem",
  () => {
    let app: BrowserApp;
    const matchedKnown = new Set<string>();

    beforeAll(async () => {
      if (browser) app = await startBrowserApp(browser);
    }, 180_000);

    afterAll(async () => {
      // The browser first: the server waits for its open connections.
      await browser?.close();
      await app?.close();
    }, 60_000);

    const cases = SCREENS.flatMap((screen) =>
      THEMES.map((theme) => ({ screen, theme })),
    );

    it.concurrent.each(cases)(
      "$screen.name ($theme)",
      async ({ screen, theme }) => {
        const { page, pageErrors } = await app.open(screen.path, {
          theme,
          signedIn: screen.signedIn ?? true,
        });
        await screen.ready(page);
        expect(await page.locator("html").getAttribute("data-theme")).toBe(
          theme,
        );

        const { violations } = await new AxeBuilder({ page })
          .withTags(WCAG_TAGS)
          .analyze();
        const unexpected: string[] = [];
        for (const { id, impact, nodes } of violations) {
          if (impact !== "serious" && impact !== "critical") continue;
          for (const node of nodes) {
            const target = node.target.join(" ");
            const data = node.any[0]?.data as
              | { fgColor?: string; bgColor?: string }
              | null
              | undefined;
            const finding: ContrastFinding = {
              target,
              foreground: data?.fgColor ?? "",
              background: data?.bgColor ?? "",
            };
            const known =
              id === "color-contrast"
                ? KNOWN_CONTRAST_FINDINGS.find((entry) =>
                    entry.matches(finding),
                  )
                : undefined;
            if (known) matchedKnown.add(known.name);
            else
              unexpected.push(
                `${impact} ${id}: ${target} (${node.any[0]?.message ?? node.html})`,
              );
          }
        }
        await page.context().close();

        expect(unexpected).toEqual([]);
        expect(pageErrors).toEqual([]);
      },
      60_000,
    );

    it("lists no known finding that is already fixed", () => {
      expect([...matchedKnown].sort()).toEqual(
        KNOWN_CONTRAST_FINDINGS.map(({ name }) => name).sort(),
      );
    });
  },
);
