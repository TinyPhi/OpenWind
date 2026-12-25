## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Changed

- **A record now shows what you can do next, and asks for what a step needs (#1582, ADR-033).** On a workflow record the state menu is replaced by buttons: a ready step is a button, a step that needs a file or a comment says what it needs and opens a dialog with each field's own editor (a file picker for a file field), and a step you cannot take is disabled with its reason in plain words. Before, a step that needed a file was started without it and refused with "Required fields are missing" and no field to correct. A file still being scanned shows "Waiting for the file scan to finish". If the page fails to load the actions it says so and offers a retry, and a refused step refetches the actions and says the record changed. Child tickets keep their own actions. The board's move dialog still collects every field as text; that is a follow-up.
