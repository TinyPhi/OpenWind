import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseContainers,
  planReset,
  type ResetInput,
} from "./dev-reset-plan.js";

const compose = (checkout: string, name = "zitadel-123"): string =>
  [
    `name: ${name}`,
    "services:",
    "  ow-zita-setup:",
    "    volumes:",
    `      - ${checkout}/scripts/gen-pat.mjs:/app/scripts/gen-pat.mjs:ro`,
    "",
  ].join("\n");

const input = (over: Partial<ResetInput> = {}): ResetInput => ({
  checkoutDir: "/work/OpenWind",
  zitadelDir: "/work/zitadel",
  zitadelCompose: compose("/work/OpenWind"),
  composeName: "openwind",
  containers: [],
  ...over,
});

const OWN = { project: "openwind-123", workingDir: "/work/OpenWind" };
const OWN_ZITADEL = { project: "zitadel-123", workingDir: "/work/zitadel" };

describe("planReset: what it wipes", () => {
  it("the two projects setup created, although Compose alone would pick the shared name", () => {
    assert.deepEqual(planReset(input({ containers: [OWN, OWN_ZITADEL] })), {
      openwind: "openwind-123",
      zitadel: "zitadel-123",
    });
  });

  it("the same two when their containers are already gone", () => {
    assert.equal(planReset(input()).openwind, "openwind-123");
  });

  it("never the OpenWind name for Zitadel, when the name setup printed is exported", () => {
    assert.deepEqual(planReset(input({ composeName: "openwind-123" })), {
      openwind: "openwind-123",
      zitadel: "zitadel-123",
    });
  });

  it("knows a Windows path in its Windows, Git Bash and WSL spellings", () => {
    for (const written of ["D:/Work/OpenWind", "/d/Work/OpenWind"]) {
      const plan = planReset(
        input({
          checkoutDir: "D:\\Work\\OpenWind",
          zitadelDir: "D:\\Work\\zitadel",
          // Windows PowerShell writes the file with a byte-order mark and CRLF.
          zitadelCompose: `\uFEFF${compose(written).replace(/\n/g, "\r\n")}`,
          containers: [
            { project: "openwind-123", workingDir: "/mnt/d/Work/OpenWind" },
          ],
        }),
      );
      assert.equal(plan.openwind, "openwind-123", written);
    }
  });
});

describe("planReset: what it refuses", () => {
  const refused = (over: Partial<ResetInput>, pattern: RegExp): void => {
    assert.throws(
      () => planReset(input(over)),
      (error: Error) => {
        assert.match(error.message, pattern);
        assert.match(error.message, /Nothing was deleted/);
        return true;
      },
    );
  };

  it("a Zitadel folder that another checkout set up last", () => {
    refused(
      { zitadelCompose: compose("/work/OpenWind-two") },
      /written by the checkout in \/work\/OpenWind-two/,
    );
  });

  it("a Zitadel folder that is missing or was not written by setup", () => {
    refused({ zitadelCompose: null }, /does not exist/);
    refused(
      { zitadelCompose: "name: zitadel-123\n" },
      /written by something else/,
    );
  });

  it("a Zitadel project name that is not unique to one checkout", () => {
    refused(
      { zitadelCompose: compose("/work/OpenWind", "zitadel") },
      /project name "zitadel"/,
    );
  });

  it("an exported name that setup did not derive for this checkout, even when its containers use it", () => {
    // Setup keeps an exported name, so this checkout can be running on another one's volumes.
    for (const project of ["openwind-999", "staging"]) {
      const containers = [{ project, workingDir: "/work/OpenWind" }];
      refused(
        { composeName: project, containers },
        /own name for this checkout is "openwind-123"/,
      );
      refused({ composeName: project }, /COMPOSE_PROJECT_NAME is/);
    }
  });

  it("a project that also has another folder's containers", () => {
    refused(
      { containers: [{ project: "openwind-123", workingDir: "/other" }] },
      /started from \/other/,
    );
    refused(
      { containers: [{ project: "zitadel-123", workingDir: "/other" }] },
      /started from \/other/,
    );
  });

  it("this checkout running under the shared name, which other checkouts may use too", () => {
    refused(
      { containers: [{ project: "openwind", workingDir: "/work/OpenWind" }] },
      /containers in the project "openwind"/,
    );
  });
});

describe("parseContainers", () => {
  it("reads one container per line and keeps one without a folder", () => {
    assert.deepEqual(parseContainers("a\t/x y\r\nb\t\n\n"), [
      { project: "a", workingDir: "/x y" },
      { project: "b", workingDir: "" },
    ]);
  });
});
