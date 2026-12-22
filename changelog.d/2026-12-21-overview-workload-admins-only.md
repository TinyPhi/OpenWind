## [Unreleased — the Overview shows workload by person to admins only (#1341)]

### Changed

- **An agent no longer sees how many open records each colleague holds.** The "workload" chart on Overview now shows an agent their own count and the unassigned count; an admin still sees the top eight assignees. The restriction is applied in the database query, so an agent who is not among the top eight still sees their own number. Every other figure on the page is unchanged for both roles. This was an owner decision on the review of the Overview dashboard.
