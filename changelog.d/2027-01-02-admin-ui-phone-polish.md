## [Unreleased — phone polish across the ticket board, create form, and detail view]

### Fixed

- **Touch-friendly attachments and camera picker hint.** On touch devices (`pointer: coarse`), the attachment box now says "Tap to attach a photo or file" instead of "Click or drag files to attach", and file inputs set an `accept` list matching the backend's supported image MIME types (`image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/svg+xml`) plus document/text/zip extensions so mobile browsers offer the camera without accepting unsupported formats such as HEIC.
- **Legible mobile text and clearer tab label.** Raised 9–11.5px text across the board, create form, record detail, attachments, and comments to at least 12px, and renamed the create form's "Mandate" tab to "Required".

### Added

- **Mobile list view on the ticket board.** Added a `Board | List` toggle in the records toolbar; phones (`<= 640px`) default to the stacked list view with zero horizontal column scrolling, while desktop keeps the board view by default.
- **One-tap "Mark done" action on sub-tasks.** Child tickets without a workflow surface a primary one-tap "Mark done" button (44px touch target on mobile) alongside the state control to close a sub-task directly.
