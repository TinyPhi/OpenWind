# 2026-12-28: dependency security alerts

- Raised override floors in `pnpm-workspace.yaml`: fast-uri, qs, protobufjs 7, fast-copy.
- Upgraded Vitest to 4.1.12 and the OpenTelemetry Node packages to 0.222.0 / 0.80.0.
- Deferred, with reasons beside the pins: cron-parser 4.9.0 (needs a BullMQ major), glob and minimatch (new majors).

## Verification

- typecheck and lint: pass.
- Tests: worker, packages and admin-ui pass. API: 39 reporting tests fail locally because the database roles are missing.
- Build: admin-ui fails its local bundle budget check (247.9 kB against 215 kB); every other task builds.
