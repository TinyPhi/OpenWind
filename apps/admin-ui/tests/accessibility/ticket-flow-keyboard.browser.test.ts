import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  launchInstalledBrowser,
  startBrowserApp,
  type BrowserApp,
} from "./browser-app.js";
import { TICKET_ID } from "./mock-api.js";

/** The main ticket flow without a mouse (#1743): find a ticket, create one, move it on, comment. */
const browser = await launchInstalledBrowser();
const MAX_TAB_STOPS = 60;

/** The name of the focused element: its own label, the <label> that points to it, or its text. */
function focusedName(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) return "";
    const label = element.id
      ? document.querySelector(`label[for="${element.id}"]`)?.textContent
      : null;
    return element.getAttribute("aria-label") ?? label ?? element.innerText;
  });
}

/** Presses Tab until the element whose name contains `name` has the focus. */
async function tabTo(page: Page, name: string): Promise<void> {
  const passed: string[] = [];
  for (let i = 0; i < MAX_TAB_STOPS; i++) {
    await page.keyboard.press("Tab");
    const focused = await focusedName(page);
    if (focused.includes(name)) return;
    passed.push(focused.trim().slice(0, 30));
  }
  throw new Error(
    `Tab never reached "${name}". It went through: ${passed.join(" | ")}`,
  );
}

/** Passes once the focused element shows an outline, or the 3px ring the shared Button draws instead of one. */
async function expectVisibleFocus(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      if (!document.activeElement) return false;
      const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(
        document.activeElement,
      );
      return (
        (outlineStyle !== "none" && outlineWidth !== "0px") ||
        boxShadow.includes("0px 0px 0px 3px")
      );
    },
    undefined,
    { timeout: 5_000 },
  );
}

describe.skipIf(browser === null)(
  "main ticket flow with the keyboard only",
  () => {
    let app: BrowserApp;

    beforeAll(async () => {
      if (browser) app = await startBrowserApp(browser, inject("builtApp"));
    }, 60_000);

    afterAll(async () => {
      // The browser first: the server waits for its open connections.
      await browser?.close();
      await app?.close();
    }, 60_000);

    it.concurrent.each(["/dashboard", "/workflows/helpdesk/records"])(
      "opens a ticket from %s",
      async (path) => {
        const { page } = await app.open(path, {
          theme: "light",
          signedIn: true,
        });
        await page.getByText("Printer does not start").first().waitFor();

        await tabTo(page, "Printer does not start");
        await expectVisibleFocus(page);
        await page.keyboard.press("Enter");

        await page.waitForURL(`**/records/*/${TICKET_ID}`);
        await page.context().close();
      },
      60_000,
    );

    it.concurrent(
      "creates a ticket and assigns it",
      async () => {
        const { page } = await app.open("/records/ticket/new", {
          theme: "light",
          signedIn: true,
        });
        await page.getByLabel("Title").waitFor();

        await tabTo(page, "Title");
        await page.keyboard.type("Screen flickers");
        await tabTo(page, "Unassigned");
        await page.keyboard.press("Enter");
        await page.getByPlaceholder("Search by name or username").waitFor();
        await page.keyboard.type("Ben");
        await tabTo(page, "Ben Cole");
        await page.keyboard.press("Enter");
        expect(await focusedName(page)).toContain("Ben Cole");

        await tabTo(page, "Due Date");
        // Month, day and year boxes, then the time boxes; Tab moves out of the year.
        await page.keyboard.type("01022030");
        await page.keyboard.press("Tab");
        await page.keyboard.type("0900AM");
        await tabTo(page, "Remark");
        await page.keyboard.type("Reported by phone");

        await tabTo(page, "Create Ticket");
        await expectVisibleFocus(page);
        const sent = page.waitForRequest(
          (request) =>
            request.method() === "POST" &&
            request.url().endsWith("/api/entities"),
        );
        await page.keyboard.press("Enter");

        expect((await sent).postDataJSON()).toMatchObject({
          assignedTo: "user-ben",
          fields: { title: "Screen flickers" },
        });
        await page.context().close();
      },
      60_000,
    );

    it.concurrent(
      "closes a list on Escape and when Tab moves past it",
      async () => {
        const { page } = await app.open("/records/ticket/new", {
          theme: "light",
          signedIn: true,
        });
        await page.getByLabel("Title").waitFor();
        const people = page.getByPlaceholder("Search by name or username");
        const critical = page.getByRole("button", { name: "Critical" });

        await tabTo(page, "Unassigned");
        await page.keyboard.press("Enter");
        await people.waitFor();
        await page.waitForFunction(
          () => document.activeElement?.tagName === "INPUT",
        );
        await page.keyboard.press("Escape");
        await people.waitFor({ state: "hidden" });
        expect(await focusedName(page)).toContain("Unassigned");

        await page.keyboard.press("Enter");
        await people.waitFor();
        await tabTo(page, "Due Date");
        await people.waitFor({ state: "hidden" });

        await tabTo(page, "Medium");
        await page.keyboard.press("Enter");
        await critical.waitFor();
        await page.keyboard.press("Escape");
        await critical.waitFor({ state: "hidden" });
        expect(await focusedName(page)).toContain("Medium");

        await page.keyboard.press("Enter");
        await critical.waitFor();
        await tabTo(page, "Remark");
        await critical.waitFor({ state: "hidden" });
        await page.context().close();
      },
      60_000,
    );

    it.concurrent(
      "closes the assignee list of a ticket on Escape and when Tab moves past it",
      async () => {
        const { page } = await app.open(`/records/ticket/${TICKET_ID}`, {
          theme: "light",
          signedIn: true,
        });
        await page.getByText("I will look at it today.").waitFor();
        const list = page.locator(".asgn-menu");

        await tabTo(page, "High");
        await tabTo(page, "Asha Rao");
        await page.keyboard.press("Enter");
        await list.waitFor();
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        expect(await focusedName(page)).toContain("Asha Rao");

        await page.keyboard.press("Enter");
        await list.waitFor();
        await tabTo(page, "Add tag");
        await list.waitFor({ state: "hidden" });
        await page.context().close();
      },
      60_000,
    );

    it.concurrent(
      "moves a ticket to its next step and comments on it",
      async () => {
        const { page } = await app.open(`/records/ticket/${TICKET_ID}`, {
          theme: "light",
          signedIn: true,
        });
        const comment = page.getByText("I will look at it today.");
        await comment.waitFor();
        const shownBefore = await comment.elementHandle();

        await tabTo(page, "Start work");
        await expectVisibleFocus(page);
        const moved = page.waitForRequest(
          (request) =>
            request.method() === "POST" &&
            request.url().endsWith(`/${TICKET_ID}/transitions`),
        );
        await page.keyboard.press("Enter");
        expect((await moved).postDataJSON()).toMatchObject({
          transitionId: "t1",
        });
        // The page loads again after a step, which moves the focus back to the top.
        await page.waitForFunction((el) => !el?.isConnected, shownBefore);
        await comment.waitFor();

        await tabTo(page, "Reply");
        await page.keyboard.press("Tab");
        await page.keyboard.type("On my way");
        const commented = page.waitForRequest((request) =>
          request.url().endsWith(`/${TICKET_ID}/comments`),
        );
        await page.keyboard.press("Control+Enter");
        expect((await commented).postDataJSON()).toMatchObject({
          text: "On my way",
        });
        await page.context().close();
      },
      60_000,
    );
  },
);
