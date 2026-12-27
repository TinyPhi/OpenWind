# 2026-12-27 — queue rule notifications after the commit (#1695)

`notify`, `resolve_oncall` and `dispatch_severity_notification` queued the `notify-outbound` job while the rule's
transaction was open. Each now writes a `notification.outbound_requested` outbox row in that transaction, and the outbox
poller queues the job, so no send can run ahead of the commit and a crash after it loses nothing. An after-commit hook
was the other option in the issue; it would still have lost the job on a crash between the two. No migration. The row
is marked delivered for the notification hub when written, so the retention sweep can remove it. Jobs queued this way
do not carry the rule's trace context.
