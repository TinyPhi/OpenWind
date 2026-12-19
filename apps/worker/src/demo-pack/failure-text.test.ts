import { describe, expect, it } from "vitest";
import { PackLoadError } from "./loader.js";
import { describePackLoadError } from "./failure-text.js";

describe("describePackLoadError", () => {
  it("names the pack-relative file, the path inside it and the problem", () => {
    const err = new PackLoadError([
      { file: "pack.json", path: "version", message: "must be at least 1" },
    ]);

    expect(describePackLoadError(err, "my-pack")).toBe(
      "pack.json › version: must be at least 1",
    );
  });

  it("never shows an absolute path: a missing pack folder is named by the pack id", () => {
    const err = new PackLoadError([
      {
        file: "/app/demo-packs/my-pack",
        path: "(directory)",
        message: "pack directory does not exist",
      },
    ]);

    const text = describePackLoadError(err, "my-pack");

    expect(text).toBe("my-pack › (directory): pack directory does not exist");
    expect(text).not.toContain("/app");
  });

  it("is bounded, so a long quoted slice of a damaged file cannot fill the progress screen", () => {
    const err = new PackLoadError([
      {
        file: "data/030_requests.json",
        path: "(json)",
        message: "x".repeat(5000),
      },
    ]);

    expect(describePackLoadError(err, "my-pack").length).toBe(200);
  });

  it("copes with no issues at all", () => {
    expect(describePackLoadError(new PackLoadError([]), "my-pack")).toBe(
      "the pack is invalid",
    );
  });
});
