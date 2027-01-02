## [Unreleased — offices no longer lock themselves out, and ticket lists open faster]

### Fixed

- **Opening the app no longer uses up the sign-in limit.** Every full page load asks the API whether the login may use the app, and that check shared a limit of 10 requests a minute per IP address with the sign-in and API-key routes. Once an office passed 10 page loads in a minute, everyone else there saw "We couldn't check your access just now", and pressing "Try again" kept the limit full. The check now counts against the general limit of 500 requests a minute per address. The other sign-in routes and the API-key routes keep the limit of 10.

### Changed

- **The ticket board and ticket lists no longer sort every ticket for each page.** With 200,000 tickets of one type, loading the board's 500 newest took about 0.6 seconds of API time and now takes about 0.1. Lists with few tickets, and lists filtered by a custom field or limited to one person's tickets, take the same time as before. Ascending lists filtered by a rare `state` or `assignedTo` concentrated in the newest tickets can walk older index rows first (still low tens of milliseconds at 200,000 tickets). The order is the same, except that tickets created within the same millisecond now follow their exact creation time.
