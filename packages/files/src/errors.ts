export type FileErrorCode =
  | "QUOTA_EXCEEDED"
  | "FILE_TOO_LARGE"
  | "FILE_PENDING_SCAN"
  | "FILE_NOT_SCANNED"
  | "FILE_QUARANTINED"
  | "FILE_SCAN_FAILED"
  | "FILE_NOT_FOUND"
  | "SCAN_FAILED"
  | "SCAN_DISABLED"
  | "TENANT_INACTIVE"
  | "PROVIDER_ERROR"
  | "STORAGE_WRITE_FAILED"
  | "STORAGE_READ_FAILED"
  | "STORAGE_PATH_ESCAPE";

export class FileError extends Error {
  constructor(
    public readonly code: FileErrorCode,
    public readonly meta?: Record<string, unknown>,
  ) {
    super(code);
    this.name = "FileError";
  }
}
