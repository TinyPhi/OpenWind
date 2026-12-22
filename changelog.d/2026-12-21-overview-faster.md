## [Unreleased — the Overview loads in a few seconds on a large tenant instead of ten, and a repeat view is instant (#1341)]

### Changed

- **The Overview's figures are computed in one pass instead of eight.** On a tenant with 200,000 records and 740,000 workflow events, a page view took about 11 seconds; it now takes about 5 on a cold view. The numbers are identical (every field of six full results was compared against the old code). The records past their SLA, the slowest part, are found with one pass over the transitions instead of a lookup per record.
- **A view is kept for 60 seconds per tenant, period and workflow, and per viewer for anyone who is not an admin.** A second view in that minute takes a couple of milliseconds, and people opening the page at the same moment share one computation. The figures can therefore be up to a minute old. If the cache is unavailable the page is computed as before.
