import { describe, expect, it } from "vitest";
import { installedModuleSlugs } from "./installed-modules.js";

describe("installedModuleSlugs (#1547)", () => {
  it("keeps the module slugs, in order", () => {
    expect(
      installedModuleSlugs({ installed_modules: ["vendor-approval", "crm"] }),
    ).toEqual(["vendor-approval", "crm"]);
  });

  it("leaves out everything that is not a module slug", () => {
    expect(
      installedModuleSlugs({
        installed_modules: [5, null, true, { slug: "x" }, ["crm"], "", "C R M"],
      }),
    ).toEqual([]);
  });

  it.each([undefined, null, "crm", { crm: true }])(
    "reads %j, which is not a list, as no modules",
    (list) => {
      expect(installedModuleSlugs({ installed_modules: list })).toEqual([]);
    },
  );
});
