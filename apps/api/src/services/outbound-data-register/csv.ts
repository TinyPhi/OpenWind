import type { RegisterEntryView } from "./service.js";

/**
 * A cell starting with one of these characters is executed as a formula by
 * Excel/Sheets (CSV injection). Mirrors apps/admin-ui/src/pages/platform-admin/sandbox-handover-csv.ts.
 */
const FORMULA_TRIGGERS = ["=", "+", "-", "@", "\t", "\r"] as const;

export function neutralizeCsvCell(value: string): string {
  const safe = FORMULA_TRIGGERS.some((trigger) => value.startsWith(trigger))
    ? `'${value}`
    : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const CSV_HEADERS = [
  "Entry ID",
  "Flow Kind",
  "Flow ID",
  "Recipient Name",
  "Recipient Hosts",
  "Categories",
  "Purpose",
  "Data Subjects",
  "Receiver Keeps Copy",
  "Legal Basis",
  "Legal Basis Note",
  "Transfer Country",
  "Transfer Safeguard",
  "Note",
  "Status",
  "Created At",
  "Created By",
  "Retired At",
  "Retire Reason",
  "Supersedes",
] as const;

/**
 * Builds an RFC 4180 CSV with a UTF-8 BOM and formula-trigger neutralisation (spec R6).
 */
export function buildRegisterCsv(
  entries: readonly RegisterEntryView[],
): string {
  const rows: string[][] = [
    [...CSV_HEADERS],
    ...entries.map((e) => [
      e.id,
      e.flowKind,
      e.flowId,
      e.recipientName,
      e.recipientHosts.join("; "),
      e.categories.join("; "),
      e.purpose,
      e.dataSubjects.join("; "),
      e.receiverKeepsCopy ? "true" : "false",
      e.legalBasis ?? "legal basis not recorded",
      e.legalBasisNote ?? "",
      e.transferCountry ?? "",
      e.transferSafeguard ?? "",
      e.adminNote ?? "",
      e.status,
      e.createdAt,
      e.createdByDisplayName,
      e.retiredAt ?? "",
      e.retireReason ?? "",
      e.supersedesId ?? "",
    ]),
  ];
  return (
    "\uFEFF" +
    rows
      .map((row) => row.map((cell) => neutralizeCsvCell(cell)).join(","))
      .join("\r\n")
  );
}
