# 2027-01-02: Admin UI phone polish (board list view, touch attachments, typography, one-tap mark done)

Branch: `fix/PLAT-1839-admin-ui-phone-polish` (Issue #1839)

## Changes

- **Touch attachment prompt & camera hint (`file-attachment.tsx`, `record-detail.tsx`, `index.css`, all 11 locale files):**
  - Exported `ALLOWED_ATTACHMENT_ACCEPT` (`image/jpeg,image/png,image/gif,image/webp,image/svg+xml,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.json,.zip`) matching `apps/api/src/routes/files/initiate.ts` and applied it to both `AttachmentUploadZone` and the comment composer file input.
  - Added `fileAttachment.uploadPromptTouch` ("Tap to attach a photo or file") toggled via `@media (pointer: coarse), (hover: none)` so desktop keeps "Click or drag files to attach".
- **Clearer create-form tab label (`locales/*/common.json`, `instance-create.tsx`):**
  - Renamed `recordCreate.tabMandate` and `entityTypes.mandateTab` from "Mandate" to "Required".
- **Typography floor >= 12px (`index.css`, `workflow-records.tsx`, `record-detail.tsx`):**
  - Raised 9–11.5px text on the board, create form, detail view, attachments, and comments to 12px (Board: 13 -> 0 sub-12px elements; Create: 2 -> 0; Detail: 29 -> 0 at 390x844).
- **One-tap "Mark done" on sub-tasks (`record-detail.tsx`):**
  - Added a primary one-tap "Mark done" button (`.ns-mark-done-btn`, 44px min-height on coarse pointers) for child-ticket close transitions; workflow records keep `NextSteps` styling without treating terminal `rejected`/`cancelled` states as completion.
- **Board mobile list view (`workflow-records.tsx`):**
  - Added a `Board | List` toggle in the toolbar, defaulting to `list` on `<= 640px` viewports and `board` on desktop.
- **Pending findings cleanup:** Removed the resolved "Phone polish" entry from `docs/reviews/pending-review-findings.md`.
