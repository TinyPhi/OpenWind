## [Unreleased — organisations with more than 1,000 role grants (#1410)]

### Fixed

- **Members past an organisation's first 1,000 role grants are now seen with their roles.** Only the first 1,000 role grants were read from Zitadel, so WhatsApp alerts and summaries for anyone past them were dropped as "no longer in the organisation". Other places that use the same list, such as the Users page and @mentions, are fixed too.
- **A failed Zitadel sign-in no longer leaves an organisation without roles until a restart.** If the service account token could not be fetched once, the empty result stayed cached. It is now read again on the next request.
