# 2026-12-08 — Uninstalling a module keeps its data, and says so (#1252)

ADR-004 CF-02 asked what uninstall does to a module's data. The owner decided: keep it, and say so.

## Done

- **`POST /modules/:slug/uninstall`:** the response now carries `dataRetained: true` and a plain message ("The module is removed from your installed list. Its records, workflows and automation rules are not deleted and keep working; uninstalling does not switch off its automations"), so nobody reads "uninstalled" as "deleted" or "switched off". Additive: existing fields are unchanged.
- **`ModuleService.uninstallModule`:** its comment now states exactly what it does and does not do.
- **Tests:** three route tests (403 for a non-admin, the 200 response with the new fields, a 500 mapped to `UNINSTALL_FAILED`) and a real-database file of four tests: only the slug leaves the installed list; the entity type, the workflow and the record are all still there and the record is not soft-deleted; a second uninstall changes nothing; the data is still there after the last module is gone.
- With uninstall deliberately soft-deleting the tenant's records, the "leaves the data in place" test fails; the file was restored byte-identical.

## Findings that changed the plan

- The admin UI has **no** uninstall button or confirm dialog (it is an API route only), so the decision's "say so in the dialog" had nowhere to go. The statement lives in the API response, the code comment and the existing docs (`docs/client-onboarding.md` and the Phase 2 primer already said so).
- The isolation test's first versions left rows behind when a run crashed, and the next run saw them. It now sweeps its tenant's rows before and after.

## Left alone

- No UI work: adding an uninstall button with a confirm dialog is a separate product decision.
- ADR-004 CF-02's table row still reads "Still open"; recording the answer there is a human-authored ADR edit.

## Review round 1 (PrabhuVijit, head 35aa2914)

- **M1 (blocker), verified:** `installed_modules` is read only by `ModuleService` (the catalogue flag) and the sandbox reset. No engine, route or worker checks it, so after uninstall the module's records stay listable and editable, its workflows transition, and its automation and schedule rules keep firing. The first message ("reappear if you install it again") was wrong. The response message, the service comment and `docs/client-onboarding.md` (row 3.7 and section 7.3, which called uninstall "hiding") now say what happens. Pausing a module's automations on uninstall would be a separate behaviour change and decision.
- **G1:** a real-database block installs helpdesk, uninstalls it, checks the types, workflows and rules are unchanged and still enabled, installs it again and checks nothing was added. With uninstall disabling the tenant's rules, two of its tests fail; restored byte-identical. The misnamed "installed again" test is now "keeps the data when the last module is uninstalled".
- **S1:** the tenant sweep now logs a table it could not clear on the last pass. G2 (call through the tenant context) and S2 and S3 are left as they are.
