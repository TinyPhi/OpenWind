# Pending Review Findings

Review findings that are still true and have no GitHub issue yet. Once a finding has an issue, the issue is the
record and the finding leaves this list.

**Last reconciled:** 2027-01-01, every entry checked against `main` and its issue. What was removed, and why, is in
[the week-log](../tracker/week-log/2027-01-01-pending-findings-reconciled.md).

Open ADR questions are not listed here. See "Waiting on a human decision" in
[docs/decisions/README.md](../decisions/README.md).

---

## No tracked issue yet: file before picking up

### Found during the demo-pack phone audit (2026-12-08)

Found by driving the real admin-ui at 390×844 and 360×800. Evidence is in `docs/specs/demo-packs.md` (N18, N19).

- **The access check is limited to 10 requests per minute per client address.** Every full page load calls
  `GET /auth/access`, and `middleware/rate-limit.ts` allows 10 requests a minute for the `/auth` and `/api-keys`
  paths together, counted by IP address. Rapid reloads, or several people behind one office address, can lock
  everyone at that address out for up to a minute.
- **Raising a request is not quick.** The create form requires title, due date and remark (severity defaults to
  Medium). Defaults, such as a due date from the SLA or an optional remark, would help residents and floor staff.
  The mandatory-ticket-fields spec owns this.
- **Phone polish.**
  - The attachment box says "Click or drag files" on a touch screen.
  - The file picker has no type hint, so Android may not offer the camera.
  - Some text is 9 to 11px.
  - The create form's "Mandate" tab label is jargon to a resident.
  - Completing work means choosing a state in a dropdown; there is no one-tap "mark done".
  - The board is a sideways-scrolling set of columns with no list view.

---

## How to use this doc

1. Before starting anything above, run `gh issue list --state all --search "<keyword>"` to check it has not been
   filed or closed since the date at the top.
2. File a GitHub issue before implementing, then delete the finding here. Findings that were never filed have sat
   untouched for months while the filed ones got fixed.
3. Delete an entry when it is fixed; do not mark it done in place. Closures are logged in `docs/tracker/week-log/`.
