# 2027-01-02: Phone numbers and query values out of logs and error reports (#1831)

- The phone number rule moved from tracing into the shared rules in `packages/logger/src/redact.ts`, so spans, logs and
  error reports use one rule. It now leaves epoch times, date stamps and UUIDs alone.
- A failed Drizzle query put its values in four places in a log line: the message, the stack, `params` and the Postgres
  `detail`. All four are now removed. The SQL, error code, constraint name and stack frames stay.
- An error logged under a key other than `err` is now serialized the same way. Before, pino printed only its raw fields.
- Known limits: a numeric ID of 10 to 15 digits stored as text is masked like a phone number, and an error nested two levels
  deep in a log object still prints its raw fields.
