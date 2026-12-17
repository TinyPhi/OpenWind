# 2026-12-11 — line-items editor fixes (#1338 S1, S2, S4)

From the review of #1331, now that the editor is on main.

- **S1:** a new row was keyed by its index, so a delete or move above it remounted the cards below. The key is now a client-only id kept in a `WeakMap` on the row object; an edit carries it to the row's next object, a move keeps the object. The cost: the caller must pass rows back as the editor gave them. Nothing in the app mounts the editor yet, so no caller is affected; the props comment says it.
- **S2:** the server reports an error by position. The editor binds each error to its row's identity when the errors arrive (`useMemo` on the errors, deliberately not on the rows), so a later move or delete keeps it on the right row. Errors recomputed every render by `validateRows` are bound afresh each time, which is the same thing.
- **S4:** the 44px test only checked that a class existed. It now reads the stylesheet. Vitest stubs every stylesheet as empty, so `vitest.config.ts` lets `index.css` through (`?inline`) and nothing else; I first tried `?raw`, which is also stubbed.
- **Tests:** identity (focus, element and value survive a delete above; a typed value stays with its row after a move), errors (follow a moved row; a deleted row's error is dropped), the stylesheet. With the old index key the two identity tests fail.
- **Not done, S3:** formatting from the exact decimal string. `computeTable` rounds through `toNumber` (exact to about 15 digits, the inputs allow 18). A fix is an additive export in `@platform/line-items` returning decimal strings, covered by its conformance suite. Rarely matters (an amount over 15 digits), so left for the owner to call.
