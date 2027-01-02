/** Runs the admin UI's docker-entrypoint.sh, with the output folder and the file server replaced. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../apps/admin-ui/docker-entrypoint.sh",
);
const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "admin-ui-entrypoint-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function config(env: Record<string, string>): unknown {
  const script = readFileSync(SCRIPT, "utf8")
    .replaceAll("\r\n", "\n")
    .replace("/app/dist/env.js", `${dir.replaceAll("\\", "/")}/env.js`)
    .replace(/^exec serve .*$/m, "echo served");
  const { ZITADEL_URL: _url, APP_URL: _app, ...rest } = process.env;
  const run = spawnSync("sh", ["-c", script], {
    encoding: "utf8",
    env: { ...rest, ...env },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "served");
  const window: { __CONFIG__?: unknown } = {};
  runInNewContext(readFileSync(join(dir, "env.js"), "utf8"), { window });
  // Out of the other context, so deepEqual compares values only.
  return JSON.parse(JSON.stringify(window.__CONFIG__));
}

describe("the admin UI entrypoint", { skip: !hasSh }, () => {
  it("writes the settings, and empty text for the ones that are not set", () => {
    assert.deepEqual(
      config({
        ZITADEL_URL: "https://login.example.com",
        ZITADEL_ISSUER: "http://localhost:8080",
        ZITADEL_OIDC_CLIENT_ID: "web",
        APP_URL: "https://openwind.example.com",
      }),
      {
        ZITADEL_ISSUER: "https://login.example.com",
        ZITADEL_OIDC_CLIENT_ID: "web",
        API_URL: "https://openwind.example.com/api",
        IDLE_LOGOUT_ENABLED: "",
        IDLE_LOGOUT_TIMEOUT_MINUTES: "",
      },
    );
  });

  it("uses ZITADEL_ISSUER without ZITADEL_URL", () => {
    const written = config({ ZITADEL_ISSUER: "https://issuer.example.com" });
    assert.equal(
      (written as { ZITADEL_ISSUER: string }).ZITADEL_ISSUER,
      "https://issuer.example.com",
    );
  });

  it("keeps a value with quotes as text", () => {
    const value = '15", x: alert(1), y: "\\';
    const written = config({ VITE_IDLE_LOGOUT_TIMEOUT_MINUTES: value });
    assert.equal(
      (written as { IDLE_LOGOUT_TIMEOUT_MINUTES: string })
        .IDLE_LOGOUT_TIMEOUT_MINUTES,
      value,
    );
  });
});
