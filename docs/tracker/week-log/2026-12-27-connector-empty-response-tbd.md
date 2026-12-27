## 2026-12-27 — a connector call that answers 204, 205 or 304 no longer hangs

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-connector-empty-response
**Issue:** to be filed

`callApi()` in the connector SDK builds a `Response` from the bytes it received. `new Response(buffer, { status: 204 })`
throws even when the buffer is empty, and the same goes for 205 and 304. The throw happened in the response's `end`
listener, outside the promise, so the call never settled and Node saw an uncaught exception. "204 No Content" is a
normal answer to a delete or an update.

- Those three statuses now get a `null` body.
- Any other error while the response is built rejects the call, with the connector id and the status in the message.
- Four new unit tests in `runtime.test.ts`; all four fail on the old code.

Not done: `callApi()` has no request timeout. Nothing in the package gives a value for one (the only constant is the
2-second DNS timeout), so it needs a decision.
