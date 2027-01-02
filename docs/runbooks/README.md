# Runbooks

Step-by-step procedures for operating OpenWind. A runbook says how to do something; the decision
behind it lives in an ADR under [docs/decisions/](../decisions/) and is linked from the runbook.

| Runbook                                                                      | Use it when                                                                                                          | Status                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [OpenBao secrets](openbao-secrets.md)                                        | Setting up production secrets, moving a running instance over, rolling back, rotating, rebooting                     | In use (ADR-023)                                              |
| [Releasing](releasing.md)                                                    | Cutting a tagged release, building production images, or finding which version a server runs (#1737)                 |
| [Breach notification](breach-notification.md)                                | A personal-data breach is suspected or confirmed (GDPR Article 33, 72-hour clock)                                    | Draft, not yet legally reviewed; open facts to fill in (#639) |
| [Schedule rules: minimum fire interval](schedule-min-interval.md)            | Upgrading to a build with the schedule floor, or a rule fires less often than its cron says                          |
| [schedule_executions size](schedule-executions-size.md)                      | A `ScheduleExecutions*` size alert fired (#1205)                                                                     | In use                                                        |
| [Superset erasure](superset-erasure.md)                                      | An erased user's or purged tenant's data may still be in Superset, or the `SupersetErasureFailed` alert fired (#728) | In use                                                        |
| [Vendor approval walk-through](vendor-approval-walkthrough.md)               | Running the live Zitadel -> admin-ui -> SLA worker check for the vendor-approval module (#691, T12)                  | Ready to run; unverified steps marked                         |
| [SLA breaches missed while the scheduler was broken](sla-missed-breaches.md) | Upgrading an instance that ran builds before #1485 and you need to list the SLA breaches that were never raised      |
| [Service API keys](service-api-keys.md)                                      | Operating in-tenant service keys (`contact_email` role mailbox policy, rotation, disable kill switch, slug transfer) | In use (#1473, #1508)                                         |
| [User erasure](user-erasure.md)                                              | Fulfilling a per-user GDPR Art. 17 erasure request, including contacting outbound recipients from the data register  | In use (ADR-015, #1599)                                       |
| [Upgrade and rollback](upgrade-and-rollback.md)                              | Moving a server to a new release, going back to the previous one, or restoring a backup (#1737)                      |

Other operational docs that are not runbooks: [deployment hardening](../deployment-hardening.md)
(go-live controls), [local setup](../local-setup.md), and the
[backup and DR runbook](../specs/backup-dr-runbook.md) (kept with the specs),
and the [client onboarding guide](../client-onboarding.md) (contracts, representatives, registers and
go-live gates for a new customer; a working draft, not legal advice).

## Adding a runbook

- One page per procedure, named for the situation (`breach-notification.md`), not the tool.
- Open with who owns it and when to use it. Link the ADR that explains the design.
- Mark anything unknown as an explicit placeholder; never invent contacts or values.
- Add a row to the table above in the same change.
