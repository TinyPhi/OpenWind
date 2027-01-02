import { describe, it, expect } from "vitest";
import pino from "pino";
import { loggerOptions } from "./index.js";

/** The shape drizzle-orm throws: the values are in the message, the stack and a field. */
function queryError(values: string[], cause?: Error): Error {
  const err = new Error(
    `Failed query: insert into teams values ($1)\nparams: ${values.join(",")}`,
    cause ? { cause } : {},
  );
  return Object.assign(err, {
    query: "insert into teams values ($1)",
    params: values,
  });
}

function postgresError(): Error {
  return Object.assign(
    new Error('duplicate key value violates unique constraint "teams_name"'),
    {
      code: "23505",
      detail: "Key (name)=(Asha Rao) already exists.",
      constraint_name: "teams_name",
    },
  );
}

interface Line {
  err?: Record<string, unknown>;
  error?: Record<string, unknown>;
}

function logged(obj: object): { text: string; line: Line } {
  const lines: string[] = [];
  const log = pino(loggerOptions, { write: (l: string) => void lines.push(l) });
  log.error(obj, "boom");
  const text = lines.join("");
  return { text, line: JSON.parse(text) as Line }; // JSON.parse returns any; only these fields are read
}

describe("errors in logs (#1831)", () => {
  const values = ["Asha Rao", "+14155552671", "first line\n    at home\nlast"];

  it.each(["err", "error"])(
    "keeps what explains a failed query and drops its values, under %s",
    (key) => {
      const { text, line } = logged({
        [key]: queryError(values, postgresError()),
      });
      expect(text).not.toMatch(/Asha|4155552671|first line|at home|last/);
      const err = line[key as "err" | "error"];
      expect(err?.["message"]).toBe(
        'Failed query: insert into teams values ($1)\n[query values removed]: duplicate key value violates unique constraint "teams_name"',
      );
      expect(err?.["stack"]).toMatch(/\n {4}at .*serialize-error\.test\.ts/);
      expect(err?.["stack"]).toContain("caused by: Error: duplicate key");
      expect(err?.["query"]).toBe("insert into teams values ($1)");
    },
  );

  it("drops the row values of a bare Postgres error, and keeps the code and constraint", () => {
    const { text, line } = logged({ err: postgresError() });
    expect(text).not.toContain("Asha");
    expect(line.err).toMatchObject({
      code: "23505",
      constraint_name: "teams_name",
      detail: "[REDACTED]",
    });
  });

  it("keeps the detail of an error that is not from Postgres", () => {
    const err = Object.assign(new Error("x"), { detail: "disk full" });
    expect(logged({ err }).line.err?.["detail"]).toBe("disk full");
  });

  it("covers errors inside errors, and stops on a loop", () => {
    const inner = queryError(values);
    const loop = Object.assign(new Error("outer"), { previous: inner });
    Object.assign(inner, { previous: loop });
    loop.cause = loop;
    for (const err of [
      loop,
      new AggregateError([inner, "call 9876543210"], "many"),
      new Error(`wrapped: ${inner.message}`),
    ]) {
      expect(logged({ err }).text).not.toMatch(
        /Asha|4155552671|first line|9876543210/,
      );
    }
  });

  it("keeps the issues of a validation error", () => {
    const issues = [{ path: ["name"], message: "Required" }];
    const err = Object.assign(new Error("invalid"), { errors: issues });
    expect(logged({ err }).line.err?.["aggregateErrors"]).toEqual(issues);
  });

  it("masks a phone number in the message and the stack", () => {
    const { text } = logged({ err: new Error("no reply from +14155552671") });
    expect(text).not.toContain("4155552671");
    expect(text).toContain("no reply from +*********71");
  });
});
