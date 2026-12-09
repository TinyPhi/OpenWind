import { describe, expect, it } from "vitest";
import { historyStartsAfterRecord } from "./history-consistency.js";

const HOUR = 60 * 60 * 1000;
const at = (offsetMs: number): string =>
  new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + offsetMs).toISOString();

describe("historyStartsAfterRecord", () => {
  it("is false for a normal record, whose first event is written with the record", () => {
    expect(
      historyStartsAfterRecord(at(0), [
        { triggeredAt: at(2_000) },
        { triggeredAt: at(3 * HOUR) },
      ]),
    ).toBe(false);
  });

  it("is true when the first step is days after the record's own created date (sample data)", () => {
    expect(
      historyStartsAfterRecord(at(-5 * 24 * HOUR), [
        { triggeredAt: at(0) },
        { triggeredAt: at(1_000) },
      ]),
    ).toBe(true);
  });

  it("looks at the earliest event, whatever order they arrive in", () => {
    expect(
      historyStartsAfterRecord(at(0), [
        { triggeredAt: at(10 * HOUR) },
        { triggeredAt: at(1_000) },
      ]),
    ).toBe(false);
  });

  it("tolerates up to an hour of difference", () => {
    expect(
      historyStartsAfterRecord(at(0), [{ triggeredAt: at(HOUR - 1) }]),
    ).toBe(false);
    expect(
      historyStartsAfterRecord(at(0), [{ triggeredAt: at(HOUR + 1) }]),
    ).toBe(true);
  });

  it("is false when there is nothing to compare or a date cannot be read", () => {
    expect(historyStartsAfterRecord(at(0), [])).toBe(false);
    expect(
      historyStartsAfterRecord("not a date", [{ triggeredAt: at(0) }]),
    ).toBe(false);
    expect(historyStartsAfterRecord(at(0), [{ triggeredAt: "nonsense" }])).toBe(
      false,
    );
  });
});
