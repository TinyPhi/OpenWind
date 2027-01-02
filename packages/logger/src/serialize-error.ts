import pino from "pino";
import { REDACTED, scrubString, stripQueryValues } from "./redact.js";

/** Fields that carry bound values: Drizzle's `params`, postgres-js's `parameters`. */
const VALUE_FIELDS: ReadonlySet<string> = new Set(["params", "parameters"]);
/** Postgres text that quotes row values, e.g. "Key (name)=(…) already exists". */
const POSTGRES_VALUE_FIELDS: ReadonlySet<string> = new Set(["detail", "where"]);
const SQLSTATE = /^[0-9A-Z]{5}$/;
const MAX_NESTED_ERRORS = 20;

function withCauses(err: Error): Error[] {
  const chain: Error[] = [];
  let current: unknown = err;
  while (
    current instanceof Error &&
    !chain.includes(current) &&
    chain.length < MAX_NESTED_ERRORS
  ) {
    chain.push(current);
    current = current.cause;
  }
  return chain;
}

/**
 * pino's error serializer without personal data: the text goes through scrubString, and the values of a failed query
 * are removed from the message, the stack and the error's own fields. The SQL, error code and constraint name stay.
 */
export function serializeError(
  err: Error,
  seen: Set<Error> = new Set(),
): Record<string, unknown> {
  seen.add(err);
  const serialized: Record<string, unknown> = {
    ...pino.stdSerializers.err(err),
  };
  const chain = withCauses(err);
  // pino joins the messages of an error and its causes. Each is cleaned by itself first, so that removing the values of
  // one does not take the cause after it along.
  const clean = (text: string): string =>
    scrubString(
      chain.reduce((result, { message }) => {
        const safe = stripQueryValues(message);
        return safe === message ? result : result.split(message).join(safe);
      }, text),
    );
  const isPostgres =
    typeof serialized["code"] === "string" && SQLSTATE.test(serialized["code"]);
  const original = new Map<string, unknown>(Object.entries(err));

  for (const [key, value] of Object.entries(serialized)) {
    const nested = original.get(key);
    if (
      VALUE_FIELDS.has(key) ||
      (isPostgres && POSTGRES_VALUE_FIELDS.has(key))
    ) {
      serialized[key] = REDACTED;
    } else if (typeof value === "string") {
      serialized[key] = clean(value);
    } else if (nested instanceof Error) {
      serialized[key] = serializeNested(nested, seen);
    }
  }
  if ("errors" in err && Array.isArray(err.errors)) {
    const list = err.errors as unknown[]; // Array.isArray narrows to any[]
    serialized["aggregateErrors"] = list
      .slice(0, MAX_NESTED_ERRORS)
      .map((item) => {
        if (item instanceof Error) return serializeNested(item, seen);
        return typeof item === "string" ? scrubString(item) : item;
      });
  }
  return serialized;
}

function serializeNested(err: Error, seen: Set<Error>): unknown {
  return seen.has(err) || seen.size >= MAX_NESTED_ERRORS
    ? `${err.name} [not repeated]`
    : serializeError(err, seen);
}
