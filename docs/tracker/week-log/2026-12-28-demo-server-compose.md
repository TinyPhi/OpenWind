## 2026-12-28 — Demo packs: compose file for a hosted demo server

### Done

- Added `docker-compose.demo.yml`: mounts the demo packs read-only on the API and worker, on top of the production
  files. Plain production still leaves them out.
- `check:prod-compose --demo` checks that stack; `DEMO_PACKS_DIR` joined the non-secret allowlist.
- Documented "A demo server" in `docs/deployment-hardening.md`, with the command that re-applies a pack inside the
  running worker.

### Verification

- `@platform/openbao-deploy` tests, typecheck and lint: PASS
- `check:prod-compose --demo`: PASS
- `demo:validate` inside the production worker image, both packs: PASS
- `demo:apply` through the OpenBao loader: not run (needs a running OpenBao)

### Next

- Run `apply` then `verify` on a production stack before scheduling a reset.

### Open questions

- None.
