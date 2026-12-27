## 2026-12-27 — validate the introspection answer (#1693)

### Done

- `IntrospectionResultSchema` parses the answer: a non-boolean `active` rejects it, a mistyped detail is dropped.
