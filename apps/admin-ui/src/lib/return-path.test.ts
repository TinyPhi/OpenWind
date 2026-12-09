import { describe, it, expect, beforeEach } from "vitest";
import {
  isSafeReturnPath,
  saveReturnPath,
  takeReturnPath,
} from "./return-path.js";

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("isSafeReturnPath", () => {
  it.each([
    "/records/ticket/e60c8865-f9ad-4b42-9582-baba969eb37d",
    "/dashboard",
    "/records/ticket?tab=open#top",
  ])("accepts a page on this site: %s", (path) => {
    expect(isSafeReturnPath(path)).toBe(true);
  });

  it.each([
    "https://evil.example/records",
    "//evil.example/records",
    "/\\evil.example",
    "javascript:alert(1)",
    "records/ticket/1",
    "/records/\nticket",
    "/login",
    "/login?next=/x",
    "/auth/callback",
  ])("refuses %s", (path) => {
    expect(isSafeReturnPath(path)).toBe(false);
  });
});

describe("saveReturnPath / takeReturnPath", () => {
  it("returns the saved page once, then forgets it", () => {
    saveReturnPath("/records/ticket/abc");
    expect(takeReturnPath()).toBe("/records/ticket/abc");
    expect(takeReturnPath()).toBeNull();
  });

  it("does not save an unsafe path", () => {
    saveReturnPath("//evil.example");
    expect(takeReturnPath()).toBeNull();
  });

  it("ignores an unsafe value placed in storage by something else", () => {
    window.sessionStorage.setItem(
      "openwind.returnPath",
      "https://evil.example",
    );
    expect(takeReturnPath()).toBeNull();
  });
});
