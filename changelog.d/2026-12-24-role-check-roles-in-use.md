## [Unreleased — a workflow that names a role nobody can hold is refused, and admins can see which roles a workflow uses and who holds them (#1476, ADR-030)]

### Added

- **A workflow save refuses a role the project does not define.** Saving a workflow canvas that adds a transition role name the identity provider's project does not define now fails with a `422` and `UNKNOWN_PROJECT_ROLE`, naming the role, and writes nothing. Before, the save succeeded and the stage could never be taken by anyone. Only names the save adds are checked, so a workflow that already carries one can still be saved for an unrelated edit.
- **A defined role that nobody in your organisation holds yet saves with a warning.** The save response carries `meta.roleCheck`, and the workflow page shows "Saved. No one holds these roles yet: …". When the project's roles cannot be read, the save goes through and says the roles could not be checked, so an outage never blocks an edit.
- **Installing a module lists the roles it cannot use yet.** The install response carries `roles` (`notDefined`, `heldByNobody`, `verified`) and the Templates page shows them. An install is never blocked by roles.
- **A "Roles in use" table on the Templates page, for admins.** For each workflow it lists the role names its transitions use, how many people in your organisation hold each, and whether the project defines it. `GET /admin/workflow-roles` is admin-only and counts only the caller's own organisation, taken from the token.
- Strings in all 11 locale files (English values in the non-English stubs, as for the other recent additions).

### Not in this change

- The standalone transition routes (`POST`, `PUT` and `DELETE` under `/workflows/:id/transitions`) and the platform user routes still accept any role name. ADR-030 Decision 3 names the canvas save, so the check is there only.
- No module manifest. ADR-030 leaves it out until a trigger.
