import { describe, it, expect } from "vitest";
import { encodeCursor, decodeCursor } from "./pagination.js";

const WHEN = new Date("2026-01-01T12:00:00.123Z");
const ID = "11111111-1111-4111-8111-111111111111";

describe("cursor encoding", () => {
  it("keeps an ascending cursor byte-identical to one issued before ordering existed", () => {
    const legacy = Buffer.from(
      JSON.stringify({ createdAt: WHEN.toISOString(), id: ID }),
    ).toString("base64url");
    expect(encodeCursor(WHEN, ID)).toBe(legacy);
    expect(encodeCursor(WHEN, ID, "asc")).toBe(legacy);
  });

  it("decodes a legacy cursor as ascending", () => {
    const decoded = decodeCursor(encodeCursor(WHEN, ID));
    expect(decoded).toEqual({ createdAt: WHEN, id: ID, order: "asc" });
  });

  it("round-trips a descending cursor and marks its order", () => {
    const decoded = decodeCursor(encodeCursor(WHEN, ID, "desc"));
    expect(decoded).toEqual({ createdAt: WHEN, id: ID, order: "desc" });
  });

  it("treats any other order value as ascending, never as an unknown direction", () => {
    const forged = Buffer.from(
      JSON.stringify({ createdAt: WHEN.toISOString(), id: ID, order: "up" }),
    ).toString("base64url");
    expect(decodeCursor(forged)?.order).toBe("asc");
  });

  it("returns null for a cursor that is not valid", () => {
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(
      decodeCursor(
        Buffer.from(JSON.stringify({ id: ID })).toString("base64url"),
      ),
    ).toBeNull();
    expect(
      decodeCursor(
        Buffer.from(
          JSON.stringify({ createdAt: WHEN.toISOString(), id: "not-a-uuid" }),
        ).toString("base64url"),
      ),
    ).toBeNull();
    expect(
      decodeCursor(
        Buffer.from(
          JSON.stringify({
            createdAt: "-271821-04-20T00:00:00.000Z",
            id: ID,
          }),
        ).toString("base64url"),
      ),
    ).toBeNull();
  });
});
