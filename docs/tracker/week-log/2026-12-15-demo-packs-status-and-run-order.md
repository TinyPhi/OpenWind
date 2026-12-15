# 2026-12-15 — demo packs: status refreshed, and a run order that links the documents

The demo-packs plan file was last written on 2026-12-08 and had drifted from the spec's task table and from what is merged.

- **Refreshed `docs/specs/demo-packs-tasks.md`:** 17 of its 19 items are done; the two open ones are human (S4, a real phone reaching the laptop's stack; T21, two rehearsals). T27 now reads done (the shared-schema contract test, #1300), as in the spec. The header, scope lines and the obsolete kick-off prompt were replaced by "Where this stands" and an ordered list of what is open. The spec's §T table is stated to be the source of truth.
- **Checked against reality, not only against the dates:** `demo:validate` passes for both packs on main, and `demo:verify` passed 28 of 28 (housekeeping) and 23 of 23 (kit-consignment) against live sandboxes on a local instance on 2026-12-14 and 2026-12-15.
- **Run order added** (same file, "Documents and run order"): stack, sandbox with the standard modules unticked, pack load and verify, persona sign-in, the pack's `DEMO.md`, reading the dashboard numbers, reset between runs. Each step names the document that holds the detail. `docs/local-setup.md` ("Demo packs") and the spec header point at it.
- **One trap now written down:** a dashboard Reset on a sandbox created without the core modules wipes the pack's records and puts nothing back, so the pack must be applied again (#1367 asks for the same line to be reviewed).
- **Spec header:** `status` was still `draft`; it is `in-progress`.
- **Not in this PR:** the pack-side references (each pack's `DEMO.md`, the packs repository's README) live in the private repository and are not part of OpenWind.
