# 2027-01-01: outgoing webhooks follow Standard Webhooks (#1740)

- Connector and event subscription deliveries share one signing function, `signWebhookRequest`, and send the three
  Standard Webhooks headers. The signed text was already the same; the header names, base64 and the key format changed.
- Switched without sending both formats: no connector is registered, `EVENT_SUBSCRIPTIONS_ENABLED` is off, and a search
  of the TinyPhi repositories found no receiver of the old headers.
- A secret that is not base64 of 24 to 64 bytes is refused, because Node's decoder would otherwise turn it into a
  short or empty key. Hex secrets made by #1809 are still valid base64, so they keep working.
- Tests verify real deliveries from both workers with the published `standardwebhooks` library (test-only dependency).
- The inbound gateway keeps `X-OpenWind-Signature`, as ADR-009 Decision 3 describes. Aligning it needs a human decision.
- The partner reference outside this repository still needs the new headers.
