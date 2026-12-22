# 2026-12-22 — demo packs: status brought up to date with what merged (#1261)

- **Why:** the T12 row of `docs/specs/demo-packs.md` still said `todo`, the roadmap-tracker row said "Not merged yet: phase 1 on `feat/demo-packs-core`", and the plan in `demo-packs-tasks.md` was dated 2026-12-15, before pack selection landed. Docs only.
- **What merged (checked against GitHub, 2026-12-22):** the pack engine and CLI (#1298, #1326, #1327, #1345); the pack-selection backend (#1384, 2026-12-19) and its reset follow-ups (#1396, 2026-12-21); the dashboard half (#1413, 2026-12-22, approved by PrabhuVijit): the "Demo pack" picker, the pack and its version on the list and in the detail panel, and a Reset that says it will load the pack again and can forget it.
- **Changed:** the T8 to T12 rows in the spec (with PR numbers; T12 now "built", with what is left), the spec's `updated` date, the tracker's demo-packs row (status and next), and the "Where this stands" section of the tasks file, including its anchor.
- **What is left of #1261, so the issue can stay open on purpose:**
  - **Handover persona label (T10, T12):** the worker has to write the persona names to the handover store after a pack applies, and the screen then shows them. A backend change.
  - **T13:** the two-pack apply and cross-tenant reference isolation tests are not written.
  - **A look in a browser:** nobody has opened the New sandbox dialog or a pack sandbox's Reset on a running stack (#1413 says so).
  - **No `/security-review` is recorded for the UI half.** ADR-022 Amendment 1 asks for one at implementation, and the T8 row records a read-only review of the backend only. The UI half is client-only (no new route, table or grant), but the record should say it was a decision, not leave it open.
- **Not changed:** the human items (T21, S4, T25, T17), and the line-items work the kit pack's item table waits for (#1259).
