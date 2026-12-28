import { describe, expect, it } from "vitest";
import { readsEnvFile } from "./env-file.js";

describe("readsEnvFile", () => {
  it("reads it in development and test", () => {
    expect(readsEnvFile({})).toBe(true);
    expect(readsEnvFile({ NODE_ENV: "test" })).toBe(true);
  });

  it("does not read it in production or when the runner turns it off", () => {
    expect(readsEnvFile({ NODE_ENV: "production" })).toBe(false);
    expect(readsEnvFile({ OPENWIND_NO_ENV_FILE: "1" })).toBe(false);
  });
});
