## [Unreleased — `pnpm dev:reset` wipes the right two databases, or refuses]

### Fixed

- **`pnpm dev:reset` could wipe only one of the two databases and still say "Reset complete".** It now targets the two projects setup created for this checkout, names them before it asks, and deletes nothing when it cannot prove that both belong to this checkout.
