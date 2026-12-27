## [Unreleased — require kind=write_back mark on write-back deliveries (#1708)]

### Security

- **Outbound write-back deliveries now fail closed unless the target connector action is marked `kind: "write_back"` (R4, ADR-012 Amendment 2 C8, #1708).** Added `assertWriteBackAction()` in `@platform/connector-sdk`, an optional `deliveryKind?: "write_back"` discriminator on `ConnectorOutboundJobData`, and `enqueueWriteBackDelivery()` (which stamps `deliveryKind: "write_back"` and validates `WriteBackPayloadSchema` before enqueueing). Unmarked targets are rejected before DB redaction lookup, SSRF checks, or credential decryption, and exhausted attempts dead-letter a safe `{ withheld: true, reason: "missing_write_back_mark" }` stub instead of raw fields.
