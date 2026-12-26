## [Unreleased — connector write-back contract guard (#1610)]

### Added

- **`@platform/connector-sdk` enforces the integration contract write-back field allowlist (T19, R4, ADR-012 Amendment 2 C8).** Actions marked `kind: "write_back"` must declare a strict `z.object()` output schema containing only `state`, `note`, `link`, and `sequence`, or `registerConnector()` refuses registration. `validateActionOutput()` also checks raw write-back payloads against `WriteBackPayloadSchema` before delivery so disallowed keys, notes over 4000 characters, non-https/credentialed links, or non-positive sequences are rejected fail-closed.
