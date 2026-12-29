import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ensureNovuWorkflow, novuSettings } from "./novu-workflow.js";

const settings = {
  apiUrl: "https://novu.example.com",
  apiKey: "made-up",
  workflowId: "openwind-notification",
};

function fakeNovu(...statuses: number[]) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const fetchFn = async (url: unknown, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(url),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return new Response("{}", { status: statuses[calls.length - 1] ?? 500 });
  };
  return { calls, fetchFn };
}

describe("the Novu workflow for notification e-mail", () => {
  it("creates it when it is missing, with every field the sender fills", async () => {
    const { calls, fetchFn } = fakeNovu(404, 201);
    assert.equal(await ensureNovuWorkflow(settings, fetchFn), "created");
    assert.equal(calls[1]?.method, "POST");
    const body = JSON.stringify(calls[1]?.body);
    for (const field of ["subject", "title", "body", "link"]) {
      assert.ok(body.includes(`{{payload.${field}}}`), field);
    }
  });

  it("shows the button only with a link, and lets nobody switch the e-mail off", async () => {
    const { calls, fetchFn } = fakeNovu(404, 201);
    await ensureNovuWorkflow(settings, fetchFn);
    const body = calls[1]?.body as {
      steps: Array<{ controlValues: { body: string } }>;
      preferences: { workflow: { all: { readOnly: boolean } } };
    };
    assert.match(
      body.steps[0]?.controlValues.body ?? "",
      /\{% if payload\.link != "" %\}<a [^>]*>[^<]*<\/a>\{% endif %\}/,
    );
    assert.equal(body.preferences.workflow.all.readOnly, true);
  });

  it("does not repeat the key when it is not a legal header value", async () => {
    const apiKey = "made\nup";
    await assert.rejects(
      ensureNovuWorkflow({ ...settings, apiKey }, fetch),
      (e: Error) => !e.message.includes("made"),
    );
  });

  it("changes nothing when it exists", async () => {
    const { calls, fetchFn } = fakeNovu(200);
    assert.equal(await ensureNovuWorkflow(settings, fetchFn), "exists");
    assert.equal(calls.length, 1);
  });

  it("creates nothing when the lookup is refused, and keeps the key out of the error", async () => {
    const { calls, fetchFn } = fakeNovu(401);
    await assert.rejects(ensureNovuWorkflow(settings, fetchFn), (e: Error) => {
      assert.match(e.message, /401/);
      return !e.message.includes("made-up");
    });
    assert.equal(calls.length, 1);
  });

  it("needs the address and the key", () => {
    assert.throws(() => novuSettings({ NOVU_API_KEY: "x" }), /NOVU_API_URL/);
    assert.equal(
      novuSettings({ NOVU_API_URL: "https://n.example/", NOVU_API_KEY: "x" })
        .apiUrl,
      "https://n.example",
    );
  });
});
