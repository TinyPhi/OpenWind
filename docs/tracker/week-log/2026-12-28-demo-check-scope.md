## 2026-12-28 — Demo server check: review follow-ups from #1755

The plain production check now refuses `DEMO_PACKS_DIR` and any mount at `/app/demo-packs`; both need `--demo`,
which also fails when the mount is writable. The deployment guide says to keep no credentials in the packs checkout.
A security review of the first version found that the plain check ignored the mount; that is fixed. The check still
only inspects the files it is told to: it cannot tell which compose files are later passed to `up`.
