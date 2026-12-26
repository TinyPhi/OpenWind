## [Unreleased — notifications from automation rules open the record and are not lost (#1666)]

### Fixed

- **The link in severity and on-call notifications opens the record (#1664).** It pointed to `/tickets/<id>`, a page that does not exist; it is now `/records/<type>/<id>`. Notifications saved before the upgrade keep the old link.
- **Notifications from automation rules are no longer lost when the worker is faster than the database commit (#1664).** The worker treated a notification it could not find yet as already sent. It now fails the job so it is tried again, and jobs from `notify`, `dispatch_severity_notification` and `resolve_oncall` get the documented 3 attempts (before, they ran once).
