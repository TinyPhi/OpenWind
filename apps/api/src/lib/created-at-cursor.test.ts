import { describe, it, expect } from "vitest";
import {
  formatCreatedAtCursor,
  parseCreatedAtCursor,
} from "./created-at-cursor.js";

const ID = "11111111-1111-4111-8111-111111111111";

describe("parseCreatedAtCursor", () => {
  it("keeps the microseconds of a cursor it formatted", () => {
    const cursor = { createdAt: "2026-01-02T03:04:05.123456Z", id: ID };
    expect(parseCreatedAtCursor(formatCreatedAtCursor(cursor))).toEqual(cursor);
  });

  it("still reads a cursor with milliseconds", () => {
    expect(parseCreatedAtCursor(`2026-01-02T03:04:05.123Z_${ID}`)).toEqual({
      createdAt: "2026-01-02T03:04:05.123Z",
      id: ID,
    });
  });

  it.each([
    undefined,
    "",
    "nonsense",
    `yesterday_${ID}`,
    `2026-02-30T03:04:05.123456Z_${ID}`,
    `2026-13-01T03:04:05.123456Z_${ID}`,
    "2026-01-02T03:04:05.123456Z_",
    "2026-01-02T03:04:05.123456Z_not-an-id",
  ])("answers null for %j", (cursor) => {
    expect(parseCreatedAtCursor(cursor)).toBeNull();
  });
});
