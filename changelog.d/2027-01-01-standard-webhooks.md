## [Unreleased — outgoing webhooks follow Standard Webhooks (#1740)]

### Changed

- **Event subscription and connector deliveries are now signed the [Standard Webhooks](https://www.standardwebhooks.com/) way**, so receivers can verify them with a published library. They carry `webhook-id`, `webhook-timestamp` and `webhook-signature` instead of `X-OpenWind-Delivery-Id` and `X-OpenWind-Signature`. See `docs/verifying-webhooks.md`.
- **New signing secrets start with `whsec_`.** A connector signing secret must now be base64 of 24 to 64 bytes, with or without that prefix.

Webhooks sent to OpenWind are not affected.
