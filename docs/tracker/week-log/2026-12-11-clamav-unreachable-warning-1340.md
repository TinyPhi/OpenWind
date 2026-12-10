# 2026-12-11 — warn when ClamAV does not answer (#1340 S1)

- **Why:** an `.env.local` from before the `av` profile has `SKIP_AV_SCAN` unset and no ClamAV, so every upload stays `pending`, and the hourly cleanup deletes a `pending` file after 24 hours. Nothing said so.
- **Built:** `warnIfClamavUnreachable` in the worker: one `zPING` to `CLAMAV_HOST:CLAMAV_PORT`, 3 s, a warning naming host and port unless `PONG` comes back. Called from `index.ts` without `await`; never throws; skipped when `SKIP_AV_SCAN` is true.
- **Tests (6):** a real local TCP server for the PONG case, a closed port, a listener that never answers (150 ms timeout), a wrong answer, the skipped case, and the defaults from config. A trap worth keeping: a test server that accepts and never reads keeps its socket paused, so it never sees the client hang up and `server.close()` waits forever; the silent handler calls `socket.resume()`.
- **Not done from #1340:** the live `docker compose up` of each stack (needs your environment), and `.env.production.example` (a protected path, yours).
