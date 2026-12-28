import { z } from "zod";

/** Supported integration contract versions (ADR-012 Amendment 2 C6, R11). */
export const SUPPORTED_CONTRACT_VERSIONS = [1] as const;

export const EXTERNAL_REF_MAX_LENGTH = 256;
export const SOURCE_VERSION_MAX_LENGTH = 128;
export const SOURCE_URL_MAX_LENGTH = 2048;
export const SUMMARY_VALUE_MAX_CHARS = 4000;
export const SUMMARY_MAX_BYTES = 16 * 1024;

// Same control-character set as comments.ts / transitions.ts.
// eslint-disable-next-line no-control-regex -- intentional: this IS the control-character check.
const FORBIDDEN_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export const SourceBlockCreateSchema = z.object({
  contractVersion: z.number().int(),
  // Optional only so a caller sending a mismatched sourceSystem receives an explicit
  // 422 naming sourceSystem rather than having Zod silently strip it.
  sourceSystem: z.string().trim().min(1).max(64).optional(),
  externalRef: z
    .string()
    .min(1)
    .max(EXTERNAL_REF_MAX_LENGTH)
    .refine((v) => !FORBIDDEN_CHAR_PATTERN.test(v), {
      message: "externalRef contains a null byte or control character",
    }),
  sourceUrl: z
    .string()
    .max(SOURCE_URL_MAX_LENGTH)
    .refine(
      (v) => {
        if (!v.startsWith("https://")) return false;
        try {
          const parsed = new URL(v);
          return parsed.protocol === "https:" && parsed.hostname.length > 0;
        } catch {
          return false;
        }
      },
      { message: "sourceUrl must be a valid https:// URL" },
    )
    .optional(),
  sourceVersion: z
    .string()
    .min(1)
    .max(SOURCE_VERSION_MAX_LENGTH)
    .refine((v) => !FORBIDDEN_CHAR_PATTERN.test(v), {
      message: "sourceVersion contains a null byte or control character",
    }),
  sourceRevision: z.number().int().min(1),
  sourceUpdatedAt: z.string().datetime({ offset: true }).optional(),
  summary: z.record(z.string(), z.unknown()).optional(),
});

export type SourceBlockCreateInput = z.infer<typeof SourceBlockCreateSchema>;

export interface SourceBlockRecord {
  sourceSystem?: string | null | undefined;
  externalRef?: string | null | undefined;
  sourceUrl?: string | null | undefined;
  sourceVersion?: string | null | undefined;
  sourceRevision?: number | null | undefined;
  sourceUpdatedAt?: Date | string | null | undefined;
  closedAt?: Date | string | null | undefined;
}

export interface SourceBlockResponse {
  sourceSystem: string;
  externalRef?: string | null;
  sourceUrl?: string | null;
  sourceVersion: string | null;
  sourceRevision: number | null;
  sourceUpdatedAt: string | null;
}

export function isSupportedContractVersion(version: number): boolean {
  return (SUPPORTED_CONTRACT_VERSIONS as readonly number[]).includes(version);
}

/**
 * Formats the work item's source block for API responses.
 * Option C: externalRef and sourceUrl are returned ONLY when includeExternalRefAndUrl
 * is true (tenant admin or the owning service:<id> caller). Internal agents, customers,
 * and non-owning partner keys never receive them.
 */
export function formatSourceBlock(
  record: SourceBlockRecord,
  options: { includeExternalRefAndUrl: boolean },
): SourceBlockResponse | null {
  if (!record.sourceSystem) return null;
  const sourceUpdatedAt =
    record.sourceUpdatedAt instanceof Date
      ? record.sourceUpdatedAt.toISOString()
      : (record.sourceUpdatedAt ?? null);
  return {
    sourceSystem: record.sourceSystem,
    ...(options.includeExternalRefAndUrl
      ? {
          externalRef: record.externalRef ?? null,
          sourceUrl: record.sourceUrl ?? null,
        }
      : {}),
    sourceVersion: record.sourceVersion ?? null,
    sourceRevision: record.sourceRevision ?? null,
    sourceUpdatedAt,
  };
}

/**
 * Strips externalRef and sourceUrl from an entity instance payload when the
 * caller is not allowed to see them (Option C: tenant admin only for internal routes).
 */
export function applyInternalSourceVisibility<
  T extends { externalRef?: unknown; sourceUrl?: unknown },
>(record: T, roles: string[]): T {
  if (roles.includes("admin")) return record;
  const copy = { ...record };
  delete copy.externalRef;
  delete copy.sourceUrl;
  return copy;
}

export type SummaryValidationResult =
  | { ok: true; sanitized: Record<string, unknown> }
  | { ok: false; fields: Record<string, string> };

/**
 * Validates a source summary object against a workflow's declared copied-field list
 * and the §I size caps (4000 serialized chars per value, 16 KB total UTF-8 bytes).
 */
export function validateSummaryPayload(
  summary: Record<string, unknown>,
  allowedKeys: ReadonlyArray<string>,
): SummaryValidationResult {
  const allowed = new Set(allowedKeys);
  const errors: Record<string, string> = {};
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(summary)) {
    if (!allowed.has(key)) {
      errors[key] =
        `Field '${key}' is not in this workflow's copied_fields list`;
      continue;
    }
    const serialized: string | undefined = JSON.stringify(value);
    if (typeof serialized !== "string") {
      errors[key] = `Field '${key}' must be JSON-serializable`;
      continue;
    }
    if (serialized.length > SUMMARY_VALUE_MAX_CHARS) {
      errors[key] =
        `Field '${key}' exceeds the ${SUMMARY_VALUE_MAX_CHARS}-character limit`;
      continue;
    }
    sanitized[key] = value;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, fields: errors };
  }

  const totalBytes = Buffer.byteLength(JSON.stringify(sanitized), "utf8");
  if (totalBytes > SUMMARY_MAX_BYTES) {
    return {
      ok: false,
      fields: {
        summary: `summary exceeds the ${SUMMARY_MAX_BYTES}-byte limit`,
      },
    };
  }

  return { ok: true, sanitized };
}
