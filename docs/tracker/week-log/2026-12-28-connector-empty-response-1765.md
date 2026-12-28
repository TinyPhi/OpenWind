# 2026-12-28: a connector call that answers 204, 205 or 304 no longer hangs (#1765)

- `callApi()` built a `Response` from the received bytes. That throws for 204, 205 and 304 even when the buffer is
  empty, inside the `end` listener, so the call never settled. Those statuses now get a `null` body.
- Any other error while the response is built rejects the call, with the connector id and the status in the message.
- Not done: `callApi()` has no request timeout. Nothing in the package gives a value for one, so it needs a decision.
