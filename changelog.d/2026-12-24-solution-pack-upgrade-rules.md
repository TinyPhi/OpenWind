## [Unreleased — solution-pack upgrades respect rules the tenant removed, and --owner must be an admin (#1498)]

### Changed

- **A pack upgrade no longer recreates a rule the tenant archived or deleted.** A schedule rule the tenant archived, or an automation rule it deleted, is reported as skipped and left as the tenant left it. The rest of the upgrade still applies, and the rule stays managed under its previous hash.
- **A rule a later pack version drops is reported, not left silently.** The row is left unchanged and listed as "orphaned" in the dry run, the result and the audit entry, and the pack keeps managing it. A bad rule is still backed out by a version that switches it off.
- **`--owner` must hold the tenant `admin` role.** Membership of the tenant was the only check. The role is read from Zitadel, and the apply is refused when the tenant has no Zitadel organisation or the role list cannot be read in full.
