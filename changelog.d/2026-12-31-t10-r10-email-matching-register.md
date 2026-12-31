## [Unreleased — verified-email matching (#1606) and outbound register for webhook free text (#1805)]

### Added

- **Verified-email matching and unmatched-people resolution (#1606).** External integrations creating work items or reporting `performedBy` match only against verified org-directory emails; unmatched addresses are listed for tenant admins under `/unmatched-people` so an admin can resolve them and assign waiting work items.
- **Outbound personal-data register for automation webhooks (#1805).** Automation `webhook` actions and non-write-back connector actions carrying mapped free-text fields (`text`, `long_text`, comments, or notes) are recorded under `automation_rule` in the tenant's outbound personal-data register; rules saved by non-admins withhold free-text values until a tenant admin includes them.
