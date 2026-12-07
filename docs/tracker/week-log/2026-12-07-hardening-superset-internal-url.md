# 2026-12-07 — Hardening guide: the worker-to-Superset link

Owner decision, 2026-12-07, taken from the `/security-review` of #1231 (PR #1241): the live Stage 2 check there is only as strong as the connection to Superset, and `docs/deployment-hardening.md` was silent on it.

## Done

- New subsection "Worker and API to Superset" in `docs/deployment-hardening.md`: `SUPERSET_INTERNAL_URL` defaults to plain http, carries the service-account password and the answers the erasure work relies on, so keep it on a private network only the API and worker reach, or use https.
- One go-live checklist line.

## Left alone

- No code or config change. Nothing enforces the requirement: the default stays plain http for local development and the dev compose, as for the other internal links.
