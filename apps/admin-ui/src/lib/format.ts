import i18next from "i18next";

// Some workflow seeds store the machine slug (e.g. "sales_pipeline_workflow")
// as `workflows.name` directly — there's no separate display label. Humanize
// it for presentation rather than showing the raw identifier.
export function humanizeWorkflowName(name: string): string {
  if (!/[_-]/.test(name)) return name;
  return name
    .replace(/[_-]+/g, " ")
    .replace(/\bworkflow\b/gi, "")
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

// Reads the short "5m ago" texts the platform-admin pages already have, so there is one set to translate.
export function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return i18next.t("platformAdmin.format.justNow");
  if (mins < 60)
    return i18next.t("platformAdmin.format.minutesAgo", { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24)
    return i18next.t("platformAdmin.format.hoursAgo", { count: hours });
  return i18next.t("platformAdmin.format.daysAgo", {
    count: Math.floor(hours / 24),
  });
}

// Must match apps/api/src/routes/entities/my-tickets.ts's toWorkflowSlug exactly
// (whitespace runs -> "-", then drop anything outside [a-z0-9-]): the API and
// the UI compare slugs derived from the same workflow name.
export function toWorkflowSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

export function singularize(plural: string): string {
  if (/[a-z]ies$/.test(plural)) return plural.replace(/ies$/, "y");
  if (/s$/i.test(plural)) return plural.replace(/s$/i, "");
  return plural;
}

// Keep every avatar caller aligned on one visible fallback for missing names.
export function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "U"
  );
}

/**
 * A `date` field's `YYYY-MM-DD` in the viewer's date format; null for anything else. `new Date` reads that
 * form as midnight UTC, which is the day before west of UTC and "5:30 AM" in India.
 */
export function formatDateOnly(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const d = new Date(`${value}T00:00:00`);
  return isNaN(d.getTime()) ? null : d.toLocaleDateString();
}

export interface AttachmentLike {
  id: string;
  originalName?: string;
}

export function formatFieldValue(
  value: unknown,
  fieldType?: string,
  attachments?: AttachmentLike[],
): string {
  if (value === null || value === undefined) return "—";
  if (fieldType === "file" || fieldType === "files") {
    const ids = Array.isArray(value) ? value : [value];
    const names = ids
      .filter((v): v is string => typeof v === "string")
      .map(
        (fid) => attachments?.find((a) => a.id === fid)?.originalName ?? fid,
      );
    return names.length > 0 ? names.join(", ") : "—";
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if ("amount" in obj && "currency" in obj)
      return `${String(obj.currency)} ${String(obj.amount)}`;
    return JSON.stringify(value);
  }
  return String(value);
}
