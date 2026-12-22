## [Unreleased — the Overview lists up to 200 workflows and shows one bar per state of the chosen workflow (#1341)]

### Changed

- **The workflow filter on the Overview lists up to 200 workflows, up from 50.** The per-workflow table already stopped at 200; the two now share one limit.
- **With one workflow chosen, the "records by state" chart shows one bar per state of that workflow,** even when two states have the same label. With none chosen it still groups by label and colour across workflows, so the same name in two colours is two bars.
