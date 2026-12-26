## [Unreleased — adding or removing a ticket label works again (#1665)]

### Fixed

- **Adding or removing a label on a ticket no longer fails with a 500 (#1663).** The audit entry used `<ticket id>:<label id>` as its resource id, which the `uuid` column refuses, so the whole change was rolled back. The entry now carries the ticket id; the label id is still in its snapshot.
