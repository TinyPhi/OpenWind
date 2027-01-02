# 2027-01-01: query values in span errors (#1812)

Follow-up from the review of #1807.

- `withSpan` put `err.message` on the span. Drizzle's wrapper message holds the SQL and its bound values, so a
  failed query could send them to the tracing backend.
- New `spanErrorMessage` in `@platform/telemetry` reads the innermost `cause`, masks it, then cuts it to 200
  characters. `withSpan` and `dispatch_severity_notification` both use it.
- The per-channel failure text was cut before it was masked, so a phone number at the cut could get through. The
  same text goes to the audit entry's `errorSummary`, which is now masked too. Existing audit rows are unchanged.
- Not covered: a database's own message can quote a value (for example `invalid input syntax for type uuid: "…"`).
  It is masked for emails, phone numbers and tokens only.
