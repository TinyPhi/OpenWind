## 2026-12-27 — an archived ticket no longer raises an SLA breach

**Session type:** Bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-sla-breach-archived-ticket`

### Done

- The SLA job checked that the ticket was still in the same state, but not that it was archived. An archived ticket
  still raised a breach, with its notifications and automation rules. The job now skips an archived ticket and logs
  it, as the two due date jobs already do.

### Good to know

- A ticket archived and restored before its SLA runs out still raises the breach on time.
- A ticket that is archived when its SLA runs out raises no breach for that stay, also after a restore. Its next SLA
  clock starts when it next enters a state with an SLA. Due dates are different: a restore schedules them again.

### Not done

- Starting the SLA clock again on restore is a product choice (count the archived time or not), so it is left open.
