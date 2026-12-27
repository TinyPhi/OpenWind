## [Unreleased — a comment attachment cannot fill a required field (#1655)]

### Fixed

- **A file attached to a comment no longer fills a required file field (#1655).** A step that needs a file now counts only files that are not comment attachments. A file that a record field already names can no longer also be attached to a comment on that record (`409 FILE_IS_A_FIELD_VALUE`), because removing the attachment would delete the field's file.
