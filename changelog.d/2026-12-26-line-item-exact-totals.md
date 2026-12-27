## [Unreleased — line-item totals and computed cells show every digit (#1338)]

### Fixed

- **A very large line-items total equals the sum of its lines.** The row editor and the read-only table showed computed cells and totals rounded to about 15 digits; they now show every digit, and the "differs from the items total" hint compares two text amounts to the last digit. This applies to tenants with the line-items capability, once a record page uses these two components: none does yet.

### Not in this change

- The API, list summaries, audit entries and events still carry computed cells and totals as JSON numbers, as documented, so a total of more than about 15 digits is rounded there.
