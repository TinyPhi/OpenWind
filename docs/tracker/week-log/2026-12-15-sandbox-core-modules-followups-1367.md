# 2026-12-15 — sandbox without core modules: follow-ups from #1366 review (#1367)

Addresses the five non-blocking follow-ups filed from the approved review of #1366:

- **S1 (`seeding_modules` progress step):** `processSandboxProvisioningJob` (`apps/worker/src/sandbox-provisioning-worker.ts`) now sets `totalSteps = template.members.length + (installCoreModules ? 5 : 4)` and emits `"seeding_modules"` only when `installCoreModules` is true, so the wait screen never shows a skipped step or over-counts `totalSteps` when the checkbox is unticked.
- **S2 (`installCoreModulesHint` copy):** Updated all 11 locale files (`apps/admin-ui/src/locales/*/common.json`) from naming the seven modules explicitly to `"The standard business modules (helpdesk, CRM and the rest), with sample records. Untick to start empty, for example to load a demo pack."` so the UI does not drift from `category = 'core'` in the worker.
- **S3 (`docs/local-setup.md`):** Documented next to `"Include the standard business modules"` that an empty sandbox has an empty `installed_modules` list, so a dashboard Reset puts nothing back and `demo:apply` must be run again (or `demo:apply --wipe`; #1261 closes this once create and reset carry the pack).
- **S4 (release note):** The worker-before-API deploy order note is already in `CHANGELOG.md` under `#1365`; no separate release-notes file exists in the repository to update before a release is cut.
- **S5 (named worker test):** Split the omitted-field case into its own named test (`"installs the core modules when installCoreModules is omitted (queued before the option existed) (#1367 S5)"`) and pinned `seeding_modules` / `totalSteps` behavior for both `false` (6) and `true` (7).
- **Verification:** `pnpm typecheck`, `pnpm lint`, `sandbox-provisioning-worker.test.ts`, `create-sandbox-modal.test.tsx`, and `locale-completeness.test.ts` all pass.
