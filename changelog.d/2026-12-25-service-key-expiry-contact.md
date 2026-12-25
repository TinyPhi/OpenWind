## [Unreleased — a service key's expiry notice also reaches the service's contact (#1473)]

### Changed

- **A service key's expiry e-mail also goes to the service's contact address.** At 14 and 3 days before a service
  key expires, the e-mail now goes to the registered service's contact as well as to the person who created the key
  (or the tenant's admins when that person is no longer an admin). The contact gets its own short e-mail, naming the
  service and the expiry date and asking for an administrator to rotate the key, with no link and no in-app notice, and gets nothing while the service is disabled or when it is already one of the people's addresses. Person
  keys are notified exactly as before.
