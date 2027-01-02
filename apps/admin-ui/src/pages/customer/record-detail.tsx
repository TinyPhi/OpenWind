import React, { useEffect, useMemo, useRef, useState } from "react";
import { useParams, Link, useNavigate, useLocation } from "react-router-dom";
import { useTranslation, Trans } from "react-i18next";
import type { TFunction } from "i18next";
import { fetchWithAuth, API_URL } from "../../lib/api.js";
import { NextSteps } from "../../components/next-steps.js";
import { NextStepDialog } from "../../components/next-step-dialog.js";
import {
  fetchNextSteps,
  type NextStep,
  type NextStepsAnswer,
} from "../../lib/next-steps.js";
import { closeListProps } from "../../lib/close-list-props.js";
import { fetchUsersShared } from "../../lib/use-users.js";
import { CoverageGapBadge } from "../../components/coverage-gap-badge.js";
import { NotificationFailureBadge } from "../../components/notification-failure-badge.js";
import { useEntityTypes, toTypeSlug } from "../../entity-type-context.js";
import { FieldInput } from "../../components/field-input.js";
import { userManager } from "../../authProvider.js";
import {
  showAlert,
  showConfirm,
} from "../../components/global-alert-dialog.js";
import { useFileUpload } from "../../hooks/use-file-upload.js";
import { useDebouncedCallback } from "../../hooks/use-debounce.js";
import { subscribeToTicketRoom } from "../../lib/notifications-client.js";
import {
  ALLOWED_ATTACHMENT_ACCEPT,
  type AttachmentFile,
  FileChip,
  FileCardRow,
  StagedFileChip,
  AttachmentUploadZone,
  FilePreviewModal,
} from "../../components/file-attachment.js";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogClose,
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
  Button,
  DIALOG_CONTENT_RESET,
} from "@platform/ui";
import {
  OriginTag,
  OriginHeaderPill,
  OriginDetailLine,
  type Origin,
} from "../../components/origin-tag.js";
import { TicketLabelsPanel } from "../../components/ticket-labels-panel.js";
import {
  SeverityBadge,
  SeverityDropdown,
  DEFAULT_SEVERITY,
  SEVERITY_LABEL,
  SEVERITY_LEVELS,
  type Severity,
} from "../../components/severity-tag.js";
import {
  formatDateOnly,
  formatFieldValue,
  initials,
} from "../../lib/format.js";
import { historyStartsAfterRecord } from "../../lib/history-consistency.js";
import { EntityRefValue } from "../../components/entity-ref-value.js";
import { rolesFromProfile } from "../../lib/identity-claims.js";

type EntityField = {
  id: string;
  name: string;
  label: string;
  fieldType: string;
  isSystem: boolean;
  isRequired: boolean;
  config: {
    options?: Array<string | { label: string; value: string; color?: string }>;
    allowedCurrencies?: string[];
    /** Engine-written (e.g. tender submitted_at): shown as text, never an input. */
    readOnly?: boolean;
    virtual?: boolean;
  };
};

/** An ISO instant as a datetime-local value in the browser's own timezone. */
function toLocalInputValue(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

type EntityInstance = {
  id: string;
  entityTypeId: string;
  workflowId: string | null;
  currentState: string | null;
  fields: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  assignedTo: string | null;
  dueDate: string | null;
  createdBy: string | null;
  parentId?: string | null;
  childCount?: number;
  canAddChildren?: boolean;
  deletedAt?: string | null;
  // docs/specs/third-party-api-origin-tagging.md — resolved server-side.
  // Absent/null = normal, human, in-app creation, no tag rendered.
  origin?: Origin;
  // docs/specs/ticket-severity-and-tags.md — null only for tickets created
  // before this feature shipped (§V).
  severity?: Severity | null;
  // Resolved server-side from fields.team_id (get.ts) -- team_id is a plain
  // generic field on every entity type, so this is never trusted from
  // `fields` directly for display; null when no team_id is set.
  teamName?: string | null;
};
type EntityInstanceTag = {
  id: string;
  tagText: string;
  createdBy: string;
  createdAt: string;
};
type ChildInstance = {
  id: string;
  currentState: string | null;
  fields: Record<string, unknown>;
  assignedTo: string | null;
  dueDate: string | null;
  deletedAt: string | null;
  // Already present on every row GET /entities/:id/children returns (full
  // EntityInstance rows) — just untyped here until the table view needed them.
  createdBy: string | null;
  createdAt: string;
  origin?: Origin;
};
type Transition = {
  id: string;
  fromState: string;
  toState: string;
  label: string;
  requiresComment: boolean;
};
type WorkflowState = {
  id: string;
  name: string;
  label: string;
  color: string | null;
  isTerminal: boolean;
};
type WorkflowEvent = {
  id: string;
  fromState: string | null;
  toState: string;
  actorId: string;
  actorDisplayName?: string | null;
  comment: string | null;
  triggeredAt: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
  // docs/specs/third-party-api-origin-tagging.md R3/R5 — comments are
  // workflow_events rows, so this same type covers both the comment tag
  // and every other activity-timeline entry's tag.
  origin?: Origin;
};
type LinkedTicket = {
  relationId: string;
  targetId: string;
  title: string;
  typeSlug: string | null;
  workflowName: string | null;
  linkedAt: string;
  targetCreatedAt: string | null;
  targetCreatedBy: string | null;
  deleted: boolean;
};
type LinkCandidate = {
  id: string;
  workflowId: string;
  title: string;
  typeSlug: string | null;
};
type LinkWorkflowSummary = {
  workflowId: string;
  workflowName: string;
  accessibleTicketCount: number;
};
type OrgUser = {
  userId: string;
  email: string;
  displayName: string | null;
  loginName?: string;
};

type AccessLevel = "read_only" | "read_comment" | "read_write";
type AccessTag = "creator" | "assigned" | "mention" | "manual";

/* ── Field display ───────────────────────────────────────────── */
function FieldValue({
  value,
  fieldType,
  field,
  attachments,
  onPreviewFile,
}: {
  value: unknown;
  fieldType: string;
  field?: EntityField;
  attachments?: AttachmentFile[];
  onPreviewFile?: (file: AttachmentFile) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  if (value === null || value === undefined)
    return (
      <span className="rcd-muted">
        {fieldType === "formula" ? t("fieldInput.formulaNotCalculated") : "—"}
      </span>
    );
  if (fieldType === "file" || fieldType === "files") {
    // Stored as plain file-id string(s) - resolve against the entity's
    // already-loaded attachments list (same lookup pattern comment file
    // chips use) rather than rendering the raw id.
    const ids = Array.isArray(value) ? value : [value];
    const known = ids
      .filter((v): v is string => typeof v === "string")
      .map((fid) => attachments?.find((a) => a.id === fid))
      .filter((f): f is AttachmentFile => f !== undefined);
    if (known.length === 0) return <span className="rcd-muted">—</span>;
    return (
      <div className="cmt-file-chips">
        {known.map((file) => (
          <FileChip
            key={file.id}
            file={file}
            onPreview={onPreviewFile ?? (() => {})}
            canDelete={false}
          />
        ))}
      </div>
    );
  }
  if (fieldType === "boolean") {
    const bv = Boolean(value);
    return (
      <span className={`portal-bool-badge ${bv ? "yes" : "no"}`}>
        {bv ? t("recordDetail.yes") : t("recordDetail.no")}
      </span>
    );
  }
  if (fieldType === "date" || fieldType === "datetime") {
    const dateOnly = formatDateOnly(value);
    if (dateOnly !== null) return <span>{dateOnly}</span>;
    const d = new Date(value as string);
    return (
      <span>{isNaN(d.getTime()) ? String(value) : d.toLocaleString()}</span>
    );
  }
  if (fieldType === "currency" && typeof value === "object") {
    const cv = value as { amount?: unknown; currency?: unknown };
    if (cv.amount === null || cv.amount === undefined) {
      return <span>{String(cv.currency ?? "")} —</span>;
    }
    const amount = Number(cv.amount);
    const code = String(cv.currency ?? "");
    try {
      // Grouped digits and the currency symbol in the viewer's locale (₹46,600 rather than "INR 46600").
      return (
        <span>
          {new Intl.NumberFormat(undefined, {
            style: "currency",
            currency: code,
          }).format(amount)}
        </span>
      );
    } catch {
      // An unknown currency code makes Intl throw; fall back to the plain form.
      return (
        <span>
          {code} {String(cv.amount)}
        </span>
      );
    }
  }
  if (fieldType === "longtext") {
    // Keep the line breaks the user typed (one item per line stays one item per line).
    return <span style={{ whiteSpace: "pre-wrap" }}>{String(value)}</span>;
  }
  if ((fieldType === "enum" || fieldType === "multi_enum") && field) {
    const strVal = String(value);
    const opts = field.config.options ?? [];
    const match = opts.find(
      (o) => (typeof o === "string" ? o : o.value) === strVal,
    );
    const label = match
      ? typeof match === "string"
        ? match
        : match.label
      : strVal;
    const color = match && typeof match !== "string" ? match.color : undefined;
    return (
      <span
        className="portal-enum-badge"
        style={
          color
            ? {
                borderLeft: `3px solid ${color}`,
                background: `${color}18`,
                color,
              }
            : undefined
        }
      >
        {label}
      </span>
    );
  }
  if (fieldType === "entity_ref" && typeof value === "string") {
    return <EntityRefValue id={value} />;
  }
  return <span>{String(value)}</span>;
}

/* ── Field input (edit mode) ─────────────────────────────────── */
/* ── State badge with color ──────────────────────────────────── */
function StateBadge({
  stateName,
  allStates,
}: {
  stateName: string | null;
  allStates: WorkflowState[];
}): React.ReactElement {
  if (!stateName) return <span className="rcd-muted">—</span>;
  const stateObj = allStates.find((s) => s.name === stateName);
  const color = stateObj?.color ?? null;
  return (
    <span
      className="rcd-state-badge"
      style={
        color
          ? {
              background: `${color}20`,
              // An admin picks the colour, so it may be too light to read: the dot and the tint carry it.
              color: "var(--text-primary)",
              borderColor: `${color}55`,
            }
          : undefined
      }
    >
      <span
        className="rcd-state-dot"
        style={color ? { background: color } : undefined}
      />
      {stateObj?.label ?? stateName}
    </span>
  );
}

/* ── History event icon ──────────────────────────────────────── */
function HistoryIcon({
  type,
}: {
  type: "create" | "update" | "transition" | "comment";
}): React.ReactElement {
  if (type === "create") {
    return (
      <div className="rcd-tl-icon rcd-tl-icon-create">
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      </div>
    );
  }
  if (type === "update") {
    return (
      <div className="rcd-tl-icon rcd-tl-icon-update">
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
          <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
        </svg>
      </div>
    );
  }
  if (type === "comment") {
    return (
      <div className="rcd-tl-icon rcd-tl-icon-comment">
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
        </svg>
      </div>
    );
  }
  return (
    <div className="rcd-tl-icon rcd-tl-icon-transition">
      <svg
        width="11"
        height="11"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <polyline points="5 12 19 12" />
        <polyline points="13 6 19 12 13 18" />
      </svg>
    </div>
  );
}

/* ── Comment composer with @mention + file attachments ──────── */
// A validation failure's message is the generic "Request validation failed"; the reason is in
// its per-field list, so show that when there is one.
function commentErrorMessage(err: unknown, t: TFunction): string {
  if (!(err instanceof Error)) return t("recordDetail.commentPostFailed");
  const fields = (err as Error & { fields?: Array<{ message?: string }> })
    .fields;
  const reasons = (fields ?? [])
    .map((f) => f.message)
    .filter((m): m is string => typeof m === "string" && m !== "");
  if (reasons.length > 0) return reasons.join("; ");
  return err.message || t("recordDetail.commentPostFailed");
}
// The API's limit on a comment (apps/api/src/routes/entities/add-comment.ts). The composer
// sends the trimmed text, so the count here trims too.
const COMMENT_MAX_LENGTH = 4000;
// The counter appears once this few characters are left, like X's composer.
const COMMENT_COUNTER_FROM = 200;

function CommentComposer({
  users,
  replyTo,
  onCancel,
  onSubmit,
  placeholder,
  entityId,
  moduleSlug,
}: {
  users: OrgUser[];
  replyTo: WorkflowEvent | null;
  onCancel?: () => void;
  // Resolves true once posted, false if the user backed out (e.g. cancelled the access
  // dialog) — the text is kept then. Rejects if the post failed.
  onSubmit: (
    text: string,
    mentions: string[],
    replyTo: string | null,
    fileIds: string[],
  ) => Promise<boolean>;
  placeholder?: string;
  entityId: string;
  moduleSlug: string;
}): React.ReactElement {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionAnchor, setMentionAnchor] = useState(0);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionedIds, setMentionedIds] = useState<Set<string>>(new Set());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const leadingSpace = text.length - text.trimStart().length;
  const remaining = COMMENT_MAX_LENGTH - text.trim().length;
  const overLimit = remaining < 0;
  // Where the red part starts. The count is in UTF-16 units, as the API's is, so the limit can
  // fall inside an emoji; start the red part at the emoji then, rather than splitting it.
  let overflowAt = leadingSpace + COMMENT_MAX_LENGTH;
  if (/[\uD800-\uDBFF]/.test(text.charAt(overflowAt - 1))) overflowAt -= 1;
  const {
    stagedFiles,
    addFiles,
    removeFile,
    clearFiles,
    pendingCount,
    cleanFileIds,
  } = useFileUpload({ entityId, moduleSlug });

  const mentionResults =
    mentionQuery !== null
      ? users
          .filter((u) => {
            const q = mentionQuery.toLowerCase();
            return (
              (u.displayName ?? "").toLowerCase().includes(q) ||
              u.email.toLowerCase().includes(q)
            );
          })
          .slice(0, 6)
      : [];

  function handleInput(e: React.ChangeEvent<HTMLTextAreaElement>): void {
    const val = e.target.value;
    setText(val);
    setSubmitError(null);
    const cursor = e.target.selectionStart;
    const atMatch = /@([\w.]*)$/.exec(val.slice(0, cursor));
    if (atMatch) {
      setMentionQuery(atMatch[1] ?? "");
      setMentionAnchor(atMatch.index);
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (mentionQuery !== null && mentionResults.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIdx((i) => Math.min(i + 1, mentionResults.length - 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIdx((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const u = mentionResults[mentionIdx];
        if (u) insertMention(u);
        return;
      }
      if (e.key === "Escape") {
        setMentionQuery(null);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void handleSubmit();
    }
  }

  function insertMention(u: OrgUser): void {
    const name = u.displayName ?? u.email;
    const before = text.slice(0, mentionAnchor);
    const after = text.slice(mentionAnchor).replace(/^@[\w.]*/, "");
    setText(`${before}@${name} ${after}`);
    setMentionedIds((prev) => new Set([...prev, u.userId]));
    setMentionQuery(null);
    textareaRef.current?.focus();
  }

  async function handleSubmit(): Promise<void> {
    if (!text.trim() || submitting || overLimit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const posted = await onSubmit(
        text.trim(),
        [...mentionedIds],
        replyTo?.id ?? null,
        cleanFileIds,
      );
      if (!posted) return;
      setText("");
      setMentionQuery(null);
      setMentionedIds(new Set());
      clearFiles();
    } catch (err) {
      // Keep the text so it can be fixed and posted again; before this the failure was silent.
      setSubmitError(commentErrorMessage(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cmt-composer">
      {replyTo && (
        <div className="cmt-reply-banner">
          <svg
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="9 14 4 9 9 4" />
            <path d="M20 20v-7a4 4 0 00-4-4H4" />
          </svg>
          {t("recordDetail.replyingTo")}{" "}
          <strong>
            {replyTo.actorDisplayName ?? replyTo.actorId.slice(0, 8) + "…"}
          </strong>
          {onCancel && (
            <button
              type="button"
              className="cmt-reply-cancel"
              onClick={onCancel}
            >
              ×
            </button>
          )}
        </div>
      )}
      <div className="cmt-input-wrap">
        {/* Mirrors the textarea's text behind it so the part past the limit can be painted
            red, as X does; a textarea cannot style part of its own text. */}
        <div ref={backdropRef} className="cmt-backdrop" aria-hidden="true">
          {overLimit ? (
            <>
              {text.slice(0, overflowAt)}
              <mark className="cmt-overflow">{text.slice(overflowAt)}</mark>
            </>
          ) : (
            text
          )}
          {/* Zero-width space: a trailing newline only takes up a line when something follows
              it, so without this the backdrop is a line short and drifts from the textarea. */}
          {"​"}
        </div>
        <textarea
          ref={textareaRef}
          className="cmt-textarea"
          rows={3}
          aria-invalid={overLimit || undefined}
          onScroll={(e) => {
            if (backdropRef.current) {
              backdropRef.current.scrollTop = e.currentTarget.scrollTop;
              backdropRef.current.scrollLeft = e.currentTarget.scrollLeft;
            }
          }}
          placeholder={placeholder ?? t("recordDetail.commentPlaceholder")}
          value={text}
          onChange={handleInput}
          onKeyDown={handleKeyDown}
          disabled={submitting}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files).filter((f) =>
              f.type.startsWith("image/"),
            );
            if (files.length) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
        />
        {mentionQuery !== null && mentionResults.length > 0 && (
          <div className="cmt-mention-dropdown">
            {mentionResults.map((u, i) => (
              <button
                key={u.userId}
                type="button"
                className={`cmt-mention-item ${i === mentionIdx ? "cmt-mention-item-active" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(u);
                }}
              >
                <span className="cmt-mention-avatar">
                  {(u.displayName ?? u.email).slice(0, 1).toUpperCase()}
                </span>
                <span>
                  <span className="cmt-mention-name">
                    {u.displayName ?? u.email}
                  </span>
                  <span className="cmt-mention-email">{u.email}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      {stagedFiles.length > 0 && (
        <div className="cmt-staged-files">
          {stagedFiles.map((f) => (
            <StagedFileChip key={f.fileId} file={f} onRemove={removeFile} />
          ))}
        </div>
      )}
      {submitError && (
        <div className="cmt-submit-error" role="alert">
          {submitError}
        </div>
      )}
      <div className="cmt-composer-footer">
        {overLimit ? (
          <span className="cmt-counter cmt-counter-over" role="status">
            {t("recordDetail.removeChars", { count: -remaining })}
          </span>
        ) : remaining <= COMMENT_COUNTER_FROM ? (
          <span className="cmt-counter" role="status">
            {t("recordDetail.charsLeft", { count: remaining })}
          </span>
        ) : (
          <span className="cmt-hint">{t("recordDetail.commentHint")}</span>
        )}
        <div className="cmt-footer-actions">
          <label
            className="cmt-attach-btn"
            title={t("recordDetail.attachFiles")}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
            </svg>
            <span>{t("recordDetail.attach")}</span>
            <input
              type="file"
              multiple
              accept={ALLOWED_ATTACHMENT_ACCEPT}
              style={{ display: "none" }}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length) {
                  void addFiles(files);
                  e.target.value = "";
                }
              }}
            />
          </label>
          <div className="cmt-footer-sep" />
          <button
            type="button"
            className="portal-btn-primary cmt-post-btn"
            disabled={
              !text.trim() || submitting || pendingCount > 0 || overLimit
            }
            title={
              pendingCount > 0
                ? t("recordDetail.waitingForScan")
                : overLimit
                  ? t("recordDetail.commentTooLong", {
                      max: COMMENT_MAX_LENGTH,
                    })
                  : undefined
            }
            onClick={() => void handleSubmit()}
          >
            {submitting ? (
              t("recordDetail.posting")
            ) : (
              <>
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="22" y1="2" x2="11" y2="13" />
                  <polygon points="22 2 15 22 11 13 2 9 22 2" />
                </svg>
                {t("recordDetail.post")}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Searchable assign dropdown ──────────────────────────────── */
function AssignDropdown({
  value,
  users,
  disabled,
  onChange,
  className,
  emptyLabel,
}: {
  value: string;
  users: OrgUser[];
  disabled?: boolean;
  onChange: (userId: string) => void;
  className?: string;
  /** What the trigger shows with no user picked, e.g. the ticket's team. */
  emptyLabel?: string;
}): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selectedUser = users.find((u) => u.userId === value);
  const filtered = search
    ? users.filter((u) => {
        const q = search.toLowerCase();
        return (
          (u.displayName ?? "").toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q)
        );
      })
    : users;

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    function onClickOutside(e: MouseEvent): void {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setSearch("");
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  function close(): void {
    setOpen(false);
    setSearch("");
  }

  function select(userId: string): void {
    onChange(userId);
    close();
    triggerRef.current?.focus();
  }

  return (
    <div
      ref={containerRef}
      className={`asgn-drop ${className ?? ""}`}
      {...closeListProps(open, close, triggerRef)}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`asgn-trigger ${open ? "asgn-trigger-open" : ""}`}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        {selectedUser ? (
          <>
            <span className="asgn-avatar">
              {(selectedUser.displayName ?? selectedUser.email)
                .slice(0, 1)
                .toUpperCase()}
            </span>
            <span className="asgn-name">
              {selectedUser.displayName ?? selectedUser.email}
            </span>
          </>
        ) : (
          <>
            <span className="asgn-avatar asgn-avatar-empty">?</span>
            <span className="asgn-name asgn-unassigned">
              {emptyLabel ?? t("recordDetail.unassigned")}
            </span>
          </>
        )}
        <svg
          className="asgn-chevron"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div className="asgn-menu">
          <div className="asgn-search-wrap">
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              ref={searchRef}
              className="asgn-search"
              placeholder={t("recordDetail.searchPeople")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="asgn-options">
            {/* Unassigned is allowed: the ticket stays on the records list under the
                "Unassigned" filter (docs/specs/mandatory-ticket-fields.md, 2026-10-19). */}
            <button
              type="button"
              className={`asgn-option ${!value ? "asgn-option-selected" : ""}`}
              onClick={() => select("")}
            >
              <span className="asgn-avatar asgn-avatar-empty">?</span>
              <span className="asgn-option-info">
                <span className="asgn-option-name">
                  {t("recordDetail.unassigned")}
                </span>
              </span>
              {!value && (
                <svg
                  className="asgn-check"
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              )}
            </button>
            {filtered.length === 0 && (
              <div className="asgn-empty">{t("recordDetail.noResults")}</div>
            )}
            {filtered.map((u) => (
              <button
                key={u.userId}
                type="button"
                className={`asgn-option ${value === u.userId ? "asgn-option-selected" : ""}`}
                onClick={() => select(u.userId)}
              >
                <span className="asgn-avatar">
                  {(u.displayName ?? u.email).slice(0, 1).toUpperCase()}
                </span>
                <span className="asgn-option-info">
                  <span className="asgn-option-name">
                    {u.displayName ?? u.email}
                  </span>
                  <span className="asgn-option-email">{u.email}</span>
                </span>
                {value === u.userId && (
                  <svg
                    className="asgn-check"
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Searchable state transition dropdown ────────────────────── */
function StateDropdown({
  currentState: current,
  allStates,
  transitions,
  disabled,
  onTransition,
}: {
  currentState: string | null;
  allStates: WorkflowState[];
  transitions: Transition[];
  disabled?: boolean;
  onTransition: (transition: Transition) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const stateObj = allStates.find((s) => s.name === current);
  const color = stateObj?.color ?? null;
  const available = transitions.filter((tr) => tr.fromState === current);

  useEffect(() => {
    if (!open) return;
    function onClickOutside(e: MouseEvent): void {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  if (!current) return <span className="rcd-muted">—</span>;

  return (
    <div
      ref={containerRef}
      className="asgn-drop"
      {...closeListProps(open, () => setOpen(false), triggerRef)}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`asgn-trigger asgn-trigger-state ${open ? "asgn-trigger-open" : ""}`}
        disabled={disabled === true || available.length === 0}
        onClick={() => setOpen((v) => !v)}
        title={
          available.length === 0
            ? t("recordDetail.noTransitions")
            : t("recordDetail.changeState")
        }
      >
        <span
          className="rcd-state-dot"
          style={color ? { background: color } : undefined}
        />
        <span className="asgn-name">{stateObj?.label ?? current}</span>
        {available.length > 0 && (
          <svg
            className="asgn-chevron"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        )}
      </button>

      {open && available.length > 0 && (
        <div className="asgn-menu">
          <div className="asgn-menu-label">{t("recordDetail.moveTo")}</div>
          <div className="asgn-options">
            {available.map((tr) => {
              const toState = allStates.find((s) => s.name === tr.toState);
              const toColor = toState?.color ?? null;
              return (
                <button
                  key={tr.id}
                  type="button"
                  className="asgn-option"
                  onClick={() => {
                    setOpen(false);
                    onTransition(tr);
                  }}
                >
                  <span
                    className="rcd-state-dot"
                    style={toColor ? { background: toColor } : undefined}
                  />
                  <span className="asgn-option-info">
                    <span className="asgn-option-name">
                      {tr.label !== ""
                        ? tr.label
                        : (toState?.label ?? tr.toState)}
                    </span>
                    {tr.requiresComment && (
                      <span className="asgn-option-email">
                        {t("recordDetail.commentRequired")}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// docs/specs/ticket-severity-and-tags.md R4 — deterministic per-tag color
// (same tag text always gets the same hue, so it stays recognizable across
// tickets) rather than truly random-per-render, which would flicker on
// every re-fetch/re-render. Bold, fully-opaque background; text color
// picked (pure white or black) by the background's actual luminance so it
// always reads clearly, rather than assuming light or dark per hue.
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  s /= 100;
  l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const [rl, gl, bl] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return (
    0.2126 * (rl as number) + 0.7152 * (gl as number) + 0.0722 * (bl as number)
  );
}

function tagColor(text: string): { bg: string; border: string; fg: string } {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  const sat = 68;
  const light = 48;
  const rgb = hslToRgb(hue, sat, light);
  const fg = relativeLuminance(rgb) > 0.4 ? "#000000" : "#ffffff";
  return {
    bg: `hsl(${hue}, ${sat}%, ${light}%)`,
    border: `hsl(${hue}, ${sat}%, ${Math.max(light - 12, 0)}%)`,
    fg,
  };
}

const TERMINAL_SCAN_STATUSES = new Set([
  "clean",
  "quarantined",
  "scan_failed",
  "unscanned",
]);

// The most rows the children and relations lists return in one page.
const LIST_PAGE_SIZE = 100;

/** Reads a cursor-paginated list to its end, so counts and progress cover every row. */
async function fetchAllPages<T extends { id: string }>(
  url: string,
): Promise<T[]> {
  // Keyed by id: a cursor holds milliseconds, so the API can list its last row again on the next page.
  const rows = new Map<string, T>();
  let cursor: string | null | undefined;
  do {
    const res = (await fetchWithAuth(
      `${url}${url.includes("?") ? "&" : "?"}limit=${LIST_PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    )) as { data?: T[]; nextCursor?: string | null };
    for (const row of res.data ?? []) rows.set(row.id, row);
    if (res.nextCursor === cursor) break; // no progress: do not ask for the same page forever
    cursor = res.nextCursor;
  } while (cursor);
  return [...rows.values()];
}

/**
 * Poll GET /files/:id/status until the AV scan reaches a terminal state.
 * POST /entities/:id/attachments (which writes the file_attached history
 * event) requires scan_status === "clean", but the scan runs async right
 * after upload — callers must wait for it here rather than calling
 * /attachments immediately, or the history event silently never gets written.
 */
async function pollFileScanStatus(
  fileId: string,
  { intervalMs = 2000, timeoutMs = 60_000 } = {},
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/files/${fileId}/status`,
      )) as { data: { scanStatus: string } };
      if (TERMINAL_SCAN_STATUSES.has(res.data.scanStatus)) {
        return res.data.scanStatus;
      }
    } catch {
      // transient — keep polling until the deadline
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return "scan_failed";
}

function AccessUserRow({
  user,
  isAdminOrAgent,
  isRecordDeleted,
  onChangeAccess,
}: {
  user: OrgUser & { level: AccessLevel; tag: AccessTag };
  isAdminOrAgent: boolean;
  isRecordDeleted: boolean;
  onChangeAccess: (payload: {
    userId: string;
    displayName: string;
    currentLevel: AccessLevel;
    isAssigned: boolean;
    isCreator: boolean;
  }) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const name = user.displayName ?? user.email;
  const userInitials = initials(name);
  const isCreator = user.tag === "creator";
  const isAssigned = user.tag === "assigned";

  // Badge text + colors
  let badgeLabel = t("recordDetail.badgeAccess");
  let badgeBg = "#f3f4f6";
  // Fixed like the background: a theme colour turns light in dark mode and becomes unreadable here.
  let badgeColor = "#4b5563";
  let badgeBorder = "#e5e7eb";
  if (isCreator) {
    badgeLabel = t("recordDetail.badgeCreator");
    badgeBg = "#ede9fe";
    badgeColor = "#7c3aed";
    badgeBorder = "#c4b5fd";
  } else if (isAssigned) {
    badgeLabel = t("recordDetail.badgeAssigned");
    badgeBg = "var(--accent-color, #6366f1)18";
    badgeColor = "var(--accent-color, #6366f1)";
    badgeBorder = "var(--accent-color, #6366f1)40";
  } else if (user.level === "read_comment") {
    badgeLabel = t("recordDetail.badgeComment");
    badgeBg = "#eff6ff";
    badgeColor = "#2563eb";
    badgeBorder = "#bfdbfe";
  } else if (user.level === "read_only") {
    badgeLabel = t("recordDetail.badgeReadOnly");
    badgeBg = "#f9fafb";
    badgeColor = "#6b7280";
    badgeBorder = "#d1d5db";
  }

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "8px 10px",
        background: "var(--bg-card, #ffffff)",
        border: "1px solid var(--border-color, #e5e7eb)",
        borderRadius: "8px",
      }}
    >
      <span
        style={{
          flexShrink: 0,
          width: "32px",
          height: "32px",
          borderRadius: "50%",
          background: isCreator ? "#7c3aed" : "var(--accent-color, #4f46e5)",
          color: "#fff",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "12px",
          fontWeight: 700,
        }}
      >
        {userInitials}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: "13px",
            fontWeight: 600,
            color: "var(--text-primary, #111827)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {name}
        </div>
        {user.displayName && (
          <div
            style={{
              fontSize: "12px",
              color: "var(--text-muted, #6b7280)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {user.email}
          </div>
        )}
      </div>
      <span
        style={{
          flexShrink: 0,
          fontSize: "12px",
          fontWeight: 600,
          padding: "2px 6px",
          borderRadius: "4px",
          background: badgeBg,
          color: badgeColor,
          border: `1px solid ${badgeBorder}`,
          textTransform: "uppercase",
          letterSpacing: "0.04em",
        }}
      >
        {badgeLabel}
      </span>
      {/* Edit access button — hidden for creator and assignee:
          both are virtual entries synthesized by get-access.ts
          (always read_write, no real __accessUsers row), so
          update-access.ts/revoke-access.ts 404 on them —
          there's nothing to update or revoke. */}
      {isAdminOrAgent && !isRecordDeleted && !isCreator && !isAssigned && (
        <button
          type="button"
          title={t("recordDetail.changeAccess")}
          onClick={() =>
            onChangeAccess({
              userId: user.userId,
              displayName: name,
              currentLevel: user.level,
              isAssigned,
              isCreator,
            })
          }
          className="record-access-remove-btn"
          style={{
            flexShrink: 0,
            background: "none",
            border: "1px solid",
            borderRadius: "5px",
            cursor: "pointer",
            padding: "3px 5px",
            fontSize: "14px",
            lineHeight: 1,
          }}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════ */
/**
 * One ticket per mounted page. Moving between tickets (parent chip, linked ticket, sub-task) keeps the
 * same route element, so without the key a half-made edit of one ticket stays open on the next and saves there.
 */
export function CustomerRecordDetail(): React.ReactElement {
  const { id } = useParams<{ id: string }>();
  return <RecordDetailPage key={id} />;
}

function RecordDetailPage(): React.ReactElement {
  const { t } = useTranslation();
  const { typeSlug, id } = useParams<{ typeSlug: string; id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [recordNotice, setRecordNotice] = useState<string | null>(
    (location.state as { notice?: string } | null)?.notice ?? null,
  );
  const { getTypeBySlug, getTypeById } = useEntityTypes();
  const entityType = typeSlug ? getTypeBySlug(typeSlug) : undefined;
  const entityTypeId = entityType?.id;

  const [fields, setFields] = useState<EntityField[]>([]);
  const [record, setRecord] = useState<EntityInstance | null>(null);
  // getTypeBySlug does a naive first-match lookup — if two entity types
  // share a slug, it can resolve to the wrong one. Once the record itself
  // has loaded, its own entityTypeId is authoritative and overrides the
  // slug-derived guess (which only serves as the value for the very first
  // fetch, before we know which record we're looking at).
  const effectiveEntityTypeId = record?.entityTypeId ?? entityTypeId;
  const [comments, setComments] = useState<WorkflowEvent[]>([]);
  const [historyEvents, setHistoryEvents] = useState<WorkflowEvent[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [noAccess, setNoAccess] = useState(false);
  const [accessRequestState, setAccessRequestState] = useState<
    "idle" | "submitting" | "sent" | "error"
  >("idle");
  const [transitioning, setTransitioning] = useState<string | null>(null);
  const [stateModal, setStateModal] = useState<Transition | null>(null);
  const [comment, setComment] = useState("");
  const [transError, setTransError] = useState<string | null>(null);
  // ADR-033: what the caller can do next, from GET /entities/:id/next-steps.
  const [nextSteps, setNextSteps] = useState<NextStepsAnswer | null>(null);
  const [nextStepsLoading, setNextStepsLoading] = useState(false);
  const [nextStepsError, setNextStepsError] = useState(false);
  const [nextStepsNotice, setNextStepsNotice] = useState<string | null>(null);
  const [activeStep, setActiveStep] = useState<NextStep | null>(null);
  const [stepBusy, setStepBusy] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editValues, setEditValues] = useState<Record<string, unknown>>({});
  const [editAssignedTo, setEditAssignedTo] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editSeverity, setEditSeverity] = useState<Severity>(DEFAULT_SEVERITY);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [allStates, setAllStates] = useState<WorkflowState[]>([]);
  // docs/specs/state-override.md: the workflow's switch, and the admin-only dialog it enables.
  const [allowStateOverride, setAllowStateOverride] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideTarget, setOverrideTarget] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [overriding, setOverriding] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [transitions, setTransitions] = useState<Transition[]>([]);
  // What this viewer may do from the current state, from the role- and condition-aware
  // endpoint. null until loaded (or if the call fails): the full workflow list is the fallback,
  // and the server still refuses anything not permitted.
  const [permittedTransitions, setPermittedTransitions] = useState<
    Transition[] | null
  >(null);
  const [_maxChildDepth, setMaxChildDepth] = useState<number>(1);
  const [workflowCreatedBy, setWorkflowCreatedBy] = useState<string | null>(
    null,
  );
  const [workflowAssignedTo, setWorkflowAssignedTo] = useState<string[]>([]);
  const [currentState, setCurrentState] = useState("");
  const [users, setUsers] = useState<OrgUser[]>([]);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<
    "comments" | "history" | "subtasks" | "linked" | "access-requests"
  >("comments");
  const [quickAssigning, setQuickAssigning] = useState(false);
  const [quickSettingDueDate, setQuickSettingDueDate] = useState(false);
  const [dueDateInput, setDueDateInput] = useState("");
  const [dueDateInputError, setDueDateInputError] = useState<string | null>(
    null,
  );
  const debouncedQuickSetDueDate = useDebouncedCallback(
    (val: string) => void quickSetDueDate(val),
    400,
  );
  const [replyTo, setReplyTo] = useState<WorkflowEvent | null>(null);
  const [collapsedThreads, setCollapsedThreads] = useState<Set<string>>(
    new Set(),
  );
  const initializedCollapse = useRef(false);
  const activeTicketIdRef = useRef<string | null>(id ?? null);
  const commentsScrollRef = useRef<HTMLDivElement>(null);
  const historyScrollRef = useRef<HTMLDivElement>(null);
  const tabsScrollRef = useRef<HTMLDivElement>(null);
  // Drag-to-scroll for the tab bar (no visible scrollbar, mouse drag only —
  // touch/trackpad already scroll it natively via overflow-x).
  const tabsDrag = useRef({ dragging: false, startX: 0, startScrollLeft: 0 });

  function handleTabsMouseDown(e: React.MouseEvent<HTMLDivElement>): void {
    const el = tabsScrollRef.current;
    if (!el) return;
    tabsDrag.current = {
      dragging: true,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
    };
  }
  function handleTabsMouseMove(e: React.MouseEvent<HTMLDivElement>): void {
    const el = tabsScrollRef.current;
    if (!el || !tabsDrag.current.dragging) return;
    e.preventDefault();
    el.scrollLeft =
      tabsDrag.current.startScrollLeft - (e.clientX - tabsDrag.current.startX);
  }
  function endTabsDrag(): void {
    tabsDrag.current.dragging = false;
  }

  // File attachments
  const [attachments, setAttachments] = useState<AttachmentFile[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [previewFile, setPreviewFile] = useState<AttachmentFile | null>(null);
  const [attachUploading, setAttachUploading] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  // Child tickets state
  const [children, setChildren] = useState<ChildInstance[]>([]);
  const [childrenLoading, setChildrenLoading] = useState(false);
  const [parentRecord, setParentRecord] = useState<{
    id: string;
    title: string;
    typeSlug: string;
  } | null>(null);
  const [showCreateChild, setShowCreateChild] = useState(false);
  const [newChildTitle, setNewChildTitle] = useState("");
  const [newChildAssignedTo, setNewChildAssignedTo] = useState("");
  const [newChildDueDate, setNewChildDueDate] = useState("");
  const [newChildDescription, setNewChildDescription] = useState("");
  const [newChildRemark, setNewChildRemark] = useState("");
  const [newChildSeverity, setNewChildSeverity] =
    useState<Severity>(DEFAULT_SEVERITY);
  const [creatingChild, setCreatingChild] = useState(false);
  const [createChildError, setCreateChildError] = useState<string | null>(null);
  const [childNotice, setChildNotice] = useState<string | null>(null);
  const [archiveConfirm, setArchiveConfirm] = useState<{
    childCount: number;
  } | null>(null);

  // Linked tickets state — cross-workflow reference links (docs/specs/ticket-reference-linking.md).
  // Unlike child tickets, these carry no workflow coupling: just navigation.
  const [linkedTickets, setLinkedTickets] = useState<LinkedTicket[]>([]);
  const [linkedTicketsLoading, setLinkedTicketsLoading] = useState(false);
  const [showLinkModal, setShowLinkModal] = useState(false);
  // Link picker is workflow-first: pick a workflow card, then a ticket within
  // it, then confirm — smoother than searching a flat list of every
  // accessible ticket across every workflow at once.
  const [linkStep, setLinkStep] = useState<"workflows" | "tickets">(
    "workflows",
  );
  const [linkWorkflows, setLinkWorkflows] = useState<LinkWorkflowSummary[]>([]);
  const [linkTicketsByWorkflow, setLinkTicketsByWorkflow] = useState<
    Record<string, LinkCandidate[]>
  >({});
  const [selectedLinkWorkflow, setSelectedLinkWorkflow] =
    useState<LinkWorkflowSummary | null>(null);
  const [pendingLinkTarget, setPendingLinkTarget] =
    useState<LinkCandidate | null>(null);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkCandidatesLoading, setLinkCandidatesLoading] = useState(false);
  const [linkSubmitting, setLinkSubmitting] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [unlinkConfirm, setUnlinkConfirm] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  // Access list — persisted from API as {userId, level, tag}[]
  type AccessEntry = { userId: string; level: AccessLevel; tag: AccessTag };
  const [accessList, setAccessList] = useState<AccessEntry[]>([]);

  // docs/specs/ticket-severity-and-tags.md — tags (T14). Adding a tag opens
  // via the kebab menu into a small modal (matching the redesign request:
  // the always-visible tags row on the card only shows existing tags +
  // remove buttons, not an inline add box).
  const [tags, setTags] = useState<EntityInstanceTag[]>([]);
  const [tagsLoading, setTagsLoading] = useState(false);
  const [tagModalOpen, setTagModalOpen] = useState(false);
  const [newTagText, setNewTagText] = useState("");
  const [addingTag, setAddingTag] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);
  const [removingTagId, setRemovingTagId] = useState<string | null>(null);
  const [settingSeverity, setSettingSeverity] = useState(false);

  // Access change modal (revoke / change level)
  const [accessChangeModal, setAccessChangeModal] = useState<{
    userId: string;
    displayName: string;
    currentLevel: AccessLevel;
    isAssigned: boolean;
    isCreator: boolean;
  } | null>(null);
  const [accessChangeSelection, setAccessChangeSelection] = useState<
    AccessLevel | "remove"
  >("read_comment");
  const [accessChangeSaving, setAccessChangeSaving] = useState(false);

  // Pending mention-grant: comment waiting for access level confirmation
  // Settles the composer's pending post once the mention-grant dialog is answered: true when
  // posted, false when cancelled, rejected with the API error when the post failed.
  const mentionGrantSettleRef = useRef<{
    resolve: (posted: boolean) => void;
    reject: (err: unknown) => void;
  } | null>(null);
  // Leaving the page with the dialog open: settle the composer's pending post as not posted.
  useEffect(
    () => () => {
      mentionGrantSettleRef.current?.resolve(false);
      mentionGrantSettleRef.current = null;
    },
    [],
  );
  const [pendingMentionGrant, setPendingMentionGrant] = useState<{
    text: string;
    mentions: string[]; // all mention userIds
    replyTo: string | null;
    newUsers: OrgUser[]; // users without existing access
    selectedLevel: AccessLevel; // level to grant new users
    fileIds?: string[];
  } | null>(null);
  const [currentUserRoles, setCurrentUserRoles] = useState<string[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [oidcLoaded, setOidcLoaded] = useState(false);
  const accessDeniedTitleRef = useRef<HTMLHeadingElement>(null);

  // Access requests
  type AccessRequest = {
    id: string;
    requesterId: string;
    requestedLevel: AccessLevel;
    status: "pending" | "approved" | "rejected";
    resolvedBy: string | null;
    resolvedAt: string | null;
    createdAt: string;
  };
  const [accessReqList, setAccessReqList] = useState<AccessRequest[]>([]);
  const [accessReqLoaded, setAccessReqLoaded] = useState(false);
  // The list endpoint 404s for plain requesters (owner/admin only), so their
  // own status can't come from accessReqList: it is set locally on submit and
  // from the websocket event instead.
  const [myReqOverrideState, setMyReqOverrideState] = useState<{
    recordId: string | undefined;
    status: AccessRequest["status"];
  } | null>(null);
  // Scoped to the record so it can't leak when navigating between records.
  const myReqStatusOverride =
    myReqOverrideState !== null && myReqOverrideState.recordId === id
      ? myReqOverrideState.status
      : null;
  const setMyReqStatusOverride = (status: AccessRequest["status"]): void =>
    setMyReqOverrideState({ recordId: id, status });
  const [requestingAccess, setRequestingAccess] = useState(false);
  const [confirmReqLevel, setConfirmReqLevel] = useState<AccessLevel | null>(
    null,
  );
  // resolve popup
  const [resolveModal, setResolveModal] = useState<{
    reqId: string;
    requesterId: string;
    currentRequestedLevel: AccessLevel;
  } | null>(null);
  const [resolveLevel, setResolveLevel] = useState<AccessLevel>("read_comment");
  const [resolveSaving, setResolveSaving] = useState(false);

  // Ticket alerts (docs/specs/ticket-alerts.md, R10)
  type TicketAlertScope = "me" | "all";
  type TicketAlert = {
    id: string;
    note: string;
    fireAt: string;
    scope: TicketAlertScope;
    status: "pending" | "fired" | "cancelled";
    firedAt: string | null;
    createdBy: string;
  };
  const [alertsModalOpen, setAlertsModalOpen] = useState(false);
  const [kebabMenuOpen, setKebabMenuOpen] = useState(false);
  const [alerts, setAlerts] = useState<TicketAlert[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [alertFormNote, setAlertFormNote] = useState("");
  const [alertFormFireAt, setAlertFormFireAt] = useState("");
  const [alertFormScope, setAlertFormScope] = useState<TicketAlertScope>("me");
  const [editingAlertId, setEditingAlertId] = useState<string | null>(null);
  const [alertSaving, setAlertSaving] = useState(false);
  useEffect(() => {
    userManager
      .getUser()
      .then((u) => {
        if (!u) return;
        setCurrentUserRoles(rolesFromProfile(u.profile));
        // Inject the current user into the users list so their name always resolves,
        // even when the /users API treats them as a ghost entry (no email/displayName in DB).
        const sub = u.profile.sub as string | undefined;
        const name =
          (u.profile.name as string | undefined) ??
          (u.profile.preferred_username as string | undefined) ??
          (u.profile.email as string | undefined) ??
          null;
        const email = (u.profile.email as string | undefined) ?? "";
        if (sub) {
          setCurrentUserId(sub);
          setUsers((prev) => {
            if (prev.some((p) => p.userId === sub)) return prev;
            return [
              ...prev,
              {
                userId: sub,
                email,
                displayName: name,
                loginName: email || sub,
              },
            ];
          });
        }
        setOidcLoaded(true);
      })
      .catch(() => {
        setOidcLoaded(true);
      });
  }, []);
  // A workflow admin (this ticket's workflow creator, or in its assigned_to
  // list) gets the same full access as a global admin/agent — ticket edit,
  // access updates, sub-ticket creation, everything gated by isAdminOrAgent
  // below. Matches the backend (assertRecordWorkflowAccess et al.).
  const isWorkflowAdminOfParent =
    currentUserId !== null &&
    (currentUserId === workflowCreatedBy ||
      workflowAssignedTo.includes(currentUserId));
  const isAdminOrAgent =
    currentUserRoles.includes("admin") ||
    currentUserRoles.includes("agent") ||
    isWorkflowAdminOfParent;

  // Derived (not sticky) so an approved requester's overlay lifts as soon as a
  // refreshed access list includes them. It stays up across a failed silent
  // refresh only because loadRecord() keeps the last good accessList when
  // /access fails rather than replacing it with [].
  const accessDenied = useMemo(() => {
    if (!oidcLoaded || loading || isAdminOrAgent) return false;
    if (currentUserId === null) return false;
    if (accessList.length === 0) return false;
    return !accessList.some((e) => e.userId === currentUserId);
  }, [oidcLoaded, loading, isAdminOrAgent, currentUserId, accessList]);

  useEffect(() => {
    if (accessDenied) accessDeniedTitleRef.current?.focus();
  }, [accessDenied]);

  const myAccessReqStatus = useMemo<
    "none" | "pending" | "approved" | "rejected"
  >(() => {
    if (!currentUserId) return "none";
    const mine = accessReqList.find((r) => r.requesterId === currentUserId);
    return mine ? mine.status : (myReqStatusOverride ?? "none");
  }, [accessReqList, currentUserId, myReqStatusOverride]);

  // Current user's access entry (null for admins/agents — they bypass access list)
  const myAccessEntry =
    !isAdminOrAgent && currentUserId
      ? (accessList.find((e) => e.userId === currentUserId) ?? null)
      : null;
  // Can post comments: admin/agent always; user needs read_comment or read_write level
  const canComment =
    isAdminOrAgent ||
    myAccessEntry?.level === "read_comment" ||
    myAccessEntry?.level === "read_write";

  // Creator or assignee — may see and resolve access requests
  const isOwner =
    currentUserId !== null &&
    (record?.createdBy === currentUserId ||
      record?.assignedTo === currentUserId);

  // Link-ticket and sub-task creation: creator, assignee, workflow admin, or
  // global admin/agent (isAdminOrAgent covers the latter two) — everyone
  // else with mere read/comment access to the ticket must not get these.
  // NOT used for the field-edit gate below — that stays creator-only
  // (+admin/agent/workflow-admin), matching update.ts's deliberate exclusion
  // of the plain assignee from editing state/dueDate/assignedTo/fields (see
  // docs/specs/due-date.md).
  const canLinkOrCreateSubtask = isAdminOrAgent || isOwner;

  const isRecordCreator =
    currentUserId !== null && record?.createdBy === currentUserId;
  const canEditTicket = isAdminOrAgent || isRecordCreator;

  // Derived: true when viewing a child ticket (has a parent)
  const isChildTicket = !!record?.parentId;
  // The fields the details grid shows and edits: a child ticket only its due date and
  // description, any other record all of them -- except virtual fields, which have their own
  // built-in control (helpdesk's severity field mirrors the severity column).
  const editableFields = (
    isChildTicket
      ? fields.filter((f) => /^(due_?date|due|description|desc)$/i.test(f.name))
      : fields
  ).filter((f) => !f.config.virtual);

  // Child tickets use a fixed 3-state machine regardless of parent workflow
  const CHILD_TICKET_STATES: WorkflowState[] = [
    {
      id: "child-open",
      name: "open",
      label: t("recordDetail.childStateOpen"),
      color: "#6366f1",
      isTerminal: false,
    },
    {
      id: "child-in-progress",
      name: "in-progress",
      label: t("recordDetail.childStateInProgress"),
      color: "#f59e0b",
      isTerminal: false,
    },
    {
      id: "child-closed",
      name: "closed",
      label: t("recordDetail.childStateClosed"),
      color: "#10b981",
      isTerminal: true,
    },
  ];
  const effectiveStates = isChildTicket ? CHILD_TICKET_STATES : allStates;
  // Mirrors POST /entities/:id/override-state: a real admin, the workflow's switch on, a record
  // on a workflow, and not the record's own creator. The API enforces all of it.
  const canOverrideState =
    currentUserRoles.includes("admin") &&
    allowStateOverride &&
    !isChildTicket &&
    !record?.deletedAt &&
    !isRecordCreator;

  // The coverage-gap badge is for a ticket that still needs routing, so it is off
  // for a deleted ticket and for one in a terminal state. A ticket with a state
  // we cannot yet find in the workflow's states (still loading, or the lookup
  // failed) is treated as unknown and also gets no badge, so a closed ticket
  // never flashes one while the states load.
  const currentStateEntry = effectiveStates.find(
    (st) => st.name === record?.currentState,
  );
  const coverageBadgeEnabled =
    !!record &&
    !record.deletedAt &&
    (!record.currentState ||
      (currentStateEntry !== undefined && !currentStateEntry.isTerminal)) &&
    (currentUserRoles.includes("admin") || currentUserRoles.includes("agent"));

  // Unlike the coverage badge, a failed notification is still worth seeing on a
  // closed ticket, so only a deleted ticket and a non-staff viewer turn it off.
  const notificationBadgeEnabled =
    !!record &&
    !record.deletedAt &&
    (currentUserRoles.includes("admin") || currentUserRoles.includes("agent"));

  // Synthetic transitions for child tickets (direct state changes via PATCH, no workflow engine)
  const CHILD_TICKET_TRANSITIONS: Transition[] = [
    {
      id: "ct-open-inprogress",
      fromState: "open",
      toState: "in-progress",
      label: t("recordDetail.childActionStart"),
      requiresComment: false,
    },
    {
      id: "ct-open-closed",
      fromState: "open",
      toState: "closed",
      label: t("recordDetail.childActionClose"),
      requiresComment: false,
    },
    {
      id: "ct-inprogress-open",
      fromState: "in-progress",
      toState: "open",
      label: t("recordDetail.childActionReopen"),
      requiresComment: false,
    },
    {
      id: "ct-inprogress-closed",
      fromState: "in-progress",
      toState: "closed",
      label: t("recordDetail.childActionClose"),
      requiresComment: false,
    },
    {
      id: "ct-closed-open",
      fromState: "closed",
      toState: "open",
      label: t("recordDetail.childActionReopen"),
      requiresComment: false,
    },
    {
      id: "ct-closed-inprogress",
      fromState: "closed",
      toState: "in-progress",
      label: t("recordDetail.childActionRestart"),
      requiresComment: false,
    },
  ];
  const effectiveTransitions = isChildTicket
    ? CHILD_TICKET_TRANSITIONS
    : (permittedTransitions ?? transitions);

  // ADR-033: the answer replaces the state menu for a workflow record, so a step that needs a file or a
  // comment is never started without it. A child ticket has no workflow and keeps its own actions.
  const usesNextSteps = !isChildTicket && !!record?.workflowId;

  // Only the latest request may write state: a slower, older answer (the record changed state, or another
  // record was opened) must not overwrite a newer one.
  const nextStepsSeq = useRef(0);

  async function refreshNextSteps(): Promise<NextStepsAnswer | null> {
    if (!id || !usesNextSteps) return null;
    const seq = ++nextStepsSeq.current;
    setNextStepsLoading(true);
    setNextStepsError(false);
    try {
      const answer = await fetchNextSteps(id);
      if (seq === nextStepsSeq.current) setNextSteps(answer);
      return answer;
    } catch {
      if (seq === nextStepsSeq.current) setNextStepsError(true);
      return null;
    } finally {
      if (seq === nextStepsSeq.current) setNextStepsLoading(false);
    }
  }

  useEffect(() => {
    setNextStepsNotice(null);
    void refreshNextSteps();
  }, [id, usesNextSteps, record?.currentState]);

  async function takeStep(
    step: NextStep,
    values: Record<string, unknown>,
    userComment: string,
  ): Promise<void> {
    if (!id) return;
    const fromDialog = activeStep !== null;
    setStepBusy(true);
    setStepError(null);
    setTransError(null);
    let fieldsSaved = false;
    try {
      if (Object.keys(values).length > 0) {
        await fetchWithAuth(`${API_URL}/entities/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ fields: values }),
        });
        fieldsSaved = true;
        const fresh = await refreshNextSteps();
        // Without a fresh answer the page cannot tell whether a file passed its scan: stop, do not guess.
        if (fresh === null) throw new Error(t("nextSteps.loadFailed"));
        const again = fresh.steps.find(
          (s) => s.transitionId === step.transitionId,
        );
        // A file still being scanned is not yet filled: the dialog stays open and says so.
        if (
          again?.requirements.some((r) => r.kind === "field" && !r.satisfied)
        ) {
          setActiveStep(again);
          return;
        }
      }
      await fetchWithAuth(`${API_URL}/entities/${id}/transitions`, {
        method: "POST",
        body: JSON.stringify({
          transitionId: step.transitionId,
          ...(userComment ? { comment: userComment } : {}),
        }),
      });
      setActiveStep(null);
      setNextStepsNotice(null);
      setLoading(true);
      void loadRecord();
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : t("nextSteps.stepFailed");
      // The two requests are separate: say so, so the person does not enter the same values again.
      const message = fieldsSaved
        ? `${t("nextSteps.savedNotTaken")} ${reason}`
        : reason;
      if (fromDialog) setStepError(message);
      else setTransError(message);
      // R12: say what changed, from a fresh answer, instead of leaving stale buttons.
      await refreshNextSteps();
      setNextStepsNotice(t("nextSteps.changed"));
    } finally {
      setStepBusy(false);
    }
  }

  // Access control — derived from accessList (loaded upfront, no history needed)
  const creatorId = accessList.find((e) => e.tag === "creator")?.userId ?? null;
  const canChangeState =
    isAdminOrAgent ||
    (currentUserId !== null &&
      (currentUserId === creatorId || currentUserId === record?.assignedTo));
  const canChangeAssignedTo =
    isAdminOrAgent || (currentUserId !== null && currentUserId === creatorId);
  // Due date is locked to admin/agent + creator + workflow-admin, same as
  // Assigned To — the plain assignee is deliberately excluded, matching the
  // tightened API write gate in apps/api/src/routes/entities/update.ts.
  const canChangeDueDate = canChangeAssignedTo;

  // Creator/assignee get sub-task creation too, alongside admin/agent/
  // workflow-admin (isAdminOrAgent) — see canLinkOrCreateSubtask above.
  const canCreateChild = canLinkOrCreateSubtask;

  // docs/specs/ticket-severity-and-tags.md R3/R4/R5 — severity + tag-add use
  // the same "full access" model as canLinkOrCreateSubtask (creator OR
  // assignee OR workflow-admin OR global admin/agent) — NOT the tighter
  // canChangeAssignedTo/canChangeDueDate rule that deliberately excludes the
  // plain assignee. Tag *removal* is further gated per-tag by
  // canRemoveTag below (creator-lock, server-enforced regardless of what
  // the UI shows).
  const canChangeSeverity = isAdminOrAgent || isOwner;
  const canAddTag = isAdminOrAgent || isOwner;
  function canRemoveTag(tag: EntityInstanceTag): boolean {
    return isAdminOrAgent || tag.createdBy === currentUserId;
  }

  /**
   * Shows why an action on the page was refused. A 5xx is left out: fetchWithAuth already puts it in the
   * global banner.
   */
  function showActionError(
    err: unknown,
    fallback = t("recordDetail.saveFailed"),
  ): void {
    const status = (err as { status?: number } | undefined)?.status;
    if (status !== undefined && status >= 500) return;
    setTransError(err instanceof Error ? err.message : fallback);
  }

  async function handleAccessChange(): Promise<void> {
    if (!id || !accessChangeModal) return;
    setAccessChangeSaving(true);
    setTransError(null);
    try {
      const { userId: targetId } = accessChangeModal;
      if (accessChangeSelection === "remove") {
        await fetchWithAuth(`${API_URL}/entities/${id}/access/${targetId}`, {
          method: "DELETE",
        });
        setAccessList((prev) => prev.filter((e) => e.userId !== targetId));
        if (record?.assignedTo === targetId) {
          setRecord((prev) => (prev ? { ...prev, assignedTo: null } : prev));
        }
      } else {
        await fetchWithAuth(`${API_URL}/entities/${id}/access/${targetId}`, {
          method: "PATCH",
          body: JSON.stringify({ level: accessChangeSelection }),
        });
        setAccessList((prev) =>
          prev.map((e) =>
            e.userId === targetId
              ? { ...e, level: accessChangeSelection as AccessLevel }
              : e,
          ),
        );
        if (
          record?.assignedTo === targetId &&
          accessChangeSelection !== "read_write"
        ) {
          setRecord((prev) => (prev ? { ...prev, assignedTo: null } : prev));
        }
      }
    } catch (err) {
      showActionError(err);
    } finally {
      // Closed on failure too: the message is on the page behind it.
      setAccessChangeModal(null);
      setAccessChangeSaving(false);
    }
  }

  function toggleThread(id: string): void {
    setCollapsedThreads((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const getFieldLabel = (fieldName: string): string => {
    if (fieldName === "state" || fieldName === "currentState")
      return t("recordDetail.fieldState");
    if (fieldName === "assignedTo") return t("recordDetail.fieldAssignedTo");
    const found = fields.find((f) => f.name === fieldName);
    return found ? found.label : fieldName;
  };

  const getActorName = (actorId: string | null): string => {
    if (!actorId) return t("recordDetail.actorSystem");
    const u = users.find((user) => user.userId === actorId);
    if (!u) return actorId.slice(0, 8) + "…";
    // If displayName is the raw userId (UUID), fall through to email/loginName
    const display =
      u.displayName && u.displayName !== actorId ? u.displayName : null;
    return display ?? u.loginName ?? (u.email || actorId.slice(0, 8) + "…");
  };

  // Prefer backend-resolved display name; fall back to local users list when
  // backend could only resolve a truncated ID (ends with "…", no real name).
  const resolveActorName = (
    actorDisplayName: string | null | undefined,
    actorId: string | null,
  ): string => {
    const fromList = actorId ? getActorName(actorId) : null;
    // If backend gave us a real name (not just a truncated ID), prefer it.
    if (actorDisplayName && !actorDisplayName.endsWith("…"))
      return actorDisplayName;
    // If local users list has a real name, prefer that over the truncated ID.
    if (fromList && !fromList.endsWith("…")) return fromList;
    return actorDisplayName ?? fromList ?? t("recordDetail.actorUnknown");
  };

  function loadRecord(targetId: string | undefined = id): Promise<boolean> {
    if (!targetId) return Promise.resolve(false);
    setError(null);
    setNoAccess(false);
    // Fetch the record first — its own entityTypeId is authoritative, unlike
    // the slug-derived guess (which can resolve to the wrong entity type if
    // two share a slug). Fetching fields off the record's real entityTypeId,
    // sequentially rather than as a reactive dependency, avoids a setRecord(null)
    // → effectiveEntityTypeId flips back to the guess → re-fires effect loop.
    let recordFetchFailed = false;
    return fetchWithAuth(`${API_URL}/entities/${targetId}`)
      .catch((err: unknown) => {
        recordFetchFailed = true;
        throw err;
      })
      .then((recRes) => {
        if (activeTicketIdRef.current !== targetId) return null;
        const rec = (recRes as { data: EntityInstance }).data;
        return Promise.all([
          fetchWithAuth(`${API_URL}/entity-types/${rec.entityTypeId}/fields`),
          Promise.resolve(recRes),
          fetchUsersShared()
            .then((users) => ({ data: users }))
            .catch(() => ({ data: [] })),
          // A failed /access fetch maps to null (not an empty list) so the
          // setter below can tell "request failed" apart from "ticket
          // legitimately has no access entries" -- see setAccessList below.
          fetchWithAuth(`${API_URL}/entities/${targetId}/access`).catch(
            () => null,
          ),
        ]);
      })
      .then((results) => {
        if (!results || activeTicketIdRef.current !== targetId) return false;
        const [fieldsRes, recRes, usersRes, accessRes] = results;
        // isSystem means protected, not hidden (docs/specs/mandatory-ticket-fields.md R2):
        // the helpdesk ticket's title and other fields are system fields.
        setFields((fieldsRes as { data: EntityField[] }).data);
        setRecord((recRes as { data: EntityInstance }).data);
        const apiUsers =
          (
            usersRes as {
              data?: Array<{
                userId: string;
                email: string;
                displayName: string | null;
                loginName?: string;
              }>;
            }
          ).data ?? [];
        // Merge API users with any already-injected entries (e.g. current OIDC user)
        setUsers((prev) => {
          const apiIds = new Set(apiUsers.map((u) => u.userId));
          return [...apiUsers, ...prev.filter((u) => !apiIds.has(u.userId))];
        });
        // Keep the previous access list when /access failed. accessDenied is
        // derived from it, and loadRecord() also runs silently (live
        // comment.created push, manual refresh) -- overwriting with [] on a
        // transient failure would drop the Access Restricted overlay and
        // reveal the ticket to a denied user. The record-id reset effect
        // clears the list, so this can't carry one record's list onto another.
        if (accessRes !== null) {
          setAccessList((accessRes as { data?: AccessEntry[] }).data ?? []);
        }
        return true;
      })
      .catch((err: unknown) => {
        if (activeTicketIdRef.current !== targetId) return false;
        const status = (err as { status?: number } | undefined)?.status;
        if (recordFetchFailed && status === 404) {
          setNoAccess(true);
        } else {
          setError(
            err instanceof Error ? err.message : t("recordDetail.failedToLoad"),
          );
        }
        return false;
      })
      .finally(() => {
        if (activeTicketIdRef.current === targetId) {
          setLoading(false);
        }
      });
  }

  async function refreshAll(): Promise<void> {
    if (manualRefreshing) return;
    setManualRefreshing(true);
    try {
      const ok = await loadRecord();
      if (ok && activeTicketIdRef.current === id) {
        await Promise.all([
          refreshComments(),
          refreshAttachments(),
          loadChildren(),
          historyLoaded ? refreshHistory() : Promise.resolve(),
        ]);
      }
    } finally {
      setManualRefreshing(false);
    }
  }

  async function requestRecordAccess(): Promise<void> {
    if (!id) return;
    setAccessRequestState("submitting");
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/access-requests`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setAccessRequestState("sent");
    } catch {
      setAccessRequestState("error");
    }
  }

  async function loadComments(
    targetId: string | undefined = id,
  ): Promise<void> {
    if (!targetId) return;
    const res = await fetchWithAuth(
      `${API_URL}/entities/${targetId}/transitions/history?eventType=comment`,
    ).catch(() => ({ data: [] }));
    if (activeTicketIdRef.current === targetId) {
      setComments((res as { data?: WorkflowEvent[] }).data ?? []);
    }
  }

  async function loadHistory(targetId: string | undefined = id): Promise<void> {
    if (!targetId || historyLoaded) return;
    setHistoryLoading(true);
    try {
      const res = await fetchWithAuth(
        `${API_URL}/entities/${targetId}/transitions/history?eventType=history`,
      ).catch(() => ({ data: [] }));
      if (activeTicketIdRef.current === targetId) {
        setHistoryEvents((res as { data?: WorkflowEvent[] }).data ?? []);
        setHistoryLoaded(true);
      }
    } finally {
      if (activeTicketIdRef.current === targetId) {
        setHistoryLoading(false);
      }
    }
  }

  // Keep the debounced due-date input in sync with the loaded record —
  // skipped while a save is in flight so it doesn't clobber in-progress typing.
  useEffect(() => {
    if (quickSettingDueDate) return;
    setDueDateInput(record?.dueDate ? toLocalInputValue(record.dueDate) : "");
  }, [record?.dueDate, quickSettingDueDate]);

  // Collapse all parent threads on first load (and after a full reload)
  useEffect(() => {
    if (comments.length === 0) return;
    const parentIds = new Set(
      comments
        .map(
          (c) =>
            (c.metadata as { replyTo?: string | null } | undefined)?.replyTo ??
            null,
        )
        .filter((id): id is string => id !== null),
    );
    if (parentIds.size === 0) return;
    if (!initializedCollapse.current) {
      initializedCollapse.current = true;
      setCollapsedThreads(parentIds);
    }
  }, [comments]);

  // Auto-scroll comments to bottom when first loaded
  useEffect(() => {
    if (comments.length === 0) return;
    const el = commentsScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [comments]);

  // Auto-scroll history to bottom when first loaded
  useEffect(() => {
    if (!historyLoaded || historyEvents.length === 0) return;
    const el = historyScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [historyLoaded, historyEvents]);

  async function refreshComments(
    targetId: string | undefined = id,
  ): Promise<void> {
    await loadComments(targetId);
  }

  async function refreshHistory(
    targetId: string | undefined = id,
  ): Promise<void> {
    if (!targetId) return;
    setHistoryLoaded(false);
    setHistoryLoading(true);
    try {
      const res = await fetchWithAuth(
        `${API_URL}/entities/${targetId}/transitions/history?eventType=history`,
      ).catch(() => ({ data: [] }));
      if (activeTicketIdRef.current === targetId) {
        setHistoryEvents((res as { data?: WorkflowEvent[] }).data ?? []);
        setHistoryLoaded(true);
      }
    } finally {
      if (activeTicketIdRef.current === targetId) {
        setHistoryLoading(false);
      }
    }
  }

  async function refreshAttachments(
    targetId: string | undefined = id,
  ): Promise<void> {
    if (!targetId) return;
    setAttachmentsLoading(true);
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/entities/${targetId}/attachments`,
      )) as { data: AttachmentFile[] };
      if (activeTicketIdRef.current === targetId) {
        setAttachments(res.data);
      }
    } catch {
      /* best-effort */
    } finally {
      if (activeTicketIdRef.current === targetId) {
        setAttachmentsLoading(false);
      }
    }
  }

  async function loadChildren(
    targetId: string | undefined = id,
  ): Promise<void> {
    if (!targetId) return;
    setChildrenLoading(true);
    try {
      const rows = await fetchAllPages<ChildInstance>(
        `${API_URL}/entities/${targetId}/children`,
      ).catch(() => []);
      if (activeTicketIdRef.current === targetId) {
        setChildren(rows);
      }
    } finally {
      if (activeTicketIdRef.current === targetId) {
        setChildrenLoading(false);
      }
    }
  }

  function deriveTitle(inst: {
    id: string;
    fields: Record<string, unknown>;
  }): string {
    const titleField = ["subject", "title", "name"].find((k) => inst.fields[k]);
    return titleField
      ? String(inst.fields[titleField])
      : `#${inst.id.slice(0, 8)}`;
  }

  function slugForEntityType(entityTypeId: string): string | null {
    const et = getTypeById(entityTypeId);
    return et ? toTypeSlug(et.plural || et.name) : null;
  }

  async function resolveWorkflowName(
    workflowId: string,
    cache: Map<string, string | null>,
  ): Promise<string | null> {
    if (cache.has(workflowId)) return cache.get(workflowId) ?? null;
    try {
      const res = (await fetchWithAuth(
        `${API_URL}/workflows/${workflowId}`,
      )) as { data: { name: string } };
      cache.set(workflowId, res.data.name);
      return res.data.name;
    } catch {
      cache.set(workflowId, null);
      return null;
    }
  }

  async function loadLinkedTickets(): Promise<void> {
    if (!id) return;
    setLinkedTicketsLoading(true);
    try {
      type RelationRow = {
        id: string;
        toInstanceId: string;
        createdAt: string;
      };
      const rows = (
        await Promise.all(
          ["references", "referenced_by"].map((relationType) =>
            fetchAllPages<RelationRow>(
              `${API_URL}/entities/${id}/relations?relationType=${relationType}&direction=from`,
            ).catch(() => []),
          ),
        )
      ).flat();

      const workflowNameCache = new Map<string, string | null>();
      const resolved = await Promise.all(
        rows.map(async (row) => {
          try {
            const res = (await fetchWithAuth(
              `${API_URL}/entities/${row.toInstanceId}`,
            )) as { data: EntityInstance };
            const inst = res.data;
            const workflowName = inst.workflowId
              ? await resolveWorkflowName(inst.workflowId, workflowNameCache)
              : null;
            return {
              relationId: row.id,
              targetId: row.toInstanceId,
              title: deriveTitle(inst),
              typeSlug: slugForEntityType(inst.entityTypeId),
              workflowName,
              linkedAt: row.createdAt,
              targetCreatedAt: inst.createdAt,
              targetCreatedBy: inst.createdBy,
              deleted: !!inst.deletedAt,
            };
          } catch {
            // Target no longer resolvable (soft-deleted and inaccessible, or
            // removed) — still show the link, just marked unavailable (R7).
            return {
              relationId: row.id,
              targetId: row.toInstanceId,
              title: `#${row.toInstanceId.slice(0, 8)}`,
              typeSlug: null,
              workflowName: null,
              linkedAt: row.createdAt,
              targetCreatedAt: null,
              targetCreatedBy: null,
              deleted: true,
            };
          }
        }),
      );
      setLinkedTickets(resolved);
    } finally {
      setLinkedTicketsLoading(false);
    }
  }

  async function openLinkModal(): Promise<void> {
    setShowLinkModal(true);
    setLinkStep("workflows");
    setSelectedLinkWorkflow(null);
    setPendingLinkTarget(null);
    setLinkQuery("");
    setLinkError(null);
    setLinkCandidatesLoading(true);
    try {
      const res = (await fetchWithAuth(`${API_URL}/entities/my-tickets`)) as {
        data: {
          workflows: {
            workflowId: string;
            workflowName: string;
            accessibleTicketCount: number;
          }[];
          parentTickets: {
            id: string;
            workflowId: string;
            fields: Record<string, unknown>;
          }[];
          childTickets: {
            id: string;
            workflowId: string;
            fields: Record<string, unknown>;
          }[];
        };
      };
      const all = [...res.data.parentTickets, ...res.data.childTickets].filter(
        (tk) => tk.id !== id,
      );
      const byWorkflow: Record<string, LinkCandidate[]> = {};
      for (const tk of all) {
        if (!tk.workflowId) continue;
        (byWorkflow[tk.workflowId] ??= []).push({
          id: tk.id,
          workflowId: tk.workflowId,
          title: deriveTitle(tk),
          typeSlug: null,
        });
      }
      setLinkTicketsByWorkflow(byWorkflow);
      setLinkWorkflows(
        res.data.workflows.filter(
          (w) => (byWorkflow[w.workflowId] ?? []).length > 0,
        ),
      );
    } catch {
      setLinkTicketsByWorkflow({});
      setLinkWorkflows([]);
    } finally {
      setLinkCandidatesLoading(false);
    }
  }

  async function submitLink(toInstanceId: string): Promise<void> {
    if (!id || linkSubmitting) return;
    setLinkSubmitting(true);
    setLinkError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/references`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toInstanceId }),
      });
      setShowLinkModal(false);
      setPendingLinkTarget(null);
      void loadLinkedTickets();
    } catch (err) {
      setLinkError(
        err instanceof Error
          ? err.message
          : t("recordDetail.failedToCreateLink"),
      );
    } finally {
      setLinkSubmitting(false);
    }
  }

  async function unlinkTicket(relationId: string): Promise<void> {
    if (!id) return;
    setTransError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/entities/${id}/references/${relationId}`,
        {
          method: "DELETE",
        },
      );
      void loadLinkedTickets();
    } catch (err) {
      showActionError(err);
    } finally {
      setUnlinkConfirm(null);
    }
  }

  async function loadParentRecord(parentId: string): Promise<void> {
    try {
      const res = await fetchWithAuth(`${API_URL}/entities/${parentId}`).catch(
        () => null,
      );
      if (!res) return;
      const inst = (res as { data: EntityInstance }).data;
      const titleField = ["subject", "title", "name"].find(
        (k) => inst.fields[k],
      );
      const title = titleField
        ? String(inst.fields[titleField])
        : `#${parentId.slice(0, 8)}`;
      setParentRecord({ id: parentId, title, typeSlug: typeSlug ?? "" });
    } catch {
      /* best-effort */
    }
  }

  async function loadAccessRequests(
    targetId: string | undefined = id,
  ): Promise<void> {
    if (!targetId) return;
    try {
      const res = await fetchWithAuth(
        `${API_URL}/entities/${targetId}/access-requests`,
      );
      if (activeTicketIdRef.current === targetId) {
        const rows = (res as { data: AccessRequest[] }).data;
        setAccessReqList(rows);
      }
    } catch {
      if (activeTicketIdRef.current === targetId) {
        setAccessReqList([]);
      }
    } finally {
      if (activeTicketIdRef.current === targetId) {
        setAccessReqLoaded(true);
      }
    }
  }

  async function submitAccessRequest(
    level: AccessLevel = "read_comment",
  ): Promise<void> {
    if (!id || requestingAccess) return;
    setRequestingAccess(true);
    setTransError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/access-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestedLevel: level }),
      });
      setMyReqStatusOverride("pending");
      if (isOwner || isAdminOrAgent) void loadAccessRequests();
    } catch (err) {
      showActionError(err, t("recordDetail.requestFailed"));
    } finally {
      setRequestingAccess(false);
    }
  }

  async function resolveAccessRequest(
    reqId: string,
    action: "approve" | "reject",
    level: AccessLevel,
  ): Promise<void> {
    if (!id) return;
    setResolveSaving(true);
    setTransError(null);
    try {
      await fetchWithAuth(
        `${API_URL}/entities/${id}/access-requests/${reqId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, level }),
        },
      );
      setAccessReqList((prev) =>
        prev.map((r) =>
          r.id === reqId
            ? { ...r, status: action === "approve" ? "approved" : "rejected" }
            : r,
        ),
      );
      if (action === "approve") {
        const requesterId = accessReqList.find(
          (r) => r.id === reqId,
        )?.requesterId;
        if (requesterId) {
          setAccessList((prev) => {
            const existing = prev.find((e) => e.userId === requesterId);
            if (existing) {
              return prev.map((e) =>
                e.userId === requesterId ? { ...e, level } : e,
              );
            }
            return [...prev, { userId: requesterId, level, tag: "manual" }];
          });
        }
      }
    } catch (err) {
      showActionError(err);
    } finally {
      setResolveModal(null);
      setResolveSaving(false);
    }
  }

  function resetAlertForm(): void {
    setAlertFormNote("");
    setAlertFormFireAt("");
    setAlertFormScope("me");
    setEditingAlertId(null);
  }

  async function loadAlerts(options: { silent?: boolean } = {}): Promise<void> {
    if (!id) return;
    if (!options.silent) {
      setAlertsLoading(true);
      setAlertsError(null);
    }
    try {
      const res = (await fetchWithAuth(`${API_URL}/entities/${id}/alerts`)) as {
        data: TicketAlert[];
      };
      setAlerts(res.data);
    } catch (err) {
      // A silent background refresh failing (e.g. a transient network blip)
      // shouldn't blank the modal with an error over data the user can
      // already see — only surface it for the explicit/foreground load.
      if (!options.silent) {
        setAlertsError(
          err instanceof Error
            ? err.message
            : t("recordDetail.failedToLoadAlerts"),
        );
      }
    } finally {
      if (!options.silent) setAlertsLoading(false);
    }
  }

  // The Alerts modal has no live-push subscription of its own — the
  // notification bell's websocket client (notifications-client.ts) is a
  // single-subscriber singleton already claimed by notification-bell.tsx;
  // subscribing again here would silently steal its handler. Polling while
  // the modal is open is the safe way to keep this list from going stale
  // (e.g. showing "pending" after the alert has actually fired) without
  // touching that shared singleton.
  useEffect(() => {
    if (!alertsModalOpen) return;
    const interval = setInterval(() => {
      void loadAlerts({ silent: true });
    }, 15_000);
    return () => clearInterval(interval);
  }, [alertsModalOpen, id]);

  function openAlertsModal(): void {
    setKebabMenuOpen(false);
    resetAlertForm();
    setAlertsError(null);
    setAlerts([]);
    setAlertsModalOpen(true);
    void loadAlerts();
  }

  function startEditAlert(alert: TicketAlert): void {
    setEditingAlertId(alert.id);
    setAlertFormNote(alert.note);
    // datetime-local expects "YYYY-MM-DDTHH:mm" in local time, no timezone suffix.
    const local = new Date(alert.fireAt);
    const pad = (n: number): string => String(n).padStart(2, "0");
    setAlertFormFireAt(
      `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}`,
    );
    setAlertFormScope(alert.scope);
  }

  async function saveAlert(): Promise<void> {
    if (!id || !alertFormNote.trim() || !alertFormFireAt) return;
    setAlertSaving(true);
    setAlertsError(null);
    try {
      const fireAtIso = new Date(alertFormFireAt).toISOString();
      if (editingAlertId) {
        await fetchWithAuth(
          `${API_URL}/entities/${id}/alerts/${editingAlertId}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              note: alertFormNote.trim(),
              fireAt: fireAtIso,
              scope: alertFormScope,
            }),
          },
        );
      } else {
        await fetchWithAuth(`${API_URL}/entities/${id}/alerts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            note: alertFormNote.trim(),
            fireAt: fireAtIso,
            scope: alertFormScope,
          }),
        });
      }
      resetAlertForm();
      await loadAlerts();
    } catch (err) {
      setAlertsError(
        err instanceof Error
          ? err.message
          : t("recordDetail.failedToSaveAlert"),
      );
    } finally {
      setAlertSaving(false);
    }
  }

  async function cancelAlert(alertId: string): Promise<void> {
    if (!id) return;
    if (!(await showConfirm(t("recordDetail.cancelAlertConfirm")))) return;
    setAlertsError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/alerts/${alertId}`, {
        method: "DELETE",
      });
      if (editingAlertId === alertId) resetAlertForm();
      await loadAlerts();
    } catch (err) {
      setAlertsError(
        err instanceof Error
          ? err.message
          : t("recordDetail.failedToCancelAlert"),
      );
    }
  }

  async function createChild(): Promise<void> {
    if (!id || !effectiveEntityTypeId) return;
    // docs/specs/mandatory-ticket-fields.md R4: a sub-task needs the same four mandatory
    // values as a full ticket; the assignee is optional.
    const missing = [
      !newChildTitle.trim() && t("recordDetail.missingTitle"),
      !newChildDueDate && t("recordDetail.missingDueDate"),
      !newChildRemark.trim() && t("recordDetail.missingRemark"),
    ].filter((m): m is string => typeof m === "string");
    if (missing.length > 0) {
      setCreateChildError(
        t("recordDetail.fieldsRequired", {
          count: missing.length,
          fields: missing.join(", "),
        }),
      );
      return;
    }
    if (new Date(newChildDueDate).getTime() <= Date.now()) {
      setCreateChildError(t("recordDetail.dueDateFuture"));
      return;
    }
    setCreatingChild(true);
    setCreateChildError(null);
    try {
      const childFields: Record<string, string> = {
        title: newChildTitle.trim(),
      };
      if (newChildDescription.trim())
        childFields.description = newChildDescription.trim();
      const created = await fetchWithAuth(
        `${API_URL}/entities/${id}/children`,
        {
          method: "POST",
          body: JSON.stringify({
            entityTypeId: effectiveEntityTypeId,
            fields: childFields,
            ...(newChildAssignedTo ? { assignedTo: newChildAssignedTo } : {}),
            dueDate: new Date(newChildDueDate).toISOString(),
            remark: newChildRemark.trim(),
            severity: newChildSeverity,
          }),
        },
      );
      setNewChildTitle("");
      setNewChildAssignedTo("");
      setNewChildDueDate("");
      setNewChildDescription("");
      setNewChildRemark("");
      setNewChildSeverity(DEFAULT_SEVERITY);
      setShowCreateChild(false);
      const warnings = (created as { warnings?: unknown } | null)?.warnings;
      setChildNotice(
        Array.isArray(warnings) && warnings.includes("remark_comment_failed")
          ? t("recordDetail.subtaskRemarkCommentFailed")
          : null,
      );
      void loadChildren();
    } catch (err) {
      setCreateChildError(
        err instanceof Error
          ? err.message
          : t("recordDetail.failedToCreateSubtask"),
      );
    } finally {
      setCreatingChild(false);
    }
  }

  async function detachParent(): Promise<void> {
    if (!id) return;
    setTransError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/parent`, {
        method: "PATCH",
        body: JSON.stringify({ parentId: null }),
      });
      setParentRecord(null);
      void loadRecord();
    } catch (err) {
      showActionError(err);
    }
  }

  async function archiveRecord(confirmed = false): Promise<void> {
    if (!id) return;
    setArchiving(true);
    try {
      const url = confirmed
        ? `${API_URL}/entities/${id}/archive?confirm=true`
        : `${API_URL}/entities/${id}/archive`;
      const res = await fetchWithAuth(url, { method: "POST" });
      const body = res as {
        data: {
          requiresConfirm?: boolean;
          childCount?: number;
          archived?: boolean;
        };
      };
      if (body.data.requiresConfirm) {
        setArchiveConfirm({ childCount: body.data.childCount ?? 0 });
      } else {
        setArchiveConfirm(null);
        void loadRecord();
      }
    } catch (err) {
      setTransError(
        err instanceof Error ? err.message : t("recordDetail.archiveFailed"),
      );
    } finally {
      setArchiving(false);
    }
  }

  async function restoreRecord(): Promise<void> {
    if (!id) return;
    setRestoring(true);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/restore`, {
        method: "POST",
      });
      void loadRecord();
    } catch (err) {
      setTransError(
        err instanceof Error ? err.message : t("recordDetail.restoreFailed"),
      );
    } finally {
      setRestoring(false);
    }
  }

  async function doSubmitComment(
    text: string,
    mentionEntries: Array<{ userId: string; level: AccessLevel }>,
    replyTo: string | null,
    fileIds: string[],
  ): Promise<void> {
    if (!id) return;
    await fetchWithAuth(`${API_URL}/entities/${id}/comments`, {
      method: "POST",
      body: JSON.stringify({
        text,
        mentions: mentionEntries,
        replyTo,
        fileIds,
      }),
    });
    // Optimistically add newly-granted users to local access list
    for (const m of mentionEntries) {
      if (!accessList.some((e) => e.userId === m.userId)) {
        setAccessList((prev) => [
          ...prev,
          { userId: m.userId, level: m.level, tag: "mention" },
        ]);
      }
    }
    await refreshComments();
    if (fileIds.length > 0) await refreshAttachments();
  }

  async function submitComment(
    text: string,
    mentionIds: string[],
    replyTo: string | null,
    fileIds: string[] = [],
  ): Promise<boolean> {
    if (!id) return false;
    const existingIds = new Set(accessList.map((e) => e.userId));
    const newToAccess = mentionIds.filter((uid) => !existingIds.has(uid));
    if (newToAccess.length > 0) {
      const newUsers = users.filter((u) => newToAccess.includes(u.userId));
      // The composer waits for the dialog, so a failed or cancelled post keeps its text.
      return new Promise<boolean>((resolve, reject) => {
        mentionGrantSettleRef.current = { resolve, reject };
        setPendingMentionGrant({
          text,
          mentions: mentionIds,
          replyTo,
          newUsers,
          selectedLevel: "read_comment",
          fileIds,
        });
      });
    }
    // All mentioned users already have access — post directly
    const mentionEntries = mentionIds.map((uid) => {
      const existing = accessList.find((e) => e.userId === uid);
      return {
        userId: uid,
        level: (existing?.level ?? "read_comment") as AccessLevel,
      };
    });
    await doSubmitComment(text, mentionEntries, replyTo, fileIds);
    return true;
  }

  function cancelMentionGrant(): void {
    setPendingMentionGrant(null);
    mentionGrantSettleRef.current?.resolve(false);
    mentionGrantSettleRef.current = null;
  }

  useEffect(() => {
    // Clear all derived state immediately so the UI shows the spinner rather
    // than the previous record's data while the new one loads.
    const currentId = id ?? null;
    activeTicketIdRef.current = currentId;
    setLoading(true);
    setRecord(null);
    setComments([]);
    setChildren([]);
    setChildrenLoading(false);
    setLinkedTickets([]);
    setLinkedTicketsLoading(false);
    setHistoryEvents([]);
    setHistoryLoaded(false);
    setAttachments([]);
    setParentRecord(null);
    setError(null);
    setTags([]);
    // loadRecord() keeps the previous access list when /access fails, so it
    // must be cleared here or record A's list could gate record B.
    setAccessList([]);
    initializedCollapse.current = false;
    let canceled = false;
    if (!currentId) {
      setLoading(false);
      return;
    }

    void loadRecord(currentId).then((success) => {
      if (canceled || !success || activeTicketIdRef.current !== currentId)
        return;
      void Promise.all([
        loadComments(currentId),
        refreshAttachments(currentId),
        loadTags(currentId),
      ]);
    });
    return () => {
      canceled = true;
    };
  }, [id]);

  // Load access requests when owner (creator/assignee) or admin/agent — must
  // match the Access Requests tab's own visibility gate below, or an
  // admin/agent viewer never gets the initial/live list despite the tab
  // showing for them.
  useEffect(() => {
    if ((isOwner || isAdminOrAgent) && id) void loadAccessRequests(id);
  }, [isOwner, isAdminOrAgent, id]);

  // Ticket-room live updates (docs/specs/ticket-live-updates.md) — re-fetches
  // via the same REST calls a manual refresh would use, rather than
  // hand-splicing the push payload into state: the push only carries the
  // minimal comment/request fields, not the resolved actorDisplayName/mention
  // metadata the REST response already provides.
  useEffect(() => {
    if (!id) return;
    return subscribeToTicketRoom(id, (msg) => {
      if (msg.type === "comment.created" && msg.instanceId === id) {
        void refreshComments();
        // Also silently re-fetch the record itself (no setLoading(true) --
        // same pattern already used elsewhere in this file for background
        // refreshes). A ticket created via team-assign lands here already
        // unassigned (resolve_oncall resolves asynchronously); its own
        // system summary comment IS a comment.created event, so this is the
        // one signal that reliably fires right when assignedTo actually
        // changes -- without it, the page only picked up the new assignee
        // on a manual refresh (2026-09-22 fix).
        void loadRecord();
        return;
      }
      if (
        (msg.type === "access_request.created" ||
          msg.type === "access_request.updated") &&
        msg.instanceId === id
      ) {
        if (isOwner || isAdminOrAgent) void loadAccessRequests();
        if (msg.request.requestedBy === currentUserId) {
          setMyReqStatusOverride(msg.request.status);
        }
      }
    });
    // refreshComments/loadAccessRequests are intentionally omitted: both are
    // plain function declarations that only close over the stable `id` param
    // already in this deps array, not over any other per-render state — so
    // including them would force spurious resubscribes without changing
    // behavior. (PR #376 review L1; this repo's eslint config doesn't enable
    // react-hooks/exhaustive-deps, so no suppression comment is needed here.)
  }, [id, isOwner, isAdminOrAgent, currentUserId]);

  useEffect(() => {
    if (!record) return;
    void loadChildren();
    void loadLinkedTickets();
    if (record.parentId) {
      void loadParentRecord(record.parentId);
    } else {
      setParentRecord(null);
    }
  }, [record?.id, record?.parentId]);

  useEffect(() => {
    if (!record?.workflowId && !effectiveEntityTypeId) {
      setAllStates([]);
      return;
    }

    // entityId proves to the backend that this caller has legitimate read
    // access to a record in this workflow — required now that GET /workflows/:id
    // restricts non-workflow-admin callers (see apps/api/src/routes/workflows/get.ts).
    const wfUrl = record?.workflowId
      ? `${API_URL}/workflows/${record.workflowId}?${new URLSearchParams({ entityId: record.id }).toString()}`
      : `${API_URL}/workflows?${new URLSearchParams({ entityTypeId: effectiveEntityTypeId ?? "" }).toString()}`;

    fetchWithAuth(wfUrl)
      .then((res) => {
        const wf = record?.workflowId
          ? (
              res as {
                data: {
                  states: WorkflowState[];
                  transitions: Transition[];
                  maxChildDepth?: number;
                  createdBy?: string | null;
                  assignedTo?: string[] | null;
                  allowStateOverride?: boolean;
                };
              }
            ).data
          : ((
              res as {
                data?: Array<{
                  states?: WorkflowState[];
                  transitions?: Transition[];
                  maxChildDepth?: number;
                  createdBy?: string | null;
                  assignedTo?: string[] | null;
                }>;
              }
            ).data ?? [])[0];
        if (wf) {
          setAllStates(wf.states as WorkflowState[]);
          setTransitions(wf.transitions as Transition[]);
          setMaxChildDepth(
            (wf as { maxChildDepth?: number }).maxChildDepth ?? 1,
          );
          setWorkflowCreatedBy(wf.createdBy ?? null);
          setWorkflowAssignedTo(wf.assignedTo ?? []);
          setAllowStateOverride(
            (wf as { allowStateOverride?: boolean }).allowStateOverride ===
              true,
          );
        } else {
          setAllowStateOverride(false);
          setAllStates([]);
          setTransitions([]);
          setWorkflowCreatedBy(null);
          setWorkflowAssignedTo([]);
        }
      })
      .catch(() => {
        setAllStates([]);
      });
  }, [record?.workflowId, effectiveEntityTypeId]);

  // Refetched on every state change so the list always matches the current state.
  const permittedRecordId = record?.workflowId ? record.id : null;
  const permittedState = record?.currentState;
  useEffect(() => {
    setPermittedTransitions(null);
    if (!permittedRecordId) return;
    let cancelled = false;
    fetchWithAuth(`${API_URL}/entities/${permittedRecordId}/transitions`)
      .then((res) => {
        const data = (res as { data?: Transition[] }).data;
        if (!cancelled && Array.isArray(data)) setPermittedTransitions(data);
      })
      .catch(() => {
        // keep the workflow list; the server still enforces roles and conditions
      });
    return () => {
      cancelled = true;
    };
  }, [permittedRecordId, permittedState]);

  async function saveEdit(): Promise<void> {
    if (!id || !record) return;
    // docs/specs/mandatory-ticket-fields.md R1/R3: an edit can't remove a mandatory value.
    const missing = editableFields
      .filter((f) => f.isRequired && !f.config.readOnly)
      .filter((f) => {
        const v = editValues[f.name];
        return (
          v === undefined ||
          v === null ||
          (typeof v === "string" && v.trim() === "")
        );
      })
      .map((f) => f.label);
    if (!editDueDate) missing.push(t("recordDetail.missingDueDate"));
    if (missing.length > 0) {
      setSaveError(
        t("recordDetail.fieldsRequired", {
          count: missing.length,
          fields: missing.join(", "),
        }),
      );
      return;
    }
    // Only a changed due date must be in the future: an overdue ticket still saves other edits.
    const dueDateChanged =
      editDueDate !== (record.dueDate ? toLocalInputValue(record.dueDate) : "");
    if (dueDateChanged && new Date(editDueDate).getTime() <= Date.now()) {
      setSaveError(t("recordDetail.dueDateFuture"));
      return;
    }
    // Only a severity the user actually changed is sent: an older ticket with none shows
    // Medium here but isn't silently set to it. Sent first, so if it fails nothing is saved.
    const severityChanged =
      canChangeSeverity &&
      editSeverity !== (record.severity ?? DEFAULT_SEVERITY);
    setSaving(true);
    setSaveError(null);
    try {
      if (severityChanged) {
        await fetchWithAuth(`${API_URL}/entities/${id}/severity`, {
          method: "PATCH",
          body: JSON.stringify({ severity: editSeverity }),
        });
      }
      await fetchWithAuth(`${API_URL}/entities/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          fields: editValues,
          currentState,
          assignedTo: editAssignedTo || null,
          ...(dueDateChanged
            ? { dueDate: new Date(editDueDate).toISOString() }
            : {}),
        }),
      });
      setEditing(false);
      setLoading(true);
      // loadRecord() alone only refreshes fields/users/access - a file/files
      // field edit binds a new file to this entity, but without also
      // refreshing `attachments` the file-chip lookup in FieldValue keeps
      // resolving against the pre-edit list until a full page reload.
      void Promise.all([loadRecord(), refreshAttachments()]);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : t("recordDetail.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  }

  async function quickAssign(userId: string): Promise<void> {
    if (!id) return;
    setQuickAssigning(true);
    setTransError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ assignedTo: userId || null }),
      });
      void loadRecord();
    } catch (err) {
      showActionError(err);
    } finally {
      setQuickAssigning(false);
    }
  }

  async function quickSetSeverity(severity: Severity): Promise<void> {
    if (!id) return;
    setSettingSeverity(true);
    setTransError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/severity`, {
        method: "PATCH",
        body: JSON.stringify({ severity }),
      });
      void loadRecord();
    } catch (err) {
      showActionError(err);
    } finally {
      setSettingSeverity(false);
    }
  }

  async function loadTags(targetId: string | undefined = id): Promise<void> {
    if (!targetId) return;
    setTagsLoading(true);
    try {
      const res = await fetchWithAuth(`${API_URL}/entities/${targetId}/tags`);
      if (activeTicketIdRef.current === targetId) {
        setTags((res as { data?: EntityInstanceTag[] }).data ?? []);
      }
    } catch {
      /* ignore — tags panel just stays empty */
    } finally {
      if (activeTicketIdRef.current === targetId) {
        setTagsLoading(false);
      }
    }
  }

  async function addTag(): Promise<void> {
    const text = newTagText.trim();
    if (!id || !text || addingTag) return;
    setAddingTag(true);
    setTagError(null);
    try {
      const res = await fetchWithAuth(`${API_URL}/entities/${id}/tags`, {
        method: "POST",
        body: JSON.stringify({ tagText: text }),
      });
      const created = (res as { data: EntityInstanceTag }).data;
      setTags((prev) => [...prev, created]);
      setNewTagText("");
      setTagModalOpen(false);
    } catch (err) {
      setTagError(
        err instanceof Error ? err.message : t("recordDetail.failedToAddTag"),
      );
    } finally {
      setAddingTag(false);
    }
  }

  async function removeTag(tagId: string): Promise<void> {
    if (!id) return;
    setRemovingTagId(tagId);
    setTransError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/tags/${tagId}`, {
        method: "DELETE",
      });
      setTags((prev) => prev.filter((tg) => tg.id !== tagId));
    } catch (err) {
      showActionError(err);
    } finally {
      setRemovingTagId(null);
    }
  }

  async function quickSetDueDate(value: string): Promise<void> {
    if (!id) return;
    setQuickSettingDueDate(true);
    setTransError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          dueDate: value ? new Date(value).toISOString() : null,
        }),
      });
      await loadRecord();
    } catch (err) {
      showActionError(err);
    } finally {
      setQuickSettingDueDate(false);
    }
  }

  // datetime-local fires onChange per sub-field edit (year, month, day, hour,
  // minute), so saving immediately would send 2-5 PATCH requests per date
  // entered. Debounce the actual save; the input stays locally controlled so
  // typing feels instant.
  // docs/specs/mandatory-ticket-fields.md R3: a due date is never cleared or moved into the
  // past. An empty value (also what a half-typed date reads as) is simply not saved, and
  // either case drops a save still pending from an earlier keystroke.
  function handleDueDateInputChange(value: string): void {
    setDueDateInput(value);
    if (!value) {
      debouncedQuickSetDueDate.cancel();
      setDueDateInputError(null);
      return;
    }
    if (new Date(value).getTime() <= Date.now()) {
      debouncedQuickSetDueDate.cancel();
      setDueDateInputError(t("recordDetail.dueDateFuture"));
      return;
    }
    setDueDateInputError(null);
    debouncedQuickSetDueDate(value);
  }

  function restoreDueDateInputIfEmpty(): void {
    if (dueDateInput) return;
    setDueDateInput(record?.dueDate ? toLocalInputValue(record.dueDate) : "");
    setDueDateInputError(null);
  }

  const OVERRIDE_REASON_MIN = 10;
  const OVERRIDE_REASON_MAX = 1000;

  async function submitOverride(): Promise<void> {
    if (!id) return;
    const reason = overrideReason.trim();
    if (!overrideTarget) {
      setOverrideError(t("recordDetail.overrideChooseStep"));
      return;
    }
    if (reason.length < OVERRIDE_REASON_MIN) {
      setOverrideError(
        t("recordDetail.overrideReasonMin", { min: OVERRIDE_REASON_MIN }),
      );
      return;
    }
    if (reason.length > OVERRIDE_REASON_MAX) {
      setOverrideError(
        t("recordDetail.overrideReasonMax", { max: OVERRIDE_REASON_MAX }),
      );
      return;
    }
    setOverriding(true);
    setOverrideError(null);
    try {
      await fetchWithAuth(`${API_URL}/entities/${id}/override-state`, {
        method: "POST",
        body: JSON.stringify({ state: overrideTarget, reason }),
      });
      setOverrideOpen(false);
      setOverrideTarget("");
      setOverrideReason("");
      void loadRecord();
    } catch (err) {
      setOverrideError(
        err instanceof Error
          ? err.message
          : t("recordDetail.failedToOverrideState"),
      );
    } finally {
      setOverriding(false);
    }
  }

  async function executeTransition(
    transition: Transition,
    userComment?: string,
  ): Promise<void> {
    if (!id) return;
    setTransitioning(transition.id);
    setTransError(null);
    try {
      if (isChildTicket && transition.id.startsWith("ct-")) {
        // Child ticket: no workflow transitions — update state directly via PATCH
        await fetchWithAuth(`${API_URL}/entities/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ currentState: transition.toState }),
        });
      } else {
        await fetchWithAuth(`${API_URL}/entities/${id}/transitions`, {
          method: "POST",
          body: JSON.stringify({
            transitionId: transition.id,
            ...(userComment ? { comment: userComment } : {}),
          }),
        });
      }
      setComment("");
      setStateModal(null);
      setLoading(true);
      void loadRecord();
    } catch (err) {
      setTransError(
        err instanceof Error ? err.message : t("recordDetail.transitionFailed"),
      );
    } finally {
      setTransitioning(null);
    }
  }

  if (loading)
    return (
      <div className="portal-loading">
        <div className="spinner" />
      </div>
    );

  if (noAccess) {
    return (
      <div className="rcd-page">
        <div className="rd-no-access">
          <h2 className="rd-no-access-title">
            {t("recordDetail.noAccessTitle")}
          </h2>
          <p className="rd-muted">{t("recordDetail.noAccessDesc")}</p>
          {accessRequestState === "sent" ? (
            <div className="portal-alert-success" style={{ marginTop: "12px" }}>
              {t("recordDetail.accessRequestSent")}
            </div>
          ) : (
            <button
              type="button"
              className="portal-btn-primary"
              style={{ marginTop: "12px" }}
              disabled={accessRequestState === "submitting"}
              onClick={() => void requestRecordAccess()}
            >
              {accessRequestState === "submitting"
                ? t("recordDetail.requesting")
                : t("recordDetail.requestAccess")}
            </button>
          )}
          {accessRequestState === "error" && (
            <div className="portal-alert-error" style={{ marginTop: "12px" }}>
              {t("recordDetail.requestFailed")}
            </div>
          )}
          {/* Explicit destination, not navigate(-1) — a direct-URL or
              bookmarked entry point may have no back-stack (G-1, PR #152
              review). Grouped inside the card, not a disconnected sibling
              link, so it reads as part of this screen rather than floating
              content elsewhere on the page. */}
          <button
            type="button"
            className="portal-btn-secondary"
            style={{ marginTop: "16px" }}
            onClick={() => void navigate("/records")}
          >
            ← {t("recordDetail.backToRecords")}
          </button>
        </div>
      </div>
    );
  }

  if (error || !record) {
    return (
      <div className="rcd-page">
        <div className="portal-alert-error">
          {error ?? t("recordDetail.recordNotFound")}
        </div>
        <button
          type="button"
          className="portal-back-link"
          style={{
            marginTop: "12px",
            display: "inline-block",
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: 0,
          }}
          onClick={() => void navigate(-1)}
        >
          ← {t("recordDetail.back")}
        </button>
      </div>
    );
  }

  const commentEvents = comments.filter((e) => e.metadata?.type === "comment");
  const timelineEvents = historyEvents.filter(
    (e) => e.metadata?.type !== "comment",
  );
  const sortedAll = [...historyEvents].sort(
    (a, b) =>
      new Date(a.triggeredAt).getTime() - new Date(b.triggeredAt).getTime(),
  );
  // Build a proper comment tree: each node knows its direct children
  const sortedComments = [...commentEvents].sort(
    (a, b) =>
      new Date(a.triggeredAt).getTime() - new Date(b.triggeredAt).getTime(),
  );
  const commentById = new Map(sortedComments.map((c) => [c.id, c]));

  // childrenOf[parentId] = direct children in chronological order
  const childrenOf = new Map<string, WorkflowEvent[]>();
  const topLevelComments: WorkflowEvent[] = [];
  for (const c of sortedComments) {
    const parentId =
      (c.metadata as { replyTo?: string | null } | undefined)?.replyTo ?? null;
    if (parentId && commentById.has(parentId)) {
      const arr = childrenOf.get(parentId) ?? [];
      arr.push(c);
      childrenOf.set(parentId, arr);
    } else {
      topLevelComments.push(c);
    }
  }

  const titleField = fields.find(
    (f) => f.name === "subject" || f.name === "title" || f.name === "name",
  );
  // No id suffix here — the id already renders in its own chip right below
  // the title (rcd-id-chip); appending it here too just duplicated it.
  const recordTitle =
    titleField && String(record.fields[titleField.name] ?? "").trim()
      ? String(record.fields[titleField.name])
      : (entityType?.name ?? t("recordDetail.record"));

  const createdByEvent = historyEvents.find(
    (e) => e.metadata?.type === "create",
  );

  // Merge access list entries with local user metadata
  const accessUsers: Array<OrgUser & { level: AccessLevel; tag: AccessTag }> =
    accessList
      .map((entry) => {
        const u = users.find((u) => u.userId === entry.userId);
        if (!u) return null;
        return { ...u, level: entry.level, tag: entry.tag };
      })
      .filter(
        (u): u is OrgUser & { level: AccessLevel; tag: AccessTag } =>
          u !== null,
      );

  function renderCommentBubble(event: WorkflowEvent): React.ReactElement {
    const meta = event.metadata;
    const commentText =
      (meta as { text?: string } | undefined)?.text ?? event.comment ?? "";
    const renderText = (): React.ReactNode =>
      commentText.split(/(@[\w. ]+)/g).map((part, i) =>
        part.startsWith("@") ? (
          <span key={i} className="cmt-mention-chip">
            {part}
          </span>
        ) : (
          <React.Fragment key={i}>{part}</React.Fragment>
        ),
      );
    return (
      <>
        <span className="rcd-feed-avatar">
          {(event.actorDisplayName ?? event.actorId).slice(0, 1).toUpperCase()}
        </span>
        <div className="rcd-feed-comment-body">
          <div className="rcd-feed-comment-meta">
            <span className="rcd-feed-comment-author">
              {event.actorDisplayName ?? event.actorId.slice(0, 8) + "…"}
            </span>
            <span className="rcd-feed-comment-time">
              {new Date(event.triggeredAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
            {event.origin && <OriginTag origin={event.origin} size="compact" />}
            {canComment && (
              <button
                type="button"
                className="rcd-reply-btn"
                onClick={() => {
                  setReplyTo(event);
                  setActiveTab("comments");
                }}
                title={t("recordDetail.reply")}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="9 14 4 9 9 4" />
                  <path d="M20 20v-7a4 4 0 00-4-4H4" />
                </svg>
                {t("recordDetail.reply")}
              </button>
            )}
          </div>
          <div className="rcd-feed-comment-text">{renderText()}</div>
          {(() => {
            const commentFileIds: string[] = Array.isArray(
              (meta as { fileIds?: unknown }).fileIds,
            )
              ? (meta as { fileIds: string[] }).fileIds
              : [];
            if (commentFileIds.length === 0) return null;
            return (
              <div className="cmt-file-chips">
                {commentFileIds.map((fid) => {
                  const file = attachments.find((a) => a.id === fid);
                  if (!file) return null;
                  return (
                    <FileChip
                      key={fid}
                      file={file}
                      onPreview={setPreviewFile}
                      canDelete={false}
                    />
                  );
                })}
              </div>
            );
          })()}
        </div>
      </>
    );
  }

  function renderCommentNode(
    event: WorkflowEvent,
    depth: number,
  ): React.ReactElement {
    const children = childrenOf.get(event.id) ?? [];
    const hasChildren = children.length > 0;
    const collapsed = collapsedThreads.has(event.id);

    return (
      <div className={depth === 0 ? "rcd-comment-root" : "rcd-comment-child"}>
        <div className="rcd-comment-row">
          {renderCommentBubble(event)}
          {hasChildren && (
            <button
              type="button"
              className={`rcd-thread-toggle ${collapsed ? "rcd-thread-toggle-collapsed" : ""}`}
              onClick={() => toggleThread(event.id)}
              title={
                collapsed
                  ? t("recordDetail.showReplies", { count: children.length })
                  : t("recordDetail.collapseReplies")
              }
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
              <span>{collapsed ? children.length : ""}</span>
            </button>
          )}
        </div>
        {hasChildren && !collapsed && (
          <div className="rcd-comment-children">
            {children.map((child) => (
              <React.Fragment key={child.id}>
                {renderCommentNode(child, depth + 1)}
              </React.Fragment>
            ))}
          </div>
        )}
        {hasChildren && collapsed && (
          <div
            className="rcd-comment-collapsed-hint"
            onClick={() => toggleThread(event.id)}
          >
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
            {t("recordDetail.repliesHidden", { count: children.length })}
          </div>
        )}
      </div>
    );
  }

  function renderFeedEvent(event: WorkflowEvent): React.ReactElement {
    const meta = event.metadata;
    const isCreate = meta?.type === "create";
    const isUpdate = meta?.type === "update";
    const isComment = meta?.type === "comment";
    const isAccessGrant = meta?.type === "access_grant";
    const isAccessUpdate = meta?.type === "access_update";
    const isAccessRevoke = meta?.type === "access_revoke";
    const isAccessReject = meta?.type === "access_reject";
    const isAccessRequestSubmitted = meta?.type === "access_request";
    const isFileAttached = meta?.type === "file_attached";
    const isLinkCreated =
      meta?.type === "link_created" || meta?.type === "reference_created";
    const isLinkRemoved =
      meta?.type === "link_removed" || meta?.type === "reference_removed";
    const isFileDeleted = meta?.type === "file_deleted";
    const isFileDownloaded = meta?.type === "file_downloaded";
    const isFileViewed = meta?.type === "file_viewed";
    // docs/specs/ticket-severity-and-tags.md R3/R5
    const isSeverityChanged = meta?.type === "severity_changed";
    const isTagAdded = meta?.type === "tag_added";
    const isTagRemoved = meta?.type === "tag_removed";

    if (isComment) {
      return (
        <div key={event.id} className="rcd-feed-comment">
          {renderCommentBubble(event)}
        </div>
      );
    }

    if (
      isAccessGrant ||
      isAccessUpdate ||
      isAccessRevoke ||
      isAccessReject ||
      isAccessRequestSubmitted
    ) {
      const actor = resolveActorName(event.actorDisplayName, event.actorId);
      const targetId = (meta as Record<string, unknown>)["targetUserId"] as
        | string
        | undefined;
      const target = targetId
        ? getActorName(targetId)
        : t("recordDetail.someone");
      const levelMap: Record<string, string> = {
        read_only: t("recordDetail.levelReadOnly"),
        read_comment: t("recordDetail.levelComment"),
        read_write: t("recordDetail.levelFullAccess"),
      };
      const level =
        levelMap[String((meta as Record<string, unknown>)["level"] ?? "")] ??
        String((meta as Record<string, unknown>)["level"] ?? "");
      return (
        <div key={event.id} className="rcd-feed-event">
          <div className="rcd-feed-event-icon-wrap">
            <div className="rcd-tl-icon rcd-tl-icon-update">
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </div>
            <div className="rcd-feed-event-line" />
          </div>
          <div className="rcd-feed-event-body">
            <span className="rcd-feed-event-text">
              {isAccessGrant && (
                <Trans
                  i18nKey={
                    level
                      ? "recordDetail.feedAccessGrantedLevel"
                      : "recordDetail.feedAccessGranted"
                  }
                  values={{ actor, target, level }}
                  components={{ strong: <strong /> }}
                />
              )}
              {isAccessUpdate && (
                <Trans
                  i18nKey={
                    level
                      ? "recordDetail.feedAccessUpdatedLevel"
                      : "recordDetail.feedAccessUpdated"
                  }
                  values={{ actor, target, level }}
                  components={{ strong: <strong /> }}
                />
              )}
              {isAccessRevoke && (
                <Trans
                  i18nKey="recordDetail.feedAccessRevoked"
                  values={{ actor, target }}
                  components={{ strong: <strong /> }}
                />
              )}
              {isAccessReject && (
                <Trans
                  i18nKey="recordDetail.feedAccessRejected"
                  values={{ actor, target }}
                  components={{ strong: <strong /> }}
                />
              )}
              {isAccessRequestSubmitted && (
                <Trans
                  i18nKey={
                    level
                      ? "recordDetail.feedAccessRequestedLevel"
                      : "recordDetail.feedAccessRequested"
                  }
                  values={{ actor, level }}
                  components={{ strong: <strong /> }}
                />
              )}
            </span>
            <div className="rcd-feed-event-time">
              {new Date(event.triggeredAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </div>
          </div>
        </div>
      );
    }

    if (isFileAttached || isFileDeleted || isFileDownloaded || isFileViewed) {
      const actor = resolveActorName(event.actorDisplayName, event.actorId);
      const fileName = String(
        (meta as Record<string, unknown>)["originalName"] ??
          t("recordDetail.aFile"),
      );
      const fileKey = isFileDeleted
        ? "recordDetail.feedFileDeleted"
        : isFileDownloaded
          ? "recordDetail.feedFileDownloaded"
          : isFileViewed
            ? "recordDetail.feedFileViewed"
            : "recordDetail.feedFileAttached";
      return (
        <div key={event.id} className="rcd-feed-event">
          <div className="rcd-feed-event-icon-wrap">
            <div
              className={`rcd-tl-icon ${isFileDeleted ? "rcd-tl-icon-update" : "rcd-tl-icon-create"}`}
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {isFileDeleted ? (
                  <>
                    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="9" y1="13" x2="15" y2="13" />
                  </>
                ) : isFileDownloaded ? (
                  <>
                    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </>
                ) : isFileViewed ? (
                  <>
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </>
                ) : (
                  <>
                    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="12" y1="18" x2="12" y2="12" />
                    <line x1="9" y1="15" x2="15" y2="15" />
                  </>
                )}
              </svg>
            </div>
            <div className="rcd-feed-event-line" />
          </div>
          <div className="rcd-feed-event-body">
            <span className="rcd-feed-event-text">
              <Trans
                i18nKey={fileKey}
                values={{ actor, file: fileName }}
                components={{ strong: <strong /> }}
              />
            </span>
            <div className="rcd-feed-event-time">
              {new Date(event.triggeredAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </div>
          </div>
        </div>
      );
    }

    if (isSeverityChanged) {
      const actor = resolveActorName(event.actorDisplayName, event.actorId);
      const m = meta as Record<string, unknown>;
      const prev = m["previousSeverity"] as string | null;
      const next = m["severity"] as string;
      return (
        <div key={event.id} className="rcd-feed-event">
          <div className="rcd-feed-event-icon-wrap">
            <HistoryIcon type="update" />
            <div className="rcd-feed-event-line" />
          </div>
          <div className="rcd-feed-event-body">
            <span className="rcd-feed-event-text">
              <Trans
                i18nKey={
                  prev
                    ? "recordDetail.feedSeverityFromTo"
                    : "recordDetail.feedSeverityTo"
                }
                values={{ actor }}
                components={{
                  strong: <strong />,
                  prev: prev ? (
                    <SeverityBadge severity={prev as Severity} compact />
                  ) : (
                    <span />
                  ),
                  next: <SeverityBadge severity={next as Severity} compact />,
                }}
              />
            </span>
            <div className="rcd-feed-event-time">
              {new Date(event.triggeredAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </div>
          </div>
        </div>
      );
    }

    if (isTagAdded || isTagRemoved) {
      const actor = resolveActorName(event.actorDisplayName, event.actorId);
      const m = meta as Record<string, unknown>;
      const tagText = String(m["tagText"] ?? "");
      return (
        <div key={event.id} className="rcd-feed-event">
          <div className="rcd-feed-event-icon-wrap">
            <HistoryIcon type={isTagAdded ? "create" : "update"} />
            <div className="rcd-feed-event-line" />
          </div>
          <div className="rcd-feed-event-body">
            <span className="rcd-feed-event-text">
              <Trans
                i18nKey={
                  isTagAdded
                    ? "recordDetail.feedTagAdded"
                    : "recordDetail.feedTagRemoved"
                }
                values={{ actor }}
                components={{
                  strong: <strong />,
                  tag: <span className="rcd-tl-state">{tagText}</span>,
                }}
              />
            </span>
            <div className="rcd-feed-event-time">
              {new Date(event.triggeredAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </div>
          </div>
        </div>
      );
    }

    if (isLinkCreated || isLinkRemoved) {
      const actor = resolveActorName(event.actorDisplayName, event.actorId);
      const counterpartId = String(
        (meta as Record<string, unknown>)["counterpartId"] ?? "",
      );
      const counterpartLabel = counterpartId
        ? `#${counterpartId.slice(0, 8)}`
        : t("recordDetail.anotherTicket");
      return (
        <div key={event.id} className="rcd-feed-event">
          <div className="rcd-feed-event-icon-wrap">
            <div
              className={`rcd-tl-icon ${isLinkRemoved ? "rcd-tl-icon-update" : "rcd-tl-icon-create"}`}
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
              </svg>
            </div>
            <div className="rcd-feed-event-line" />
          </div>
          <div className="rcd-feed-event-body">
            <span className="rcd-feed-event-text">
              <Trans
                i18nKey={
                  isLinkRemoved
                    ? "recordDetail.feedLinkRemoved"
                    : "recordDetail.feedLinkCreated"
                }
                values={{ actor, target: counterpartLabel }}
                components={{ strong: <strong /> }}
              />
            </span>
            <div className="rcd-feed-event-time">
              {new Date(event.triggeredAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </div>
          </div>
        </div>
      );
    }

    const eventType = isCreate ? "create" : isUpdate ? "update" : "transition";
    return (
      <div key={event.id} className="rcd-feed-event">
        <div className="rcd-feed-event-icon-wrap">
          <HistoryIcon type={eventType} />
          <div className="rcd-feed-event-line" />
        </div>
        <div className="rcd-feed-event-body">
          {isCreate ? (
            <span className="rcd-feed-event-text">
              <Trans
                i18nKey="recordDetail.feedCreated"
                values={{
                  actor: resolveActorName(
                    event.actorDisplayName,
                    event.actorId,
                  ),
                }}
                components={{ strong: <strong /> }}
              />
            </span>
          ) : isUpdate ? (
            <div>
              <span className="rcd-feed-event-text">
                <Trans
                  i18nKey="recordDetail.feedUpdated"
                  values={{
                    actor: resolveActorName(
                      event.actorDisplayName,
                      event.actorId,
                    ),
                  }}
                  components={{ strong: <strong /> }}
                />
              </span>
              {"changed" in (meta as Record<string, unknown>) &&
                typeof (meta as Record<string, unknown>)["changed"] ===
                  "object" &&
                (meta as Record<string, unknown>)["changed"] !== null &&
                Object.keys(
                  (meta as Record<string, unknown>)["changed"] as object,
                ).length > 0 && (
                  <ul className="rcd-tl-changes">
                    {Object.entries(
                      (
                        meta as Record<
                          string,
                          Record<string, Record<string, unknown>>
                        >
                      )["changed"] ?? {},
                    ).map(([fieldName, change]) => (
                      <li key={fieldName}>
                        <strong>{getFieldLabel(fieldName)}</strong>:{" "}
                        {fieldName === "assignedTo"
                          ? ((change["oldName"] as string | null) ??
                            getActorName(change["old"] as string | null))
                          : formatFieldValue(
                              change["old"],
                              fields.find((f) => f.name === fieldName)
                                ?.fieldType,
                              attachments,
                            )}
                        {" → "}
                        {fieldName === "assignedTo"
                          ? ((change["newName"] as string | null) ??
                            getActorName(change["new"] as string | null))
                          : formatFieldValue(
                              change["new"],
                              fields.find((f) => f.name === fieldName)
                                ?.fieldType,
                              attachments,
                            )}
                      </li>
                    ))}
                  </ul>
                )}
            </div>
          ) : (
            <div className="rcd-feed-event-text">
              <Trans
                i18nKey={
                  event.fromState
                    ? "recordDetail.feedMovedFromTo"
                    : "recordDetail.feedMovedTo"
                }
                values={{
                  actor: resolveActorName(
                    event.actorDisplayName,
                    event.actorId,
                  ),
                }}
                components={{
                  strong: <strong />,
                  from: <span className="rcd-tl-state">{event.fromState}</span>,
                  to: (
                    <span className="rcd-tl-state rcd-tl-state-to">
                      {event.toState}
                    </span>
                  ),
                }}
              />
              {(() => {
                const displayComment = formatSourceUpdateComment(event, {
                  showUnmatchedEmail: isAdminOrAgent,
                });
                return (
                  displayComment && (
                    <div
                      className="rcd-tl-comment"
                      style={{ marginTop: "6px" }}
                    >
                      "{displayComment}"
                    </div>
                  )
                );
              })()}
            </div>
          )}
          <div className="rcd-feed-event-time">
            {new Date(event.triggeredAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="rcd-page">
      {/* ── Access-denied overlay ────────────────────────── */}
      {accessDenied && (
        <div
          className="rcd-access-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="access-restricted-title"
          aria-describedby="access-restricted-description"
        >
          <div className="rcd-access-modal">
            <div className="rcd-access-icon" aria-hidden="true">
              🔒
            </div>
            <h3
              id="access-restricted-title"
              ref={accessDeniedTitleRef}
              className="rcd-access-title"
              tabIndex={-1}
            >
              {t("recordDetail.accessRestricted")}
            </h3>
            <p id="access-restricted-description" className="rcd-access-body">
              {t("recordDetail.accessRestrictedDesc")}
            </p>
            {myAccessReqStatus === "pending" ? (
              <div className="rcd-access-req-sent">
                {t("recordDetail.accessRequestWaiting")}
              </div>
            ) : myAccessReqStatus === "rejected" ? (
              <div className="rcd-access-req-rejected">
                {t("recordDetail.accessRequestDeclined")}
              </div>
            ) : null}
            {/* The page's own error row is behind this overlay. */}
            {transError && (
              <div className="portal-alert-error" role="alert">
                {transError}
              </div>
            )}
            <div className="rcd-access-modal-actions">
              <button
                type="button"
                className="portal-btn-secondary"
                onClick={() => void navigate("/records")}
              >
                {t("recordDetail.goBack")}
              </button>
              {myAccessReqStatus !== "pending" && (
                <button
                  type="button"
                  className="portal-btn-primary"
                  disabled={requestingAccess}
                  onClick={() => setConfirmReqLevel("read_only")}
                >
                  {myAccessReqStatus === "rejected"
                    ? t("recordDetail.requestAgain")
                    : t("recordDetail.requestAccess")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Breadcrumb nav ───────────────────────────────── */}
      <div className="rcd-nav">
        <button
          type="button"
          className="rcd-bc-link"
          onClick={() => void navigate(-1)}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="15 18 9 12 15 6" />
          </svg>
          {entityType?.plural ?? t("recordDetail.records")}
        </button>
        <span className="rcd-bc-sep">/</span>
        <span className="rcd-bc-current">{recordTitle}</span>
        <button
          type="button"
          className="rcd-refresh-btn"
          disabled={manualRefreshing}
          title={t("recordDetail.refresh")}
          onClick={() => void refreshAll()}
        >
          <svg
            className={manualRefreshing ? "rcd-refresh-spin" : undefined}
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="23 4 23 10 17 10" />
            <polyline points="1 20 1 14 7 14" />
            <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" />
          </svg>
        </button>
      </div>

      {transError && !accessDenied && (
        <div className="portal-alert-error rcd-trans-error">
          ⚠ {transError}
          <button
            onClick={() => setTransError(null)}
            className="rcd-error-close"
          >
            ×
          </button>
        </div>
      )}

      {recordNotice && (
        <div
          className="portal-alert-error rcd-trans-error"
          role="status"
          style={{
            display: "flex",
            justifyContent: "space-between",
            gap: "12px",
            alignItems: "center",
          }}
        >
          <span>{recordNotice}</span>
          <button
            type="button"
            aria-label={t("recordDetail.dismissNotice")}
            onClick={() => setRecordNotice(null)}
            className="rcd-error-close"
          >
            ×
          </button>
        </div>
      )}

      {/* ── Cards area ───────────────────────────────────── */}
      <div className="rcd-cards">
        {/* ══ CARD 1: Details ══════════════════════════════ */}
        <div className="rcd-card rcd-detail-card">
          {/* Card header: title + state + actions */}
          <div className="rcd-card-header">
            <div className="rcd-card-header-left">
              <h1 className="rcd-title">{recordTitle}</h1>
              <div className="rcd-card-header-meta">
                <StateBadge
                  stateName={record.currentState}
                  allStates={effectiveStates}
                />
                <span className="rcd-id-chip">{record.id.slice(0, 8)}</span>
                <OriginHeaderPill origin={record.origin} />
                {/* Gated on the real role, not isAdminOrAgent: that also admits
                    workflow admins, who may hold only the user role and would
                    get a 403 from the agent/admin-only coverage endpoint. */}
                <CoverageGapBadge
                  teamId={
                    typeof record.fields["team_id"] === "string"
                      ? record.fields["team_id"]
                      : null
                  }
                  assignedTo={record.assignedTo}
                  enabled={coverageBadgeEnabled}
                />
                <NotificationFailureBadge
                  ticketId={record.id}
                  enabled={notificationBadgeEnabled}
                />
              </div>
              {record.origin && <OriginDetailLine origin={record.origin} />}
            </div>
            <div className="rcd-card-header-right">
              {canOverrideState && (
                <button
                  type="button"
                  className="rcd-btn-secondary"
                  onClick={() => {
                    setOverrideError(null);
                    setOverrideOpen(true);
                  }}
                >
                  {t("recordDetail.overrideState")}
                </button>
              )}
              {!editing && isAdminOrAgent && record.deletedAt && (
                <button
                  type="button"
                  className="rcd-btn-secondary rcd-btn-restore"
                  disabled={restoring}
                  onClick={() => void restoreRecord()}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                  </svg>
                  {restoring
                    ? t("recordDetail.restoring")
                    : t("recordDetail.restore")}
                </button>
              )}
              {/* Archive button hidden for now (per request) — see git history
                  for the removed rcd-btn-archive block if it needs to come
                  back (e.g. folded into the kebab menu). */}
              {!editing && !record.deletedAt && (
                <div className="rcd-kebab-wrap">
                  <button
                    type="button"
                    className="rcd-kebab-btn"
                    aria-label={t("recordDetail.moreActions")}
                    aria-expanded={kebabMenuOpen}
                    onClick={() => setKebabMenuOpen((v) => !v)}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <circle cx="12" cy="5" r="2" />
                      <circle cx="12" cy="12" r="2" />
                      <circle cx="12" cy="19" r="2" />
                    </svg>
                  </button>
                  {kebabMenuOpen && (
                    <>
                      <div
                        className="rcd-kebab-backdrop"
                        onClick={() => setKebabMenuOpen(false)}
                      />
                      <div className="rcd-kebab-menu">
                        {canEditTicket && (
                          <button
                            type="button"
                            className="rcd-kebab-menu-item"
                            onClick={() => {
                              setKebabMenuOpen(false);
                              setEditValues(record.fields);
                              setCurrentState(record.currentState ?? "");
                              setEditAssignedTo(record.assignedTo ?? "");
                              setEditDueDate(
                                record.dueDate
                                  ? toLocalInputValue(record.dueDate)
                                  : "",
                              );
                              setEditSeverity(
                                record.severity ?? DEFAULT_SEVERITY,
                              );
                              setSaveError(null);
                              setEditing(true);
                              setDetailsExpanded(true);
                            }}
                          >
                            {t("recordDetail.edit")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="rcd-kebab-menu-item"
                          onClick={openAlertsModal}
                        >
                          {t("recordDetail.setAlert")}
                        </button>
                        {canAddTag && (
                          <button
                            type="button"
                            className="rcd-kebab-menu-item"
                            onClick={() => {
                              setKebabMenuOpen(false);
                              setNewTagText("");
                              setTagError(null);
                              setTagModalOpen(true);
                            }}
                          >
                            {t("recordDetail.addTag")}
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
              <button
                type="button"
                className={`rcd-expand-btn ${detailsExpanded ? "rcd-expand-btn-open" : ""}`}
                onClick={() => {
                  setDetailsExpanded((v) => !v);
                  if (editing) setEditing(false);
                }}
                aria-expanded={detailsExpanded}
                title={
                  detailsExpanded
                    ? t("recordDetail.collapseDetails")
                    : t("recordDetail.expandDetails")
                }
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            </div>
          </div>

          {usesNextSteps && (
            <NextSteps
              answer={nextSteps}
              loading={nextStepsLoading}
              error={nextStepsError}
              busy={stepBusy}
              notice={nextStepsNotice}
              onRetry={() => void refreshNextSteps()}
              onChoose={(step) => {
                if (step.status === "ready") void takeStep(step, {}, "");
                else setActiveStep(step);
              }}
            />
          )}

          {/* Always-visible info strip */}
          <div className="rcd-info-strip">
            {/* State */}
            <div className="rcd-info-item">
              <span className="rcd-info-lbl">
                {t("recordDetail.fieldState")}
              </span>
              <div className="rcd-info-val">
                <StateDropdown
                  currentState={record.currentState}
                  allStates={effectiveStates}
                  transitions={usesNextSteps ? [] : effectiveTransitions}
                  disabled={!!transitioning || !canChangeState}
                  onTransition={(tr) => {
                    if (tr.requiresComment) {
                      setStateModal(tr);
                    } else {
                      void executeTransition(tr);
                    }
                  }}
                />
                {(() => {
                  const childCloseTransition =
                    isChildTicket &&
                    !usesNextSteps &&
                    record.currentState !== "closed" &&
                    canChangeState &&
                    !record.deletedAt
                      ? (effectiveTransitions.find(
                          (tr) =>
                            tr.fromState === record.currentState &&
                            tr.toState === "closed",
                        ) ?? null)
                      : null;
                  if (!childCloseTransition) return null;
                  return (
                    <Button
                      variant="primary"
                      size="sm"
                      className="ns-mark-done-btn"
                      disabled={!!transitioning}
                      onClick={() =>
                        void executeTransition(childCloseTransition)
                      }
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      {t("records.markDone", { defaultValue: "Mark done" })}
                    </Button>
                  );
                })()}
              </div>
            </div>

            <div className="rcd-info-divider" />

            {/* Severity — docs/specs/ticket-severity-and-tags.md R2/R3 */}
            <div className="rcd-info-item">
              <span className="rcd-info-lbl">{t("recordDetail.severity")}</span>
              <div className="rcd-info-val">
                <SeverityDropdown
                  value={record.severity ?? null}
                  required
                  disabled={settingSeverity || !canChangeSeverity}
                  onChange={(s) => void quickSetSeverity(s)}
                />
              </div>
            </div>

            <div className="rcd-info-divider" />

            {/* Assigned to */}
            <div className="rcd-info-item">
              <span className="rcd-info-lbl">
                {t("recordDetail.infoAssignedTo")}
              </span>
              <div className="rcd-info-val">
                <AssignDropdown
                  value={record.assignedTo ?? ""}
                  users={users}
                  disabled={quickAssigning || !canChangeAssignedTo}
                  onChange={(userId) => void quickAssign(userId)}
                  {...(record.teamName
                    ? {
                        emptyLabel: t("recordDetail.teamPrefix", {
                          name: record.teamName,
                        }),
                      }
                    : {})}
                />
              </div>
            </div>

            <div className="rcd-info-divider" />

            {/* Due date — system field, independent of workflow state/SLA */}
            <div className="rcd-info-item">
              <span className="rcd-info-lbl">
                {t("recordDetail.infoDueDate")}
              </span>
              <div className="rcd-info-val">
                <input
                  type="datetime-local"
                  className="portal-input"
                  aria-label={t("recordDetail.sidebarDueDate")}
                  value={dueDateInput}
                  disabled={!canChangeDueDate}
                  onChange={(e) => handleDueDateInputChange(e.target.value)}
                  onBlur={restoreDueDateInputIfEmpty}
                />
                {dueDateInputError && (
                  <span className="rcd-field-error" role="alert">
                    {dueDateInputError}
                  </span>
                )}
              </div>
            </div>

            <div className="rcd-info-divider" />

            {/* Created */}
            <div className="rcd-info-item">
              <span className="rcd-info-lbl">
                {t("recordDetail.infoCreated")}
              </span>
              <span className="rcd-info-val">
                {new Date(record.createdAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
                {createdByEvent && (
                  <span className="rcd-info-by">
                    {" "}
                    {t("recordDetail.createdBy", {
                      name: resolveActorName(
                        createdByEvent.actorDisplayName,
                        createdByEvent.actorId,
                      ),
                    })}
                  </span>
                )}
              </span>
            </div>

            <div className="rcd-info-divider" />

            {/* Last updated */}
            <div className="rcd-info-item">
              <span className="rcd-info-lbl">
                {t("recordDetail.infoLastUpdated")}
              </span>
              <span className="rcd-info-val">
                {new Date(record.updatedAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
            </div>

            <div className="rcd-info-divider" />

            {/* Type */}
            <div className="rcd-info-item">
              <span className="rcd-info-lbl">{t("recordDetail.infoType")}</span>
              <span className="rcd-info-val">{entityType?.name ?? "—"}</span>
            </div>
          </div>

          {/* Parent ticket chip — only for admin/agent; general users may not have access to parent */}
          {parentRecord && isAdminOrAgent && (
            <div className="rcd-parent-row">
              <span className="rcd-parent-label">
                {t("recordDetail.parent")}
              </span>
              <Link
                to={`/records/${parentRecord.typeSlug}/${parentRecord.id}`}
                className="rcd-parent-chip"
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                {parentRecord.title}
              </Link>
              <button
                type="button"
                className="rcd-detach-btn"
                title={t("recordDetail.detachFromParent")}
                onClick={() => void detachParent()}
              >
                ×
              </button>
            </div>
          )}

          {/* Tags — docs/specs/ticket-severity-and-tags.md R4/R5. Always
              visible at the bottom of this card, chips only — adding a tag
              happens via the kebab menu's "Add Tag" modal below, not an
              inline input here. */}
          {(!tagsLoading && tags.length > 0) || canAddTag ? (
            <div className="rcd-parent-row" style={{ flexWrap: "wrap" }}>
              <span className="rcd-parent-label">{t("recordDetail.tags")}</span>
              {!tagsLoading &&
                tags.map((tag) => {
                  const color = tagColor(tag.tagText);
                  return (
                    <span
                      key={tag.id}
                      className="rcd-tag-chip"
                      style={{
                        background: color.bg,
                        color: color.fg,
                      }}
                    >
                      {tag.tagText}
                      {canRemoveTag(tag) && (
                        <button
                          type="button"
                          className="rcd-tag-remove-btn"
                          title={t("recordDetail.removeTag")}
                          disabled={removingTagId === tag.id}
                          onClick={() => void removeTag(tag.id)}
                          style={{ color: color.fg }}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  );
                })}
              {canAddTag && (
                <button
                  type="button"
                  className="rcd-parent-chip"
                  style={{
                    cursor: "pointer",
                    background: "transparent",
                    borderStyle: "dashed",
                  }}
                  onClick={() => {
                    setNewTagText("");
                    setTagError(null);
                    setTagModalOpen(true);
                  }}
                >
                  {t("recordDetail.addTagInline")}
                </button>
              )}
            </div>
          ) : null}

          {/* Expandable: all fields / edit form */}
          <div
            className={`rcd-expand-body ${detailsExpanded ? "rcd-expand-body-open" : ""}`}
          >
            <div className="rcd-expand-inner">
              {editing ? (
                <>
                  {saveError && (
                    <div
                      className="portal-alert-error"
                      style={{ marginBottom: "12px" }}
                    >
                      {saveError}
                    </div>
                  )}
                  <div className="portal-edit-grid">
                    {effectiveStates.length > 0 && (
                      <div className="portal-field-group portal-field-full">
                        <label className="portal-field-label">
                          {t("recordDetail.fieldState")}
                        </label>
                        <select
                          className="portal-input"
                          value={currentState}
                          onChange={(e) => setCurrentState(e.target.value)}
                        >
                          {effectiveStates.map((st) => (
                            <option key={st.id} value={st.name}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="portal-field-group portal-field-full">
                      <label className="portal-field-label">
                        {t("recordDetail.fieldAssignedTo")}
                      </label>
                      <select
                        className="portal-input"
                        value={editAssignedTo}
                        onChange={(e) => setEditAssignedTo(e.target.value)}
                      >
                        <option value="">
                          {record.teamName && !record.assignedTo
                            ? t("recordDetail.teamPrefix", {
                                name: record.teamName,
                              })
                            : t("recordDetail.unassigned")}
                        </option>
                        {users.map((u) => (
                          <option key={u.userId} value={u.userId}>
                            {u.displayName ?? u.email}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="portal-field-group portal-field-full">
                      <label className="portal-field-label">
                        {t("recordDetail.dueDateLabel")}
                        <span className="portal-required">*</span>
                      </label>
                      <input
                        type="datetime-local"
                        className="portal-input"
                        value={editDueDate}
                        required
                        disabled={!canChangeDueDate}
                        onChange={(e) => setEditDueDate(e.target.value)}
                      />
                    </div>
                    <div className="portal-field-group portal-field-full">
                      <label className="portal-field-label">
                        {t("recordDetail.severity")}
                        <span className="portal-required">*</span>
                      </label>
                      <select
                        className="portal-input"
                        aria-label={t("recordDetail.severity")}
                        value={editSeverity}
                        disabled={!canChangeSeverity}
                        onChange={(e) =>
                          // The options are exactly SEVERITY_LEVELS.
                          setEditSeverity(e.target.value as Severity)
                        }
                      >
                        {SEVERITY_LEVELS.map((s) => (
                          <option key={s} value={s}>
                            {SEVERITY_LABEL[s]}
                          </option>
                        ))}
                      </select>
                    </div>
                    {editableFields.map((f) => (
                      <div
                        key={f.id}
                        className={`portal-field-group ${f.fieldType === "longtext" ? "portal-field-full" : ""}`}
                      >
                        <label className="portal-field-label">
                          {f.label}
                          {f.isRequired && (
                            <span className="portal-required">*</span>
                          )}
                        </label>
                        {f.config.readOnly ? (
                          <div className="rcd-field-val">
                            <FieldValue
                              value={record.fields[f.name]}
                              fieldType={f.fieldType}
                              field={f}
                              attachments={attachments}
                              onPreviewFile={setPreviewFile}
                            />
                          </div>
                        ) : (
                          <FieldInput
                            field={f}
                            value={editValues[f.name]}
                            classPrefix="portal"
                            moduleSlug={typeSlug ?? "unknown"}
                            entityId={id}
                            onChange={(v) =>
                              setEditValues((p) => ({ ...p, [f.name]: v }))
                            }
                          />
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="rcd-edit-footer">
                    <button
                      className="portal-btn-secondary"
                      onClick={() => {
                        setEditing(false);
                        setSaveError(null);
                      }}
                      disabled={saving}
                    >
                      {t("recordDetail.cancel")}
                    </button>
                    <button
                      className="portal-btn-primary"
                      onClick={() => void saveEdit()}
                      disabled={saving}
                    >
                      {saving
                        ? t("recordDetail.saving")
                        : t("recordDetail.saveChanges")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="rcd-fields-grid">
                    {editableFields.map((f) => (
                      <div key={f.id} className="rcd-field-item">
                        <div className="rcd-field-lbl">{f.label}</div>
                        <div className="rcd-field-val">
                          <FieldValue
                            value={record.fields[f.name]}
                            fieldType={f.fieldType}
                            field={f}
                            attachments={attachments}
                            onPreviewFile={setPreviewFile}
                          />
                        </div>
                      </div>
                    ))}
                    {editableFields.length === 0 && (
                      <p
                        className="rcd-empty-hint"
                        style={{ padding: "0", gridColumn: "1/-1" }}
                      >
                        {isChildTicket
                          ? t("recordDetail.noDetails")
                          : t("recordDetail.noCustomFields")}
                      </p>
                    )}
                  </div>
                  {/* ── Labels ─────────────────────────── */}
                  {!isChildTicket && id && (
                    <TicketLabelsPanel
                      ticketId={id}
                      canManage={isAdminOrAgent}
                    />
                  )}
                  {/* ── Attachments ─────────────────────────── */}
                  <div className="rcd-expand-attachments">
                    <div className="rcd-expand-attachments-hdr">
                      <span className="rcd-expand-attachments-title">
                        {t("recordDetail.attachments")}
                        {attachments.filter((a) => a.scanStatus !== "deleted")
                          .length > 0 && (
                          <span className="rcd-sidebar-count">
                            {
                              attachments.filter(
                                (a) => a.scanStatus !== "deleted",
                              ).length
                            }
                          </span>
                        )}
                      </span>
                    </div>
                    {attachmentsLoading ? (
                      <p className="rcd-sidebar-hint">
                        {t("recordDetail.loading")}
                      </p>
                    ) : attachments.filter((a) => a.scanStatus !== "deleted")
                        .length > 0 ? (
                      <FileCardRow
                        files={attachments.filter(
                          (a) => a.scanStatus !== "deleted",
                        )}
                        onPreview={setPreviewFile}
                        canDelete={(file) =>
                          !!(
                            currentUserRoles.includes("admin") ||
                            currentUserRoles.includes("agent") ||
                            file.uploadedBy === currentUserId
                          )
                        }
                        onDelete={(fileId) => {
                          void (async () => {
                            try {
                              await fetchWithAuth(
                                `${API_URL}/entities/${id}/attachments/${fileId}`,
                                { method: "DELETE" },
                              );
                              await Promise.all([
                                refreshAttachments(),
                                refreshHistory(),
                              ]);
                            } catch (err) {
                              setTransError(
                                err instanceof Error
                                  ? err.message
                                  : t("recordDetail.deleteFailed"),
                              );
                            }
                          })();
                        }}
                      />
                    ) : null}
                    {(() => {
                      const accessMap = (
                        record.fields as Record<string, unknown>
                      ).__accessUsers as
                        | Record<string, { level: string }>
                        | undefined;
                      const hasWriteAccess =
                        currentUserRoles.includes("admin") ||
                        currentUserRoles.includes("agent") ||
                        accessMap?.[currentUserId ?? ""]?.level ===
                          "read_write" ||
                        record.createdBy === currentUserId ||
                        record.assignedTo === currentUserId;
                      return hasWriteAccess;
                    })() && (
                      <AttachmentUploadZone
                        disabled={attachUploading}
                        onFiles={async (files) => {
                          setAttachUploading(true);
                          for (const file of files) {
                            try {
                              const ext =
                                file.name.split(".").pop()?.toLowerCase() ?? "";
                              const EXT_MIME: Record<string, string> = {
                                docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                                doc: "application/msword",
                                xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                xls: "application/vnd.ms-excel",
                                pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                                ppt: "application/vnd.ms-powerpoint",
                                pdf: "application/pdf",
                                txt: "text/plain",
                                csv: "text/csv",
                                json: "application/json",
                                png: "image/png",
                                jpg: "image/jpeg",
                                jpeg: "image/jpeg",
                                gif: "image/gif",
                                webp: "image/webp",
                                zip: "application/zip",
                              };
                              const mimeType =
                                file.type !== ""
                                  ? file.type
                                  : (EXT_MIME[ext] ??
                                    "application/octet-stream");
                              const DOC_MIMES_ATTACH = new Set([
                                "application/pdf",
                                "application/msword",
                                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                                "application/vnd.ms-excel",
                                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                "application/vnd.ms-powerpoint",
                                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                                "application/zip",
                                "application/x-zip-compressed",
                              ]);
                              if (
                                DOC_MIMES_ATTACH.has(mimeType) &&
                                file.size < 1024
                              ) {
                                showAlert(
                                  t("recordDetail.cloudPlaceholder", {
                                    name: file.name,
                                    size: file.size,
                                  }),
                                );
                                continue;
                              }
                              // file.type is often "" for cloud-synced files
                              // (OneDrive placeholders, some Windows drag-drops)
                              // — fall back to the extension-derived mimeType
                              // so the server's MIME allowlist check passes.
                              const uploadFile =
                                file.type !== ""
                                  ? file
                                  : new File([file], file.name, {
                                      type: mimeType,
                                    });
                              const form = new FormData();
                              form.set("file", uploadFile, file.name);
                              form.set("moduleSlug", typeSlug ?? "unknown");
                              if (id) form.set("entityId", id);
                              const uploadRes = (await fetchWithAuth(
                                `${API_URL}/files`,
                                { method: "POST", body: form },
                              )) as { data: { fileId: string } };

                              // POST /entities/:id/attachments — which writes
                              // the "file_attached" history event — requires
                              // scan_status to be "clean" already, but the AV
                              // scan runs async right after upload. Without
                              // waiting for it here, this call 422s immediately
                              // (FILE_NOT_READY) and the attach/timeline event
                              // silently never gets written, even though the
                              // file itself already shows up in the attachment
                              // list (that list is driven by files.entityId,
                              // bound at upload time, independent of this call).
                              const finalStatus = await pollFileScanStatus(
                                uploadRes.data.fileId,
                              );
                              if (
                                finalStatus === "clean" ||
                                finalStatus === "unscanned"
                              ) {
                                await fetchWithAuth(
                                  `${API_URL}/entities/${id}/attachments`,
                                  {
                                    method: "POST",
                                    body: JSON.stringify({
                                      fileId: uploadRes.data.fileId,
                                    }),
                                  },
                                );
                              }
                            } catch (err) {
                              setTransError(
                                t("recordDetail.uploadFailed", {
                                  error:
                                    err instanceof Error
                                      ? err.message
                                      : t("recordDetail.unknownError"),
                                }),
                              );
                            }
                          }
                          setAttachUploading(false);
                          await refreshAttachments();
                        }}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* ══ Two-column area: activity (70%) + sidebar (30%) ═ */}
      </div>
      {/* close rcd-cards */}
      <div className="rcd-two-col">
        {/* Activity panel */}
        <div className="rcd-card rcd-activity-card">
          {/* Tab bar */}
          <div
            className="rcd-tabs"
            ref={tabsScrollRef}
            onMouseDown={handleTabsMouseDown}
            onMouseMove={handleTabsMouseMove}
            onMouseUp={endTabsDrag}
            onMouseLeave={endTabsDrag}
          >
            <button
              type="button"
              className={`rcd-tab ${activeTab === "comments" ? "rcd-tab-active" : ""}`}
              onClick={() => setActiveTab("comments")}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
              </svg>
              {t("recordDetail.tabComments")}
              {commentEvents.length > 0 && (
                <span className="rcd-tab-count">{commentEvents.length}</span>
              )}
            </button>
            <button
              type="button"
              className={`rcd-tab ${activeTab === "history" ? "rcd-tab-active" : ""}`}
              onClick={() => {
                setActiveTab("history");
                void loadHistory();
              }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
              {t("recordDetail.tabHistory")}
              {historyLoaded && timelineEvents.length > 0 && (
                <span className="rcd-tab-count">{timelineEvents.length}</span>
              )}
            </button>
            {record.canAddChildren && (
              <button
                type="button"
                className={`rcd-tab ${activeTab === "subtasks" ? "rcd-tab-active" : ""}`}
                onClick={() => setActiveTab("subtasks")}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />
                </svg>
                {t("recordDetail.tabSubtasks")}
                {children.length > 0 && (
                  <span className="rcd-tab-count">{children.length}</span>
                )}
              </button>
            )}
            <button
              type="button"
              className={`rcd-tab ${activeTab === "linked" ? "rcd-tab-active" : ""}`}
              onClick={() => setActiveTab("linked")}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
              </svg>
              {t("recordDetail.tabLinked")}
              {linkedTickets.length > 0 && (
                <span className="rcd-tab-count">{linkedTickets.length}</span>
              )}
            </button>
            {(isOwner || isAdminOrAgent) && (
              <button
                type="button"
                className={`rcd-tab ${activeTab === "access-requests" ? "rcd-tab-active" : ""}`}
                onClick={() => {
                  setActiveTab("access-requests");
                  void loadAccessRequests();
                }}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <line x1="19" y1="8" x2="19" y2="14" />
                  <line x1="22" y1="11" x2="16" y2="11" />
                </svg>
                {t("recordDetail.tabAccessRequests")}
                {accessReqList.filter((r) => r.status === "pending").length >
                  0 && (
                  <span className="rcd-tab-count rcd-tab-count-warn">
                    {accessReqList.filter((r) => r.status === "pending").length}
                  </span>
                )}
              </button>
            )}
          </div>

          {/* Tab content */}
          <div className="rcd-tab-panel">
            {activeTab === "comments" ? (
              <>
                <div
                  className="rcd-tab-scroll rcd-comments-scroll"
                  ref={commentsScrollRef}
                >
                  {topLevelComments.length === 0 ? (
                    <p className="rcd-empty-hint rcd-empty-hint-feed">
                      {t("recordDetail.noComments")}
                    </p>
                  ) : (
                    <div className="rcd-feed-list">
                      {topLevelComments.map((root) => (
                        <React.Fragment key={root.id}>
                          {renderCommentNode(root, 0)}
                        </React.Fragment>
                      ))}
                    </div>
                  )}
                </div>
                <div className="rcd-composer-dock">
                  {canComment ? (
                    <CommentComposer
                      users={users}
                      replyTo={replyTo}
                      entityId={id ?? ""}
                      moduleSlug={typeSlug ?? ""}
                      onCancel={() => setReplyTo(null)}
                      onSubmit={(text, mentions, replyToId, fileIds) =>
                        submitComment(text, mentions, replyToId, fileIds).then(
                          (posted) => {
                            if (posted) setReplyTo(null);
                            return posted;
                          },
                        )
                      }
                    />
                  ) : myAccessEntry?.level === "read_only" ? (
                    <div className="rcd-readonly-notice">
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <rect
                          x="3"
                          y="11"
                          width="18"
                          height="11"
                          rx="2"
                          ry="2"
                        />
                        <path d="M7 11V7a5 5 0 0110 0v4" />
                      </svg>
                      <span style={{ flex: 1 }}>
                        {t("recordDetail.readOnlyNotice")}
                        {myAccessReqStatus === "pending"
                          ? ` ${t("recordDetail.commentAccessPending")}`
                          : myAccessReqStatus === "rejected"
                            ? ` ${t("recordDetail.commentAccessDeclined")}`
                            : ""}
                      </span>
                      {myAccessReqStatus !== "pending" && (
                        <button
                          type="button"
                          className="rcd-readonly-req-btn"
                          disabled={requestingAccess}
                          onClick={() => setConfirmReqLevel("read_comment")}
                        >
                          {myAccessReqStatus === "rejected"
                            ? t("recordDetail.requestAgain")
                            : t("recordDetail.requestCommentAccess")}
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              </>
            ) : activeTab === "history" ? (
              <div className="rcd-tab-scroll" ref={historyScrollRef}>
                {historyLoading ? (
                  <div className="portal-loading" style={{ padding: "32px 0" }}>
                    <div className="spinner" />
                  </div>
                ) : !historyLoaded ? (
                  <p className="rcd-empty-hint rcd-empty-hint-feed">
                    {t("recordDetail.loadingHistory")}
                  </p>
                ) : timelineEvents.length === 0 ? (
                  <p className="rcd-empty-hint rcd-empty-hint-feed">
                    {t("recordDetail.noHistory")}
                  </p>
                ) : (
                  <div className="rcd-feed-list">
                    {historyStartsAfterRecord(
                      record.createdAt,
                      historyEvents,
                    ) && (
                      <div className="rcd-readonly-notice" role="note">
                        <span style={{ flex: 1 }}>
                          {t("recordDetail.sampleHistoryNotice")}
                        </span>
                      </div>
                    )}
                    {sortedAll
                      .filter((e) => e.metadata?.type !== "comment")
                      .map((event) => (
                        <React.Fragment key={event.id}>
                          {renderFeedEvent(event)}
                          {/* docs/specs/third-party-api-origin-tagging.md R5 —
                              appended as a sibling rather than threaded through
                              renderFeedEvent's many per-type branches. */}
                          {event.origin && (
                            <div
                              className="rcd-feed-event-body"
                              style={{ marginTop: "-4px", marginLeft: "30px" }}
                            >
                              <OriginTag origin={event.origin} size="compact" />
                            </div>
                          )}
                        </React.Fragment>
                      ))}
                  </div>
                )}
              </div>
            ) : activeTab === "subtasks" ? (
              <div className="rcd-tab-scroll">
                {childNotice && (
                  <div
                    className="portal-alert-error"
                    role="status"
                    style={{
                      marginBottom: "12px",
                      display: "flex",
                      justifyContent: "space-between",
                      gap: "12px",
                    }}
                  >
                    <span>{childNotice}</span>
                    <button
                      type="button"
                      aria-label={t("recordDetail.dismissNotice")}
                      onClick={() => setChildNotice(null)}
                    >
                      ×
                    </button>
                  </div>
                )}
                {canCreateChild && !record.deletedAt && (
                  <div className="rcd-linked-tab-actions">
                    <button
                      type="button"
                      className="rcd-tab-action-icon-btn"
                      title={t("recordDetail.addSubtask")}
                      aria-label={t("recordDetail.addSubtask")}
                      onClick={() => {
                        setShowCreateChild(true);
                        setNewChildTitle("");
                        setCreateChildError(null);
                      }}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <line x1="12" y1="5" x2="12" y2="19" />
                        <line x1="5" y1="12" x2="19" y2="12" />
                      </svg>
                    </button>
                  </div>
                )}
                {childrenLoading ? (
                  <p className="rcd-empty-hint rcd-empty-hint-feed">
                    {t("recordDetail.loading")}
                  </p>
                ) : children.length === 0 ? (
                  <p className="rcd-empty-hint rcd-empty-hint-feed">
                    {t("recordDetail.noSubtasks")}
                  </p>
                ) : (
                  <>
                    {(() => {
                      const closed = children.filter(
                        (c) =>
                          c.deletedAt !== null || c.currentState === "closed",
                      ).length;
                      const pct = Math.round((closed / children.length) * 100);
                      return (
                        <div
                          className="rcd-subtasks-progress-wrap"
                          title={t("recordDetail.subtasksClosed", {
                            closed,
                            total: children.length,
                          })}
                        >
                          <div className="rcd-subtasks-progress-bar">
                            <div
                              className="rcd-subtasks-progress-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="rcd-subtasks-progress-label">
                            {closed}/{children.length}
                          </span>
                        </div>
                      );
                    })()}
                    <div className="rcd-table-wrap">
                      <table className="rcd-table">
                        <thead>
                          <tr>
                            <th>{t("recordDetail.colTicket")}</th>
                            <th>{t("recordDetail.fieldState")}</th>
                            <th>{t("recordDetail.infoDueDate")}</th>
                            <th>{t("recordDetail.colAssignee")}</th>
                            <th>{t("recordDetail.infoCreated")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {children.map((child) => {
                            const childTitleField = [
                              "subject",
                              "title",
                              "name",
                            ].find((k) => child.fields[k]);
                            const childTitle = childTitleField
                              ? String(child.fields[childTitleField])
                              : `#${child.id.slice(0, 8)}`;
                            const isClosed =
                              child.deletedAt !== null ||
                              child.currentState === "closed";
                            const assignee = users.find(
                              (u) => u.userId === child.assignedTo,
                            );
                            const childState = CHILD_TICKET_STATES.find(
                              (s) => s.name === child.currentState,
                            );
                            const dueDate =
                              child.dueDate &&
                              !isNaN(new Date(child.dueDate).getTime())
                                ? new Date(child.dueDate)
                                : null;

                            // Urgency: days until due (negative = overdue)
                            const now = new Date();
                            now.setHours(0, 0, 0, 0);
                            const dueDaysDiff = dueDate
                              ? Math.ceil(
                                  (dueDate.getTime() - now.getTime()) /
                                    86400000,
                                )
                              : null;
                            const isPastDue =
                              dueDaysDiff !== null && dueDaysDiff < 0;
                            const isDueToday = dueDaysDiff === 0;
                            const isDueSoon =
                              dueDaysDiff !== null && dueDaysDiff === 1;

                            const dueDateStr = dueDate
                              ? dueDate.toLocaleDateString(undefined, {
                                  month: "short",
                                  day: "numeric",
                                })
                              : null;
                            const dueDateLabel = (() => {
                              if (!dueDateStr || isClosed) return dueDateStr;
                              if (isPastDue)
                                return t("recordDetail.overdue", {
                                  date: dueDateStr,
                                });
                              if (isDueToday) return t("recordDetail.dueToday");
                              if (isDueSoon)
                                return t("recordDetail.dueTomorrow");
                              return dueDateStr;
                            })();

                            const creator = child.createdBy
                              ? users.find((u) => u.userId === child.createdBy)
                              : undefined;
                            const createdDateStr = new Date(
                              child.createdAt,
                            ).toLocaleDateString(undefined, {
                              month: "short",
                              day: "numeric",
                            });

                            return (
                              <tr
                                key={child.id}
                                className={`rcd-table-row ${isClosed ? "rcd-table-row-closed" : ""}`}
                                onClick={() =>
                                  void navigate(
                                    `/records/${typeSlug ?? ""}/${child.id}`,
                                  )
                                }
                              >
                                <td>
                                  <div className="rcd-table-ticket">
                                    <span className="rcd-table-ticket-title">
                                      {childTitle}
                                    </span>
                                    <span className="rcd-child-id">
                                      #{child.id.slice(0, 6)}
                                    </span>
                                    {child.origin && (
                                      <OriginTag
                                        origin={child.origin}
                                        size="compact"
                                      />
                                    )}
                                  </div>
                                </td>
                                <td>
                                  {childState && (
                                    <span
                                      className="rcd-child-state"
                                      style={
                                        childState.color
                                          ? {
                                              color: childState.color,
                                              background: `${childState.color}18`,
                                              borderColor: `${childState.color}40`,
                                            }
                                          : undefined
                                      }
                                    >
                                      <span
                                        className="rcd-state-dot"
                                        style={
                                          childState.color
                                            ? { background: childState.color }
                                            : undefined
                                        }
                                      />
                                      {childState.label}
                                    </span>
                                  )}
                                </td>
                                <td>
                                  {dueDateLabel && (
                                    <span
                                      className={`rcd-child-due${isPastDue || isDueToday ? " rcd-child-due-overdue" : isDueSoon ? " rcd-child-due-warn" : ""}`}
                                    >
                                      {dueDateLabel}
                                    </span>
                                  )}
                                </td>
                                <td>
                                  {assignee ? (
                                    <div className="rcd-table-assignee">
                                      <span className="rcd-child-card-avatar">
                                        {(
                                          assignee.displayName ?? assignee.email
                                        )
                                          .slice(0, 1)
                                          .toUpperCase()}
                                      </span>
                                      <span className="rcd-child-card-assignee-name">
                                        {assignee.displayName ?? assignee.email}
                                      </span>
                                    </div>
                                  ) : (
                                    <span className="rcd-child-card-assignee-name rcd-child-unassigned">
                                      {t("recordDetail.unassigned")}
                                    </span>
                                  )}
                                </td>
                                <td className="rcd-table-muted">
                                  {createdDateStr}
                                  {creator &&
                                    ` · ${creator.displayName ?? creator.email}`}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            ) : activeTab === "linked" ? (
              <div className="rcd-tab-scroll">
                {!record.deletedAt && canLinkOrCreateSubtask && (
                  <div className="rcd-linked-tab-actions">
                    <button
                      type="button"
                      className="rcd-tab-action-icon-btn"
                      title={t("recordDetail.linkTicket")}
                      aria-label={t("recordDetail.linkTicket")}
                      onClick={() => void openLinkModal()}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <line x1="12" y1="5" x2="12" y2="19" />
                        <line x1="5" y1="12" x2="19" y2="12" />
                      </svg>
                    </button>
                  </div>
                )}
                {linkedTicketsLoading ? (
                  <p className="rcd-empty-hint rcd-empty-hint-feed">
                    {t("recordDetail.loading")}
                  </p>
                ) : linkedTickets.length === 0 ? (
                  <p className="rcd-empty-hint rcd-empty-hint-feed">
                    {t("recordDetail.noLinkedTickets")}
                  </p>
                ) : (
                  <div className="rcd-table-wrap">
                    <table className="rcd-table">
                      <thead>
                        <tr>
                          <th>{t("recordDetail.colTicket")}</th>
                          <th>{t("recordDetail.colWorkflow")}</th>
                          <th>{t("recordDetail.tabLinked")}</th>
                          <th>{t("recordDetail.colCreatedBy")}</th>
                          <th className="rcd-table-actions-col">
                            {t("recordDetail.colActions")}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {linkedTickets.map((lt) => {
                          const isDeleted = lt.deleted || !lt.typeSlug;
                          const creator = lt.targetCreatedBy
                            ? users.find((u) => u.userId === lt.targetCreatedBy)
                            : undefined;
                          return (
                            <tr
                              key={lt.relationId}
                              className={`rcd-table-row ${isDeleted ? "rcd-table-row-closed" : ""}`}
                              onClick={
                                isDeleted
                                  ? undefined
                                  : () =>
                                      void navigate(
                                        `/records/${lt.typeSlug}/${lt.targetId}`,
                                      )
                              }
                            >
                              <td>
                                <div className="rcd-table-ticket">
                                  <span className="rcd-table-ticket-title">
                                    {isDeleted
                                      ? t("recordDetail.linkedTicketDeleted")
                                      : lt.title}
                                  </span>
                                  {!isDeleted && (
                                    <span className="rcd-child-id">
                                      #{lt.targetId.slice(0, 6)}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>
                                {lt.workflowName && (
                                  <span className="rcd-child-state">
                                    {lt.workflowName}
                                  </span>
                                )}
                              </td>
                              <td className="rcd-table-muted">
                                {new Date(lt.linkedAt).toLocaleDateString()}
                              </td>
                              <td className="rcd-table-muted">
                                {lt.targetCreatedAt
                                  ? new Date(
                                      lt.targetCreatedAt,
                                    ).toLocaleDateString()
                                  : "—"}
                                {creator &&
                                  ` · ${creator.displayName ?? creator.email}`}
                              </td>
                              <td className="rcd-table-actions-col">
                                <button
                                  type="button"
                                  className="rcd-sidebar-add"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setUnlinkConfirm(lt.relationId);
                                  }}
                                >
                                  {t("recordDetail.unlink")}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : (
              <div className="rcd-tab-scroll">
                {!accessReqLoaded ? (
                  <div className="portal-loading" style={{ padding: "32px 0" }}>
                    <div className="spinner" />
                  </div>
                ) : accessReqList.length === 0 ? (
                  <p className="rcd-empty-hint rcd-empty-hint-feed">
                    {t("recordDetail.noAccessRequests")}
                  </p>
                ) : (
                  <div className="rcd-areq-list">
                    {accessReqList.map((req) => {
                      const requesterName =
                        users.find((u) => u.userId === req.requesterId)
                          ?.displayName ?? req.requesterId.slice(0, 12);
                      return (
                        <div
                          key={req.id}
                          className={`rcd-areq-row rcd-areq-row--${req.status}`}
                        >
                          <div className="rcd-areq-meta">
                            <span className="rcd-areq-name">
                              {requesterName}
                            </span>
                            <span className="rcd-areq-level">
                              {req.requestedLevel === "read_only"
                                ? t("recordDetail.reqViewOnly")
                                : req.requestedLevel === "read_comment"
                                  ? t("recordDetail.reqViewComment")
                                  : t("recordDetail.reqFullAccess")}
                            </span>
                            <span
                              className={`rcd-areq-status rcd-areq-status--${req.status}`}
                            >
                              {req.status === "pending"
                                ? t("recordDetail.statusPending")
                                : req.status === "approved"
                                  ? t("recordDetail.statusApproved")
                                  : t("recordDetail.statusRejected")}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="rcd-areq-action-btn"
                            onClick={() => {
                              setResolveLevel(req.requestedLevel);
                              setResolveModal({
                                reqId: req.id,
                                requesterId: req.requesterId,
                                currentRequestedLevel: req.requestedLevel,
                              });
                            }}
                          >
                            {req.status === "pending"
                              ? t("recordDetail.review")
                              : t("recordDetail.change")}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {/* close rcd-activity-card */}

        {/* ── Right sidebar ──────────────────────────────── */}
        <div className="rcd-sidebar">
          {/* People with access — always visible */}
          <div className="rcd-sidebar-section">
            <div className="rcd-sidebar-hdr">
              <span className="rcd-sidebar-hdr-title">
                {t("recordDetail.sidebarAccess")}
                {accessUsers.length > 0 && (
                  <span className="rcd-sidebar-count">
                    {accessUsers.length}
                  </span>
                )}
              </span>
            </div>
            <div className="rcd-sidebar-body">
              {accessUsers.length === 0 ? (
                <p className="rcd-sidebar-hint" style={{ padding: "8px 0" }}>
                  {t("recordDetail.noOneHasAccess")}
                </p>
              ) : (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  {accessUsers.map((u) => (
                    <AccessUserRow
                      key={u.userId}
                      user={u}
                      isAdminOrAgent={isAdminOrAgent}
                      isRecordDeleted={!!record.deletedAt}
                      onChangeAccess={(payload) => {
                        setAccessChangeModal(payload);
                        setAccessChangeSelection(payload.currentLevel);
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
            {/* close rcd-sidebar-body */}
          </div>
        </div>
        {/* close rcd-sidebar */}
      </div>
      {/* close rcd-two-col */}

      {/* ── Access change modal (change level / remove) ──── */}
      <Dialog
        open={accessChangeModal !== null}
        onOpenChange={(next) => {
          if (!next) setAccessChangeModal(null);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">
                {t("recordDetail.changeAccessTitle", {
                  name: accessChangeModal?.displayName ?? "",
                })}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                marginBottom: "12px",
              }}
            >
              {(["read_only", "read_comment"] as const).map((level) => {
                const label =
                  level === "read_only"
                    ? t("recordDetail.levelReadOnly")
                    : t("recordDetail.levelComment");
                const desc =
                  level === "read_only"
                    ? t("recordDetail.levelReadOnlyDesc")
                    : t("recordDetail.levelCommentDesc");
                const selected = accessChangeSelection === level;
                return (
                  <label
                    key={level}
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: "10px",
                      padding: "10px 12px",
                      border: `1.5px solid ${selected ? "#6366f1" : "rgba(255,255,255,0.12)"}`,
                      borderRadius: "8px",
                      cursor: "pointer",
                      background: selected
                        ? "rgba(99,102,241,0.15)"
                        : "rgba(255,255,255,0.04)",
                    }}
                  >
                    <input
                      type="radio"
                      name="accessLevel"
                      value={level}
                      checked={selected}
                      onChange={() => setAccessChangeSelection(level)}
                      style={{ marginTop: "2px", accentColor: "#6366f1" }}
                    />
                    <span>
                      <span
                        style={{
                          fontSize: "13px",
                          fontWeight: 600,
                          display: "block",
                          color: "var(--text-primary, #f1f5f9)",
                        }}
                      >
                        {label}
                      </span>
                      <span
                        style={{
                          fontSize: "12px",
                          color: "var(--text-muted, #94a3b8)",
                        }}
                      >
                        {desc}
                      </span>
                    </span>
                  </label>
                );
              })}
              <label
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "10px",
                  padding: "10px 12px",
                  border: `1.5px solid ${accessChangeSelection === "remove" ? "#ef4444" : "rgba(255,255,255,0.12)"}`,
                  borderRadius: "8px",
                  cursor: "pointer",
                  background:
                    accessChangeSelection === "remove"
                      ? "rgba(239,68,68,0.12)"
                      : "rgba(255,255,255,0.04)",
                }}
              >
                <input
                  type="radio"
                  name="accessLevel"
                  value="remove"
                  checked={accessChangeSelection === "remove"}
                  onChange={() => setAccessChangeSelection("remove")}
                  style={{ marginTop: "2px", accentColor: "#ef4444" }}
                />
                <span>
                  <span
                    style={{
                      fontSize: "13px",
                      fontWeight: 600,
                      display: "block",
                      color:
                        accessChangeSelection === "remove"
                          ? "#ef4444"
                          : "var(--text-primary, #f1f5f9)",
                    }}
                  >
                    {t("recordDetail.removeAccess")}
                  </span>
                  <span
                    style={{
                      fontSize: "12px",
                      color: "var(--text-muted, #94a3b8)",
                    }}
                  >
                    {accessChangeModal?.isAssigned
                      ? t("recordDetail.removeAccessAssignedDesc")
                      : t("recordDetail.removeAccessDesc")}
                  </span>
                </span>
              </label>
            </div>
          </div>
          <div className="modal-footer">
            <Button
              variant="secondary"
              onClick={() => setAccessChangeModal(null)}
              disabled={accessChangeSaving}
            >
              {t("recordDetail.cancel")}
            </Button>
            <button
              style={{
                background:
                  accessChangeSelection === "remove"
                    ? "#ef4444"
                    : "var(--accent-color, #6366f1)",
                color: "#fff",
                border: "none",
                borderRadius: "6px",
                padding: "7px 16px",
                fontSize: "13px",
                fontWeight: 600,
                cursor: accessChangeSaving ? "not-allowed" : "pointer",
                opacity: accessChangeSaving ? 0.7 : 1,
              }}
              disabled={accessChangeSaving}
              onClick={() => void handleAccessChange()}
            >
              {accessChangeSaving
                ? t("recordDetail.saving")
                : accessChangeSelection === "remove"
                  ? t("recordDetail.removeAccess")
                  : t("recordDetail.saveChanges")}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Mention-grant confirmation modal ─────────────── */}
      <Dialog
        open={pendingMentionGrant !== null}
        onOpenChange={(next) => {
          if (!next) cancelMentionGrant();
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">
                {t("recordDetail.grantAccessTitle")}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            {/* Yellow warning banner */}
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: "10px",
                padding: "10px 12px",
                background: "#fffbeb",
                border: "1px solid #fde68a",
                borderRadius: "8px",
                marginBottom: "14px",
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#d97706"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ flexShrink: 0, marginTop: "1px" }}
                aria-hidden="true"
              >
                <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <div style={{ fontSize: "13px", color: "#92400e" }}>
                <strong>
                  {(pendingMentionGrant?.newUsers ?? [])
                    .map((u) => u.displayName ?? u.email)
                    .join(", ")}
                </strong>{" "}
                {t("recordDetail.mentionNoAccess", {
                  count: pendingMentionGrant?.newUsers.length ?? 0,
                })}
              </div>
            </div>
            {/* Level picker */}
            <div
              style={{ display: "flex", flexDirection: "column", gap: "8px" }}
            >
              {(
                [
                  [
                    "read_only",
                    t("recordDetail.levelReadOnly"),
                    t("recordDetail.levelReadOnlyDesc"),
                  ],
                  [
                    "read_comment",
                    t("recordDetail.levelComment"),
                    t("recordDetail.levelCommentDesc"),
                  ],
                ] as const
              ).map(([level, label, desc]) => {
                const selected = pendingMentionGrant?.selectedLevel === level;
                return (
                  <label
                    key={level}
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: "10px",
                      padding: "10px 12px",
                      border: `1.5px solid ${selected ? "#6366f1" : "rgba(255,255,255,0.12)"}`,
                      borderRadius: "8px",
                      cursor: "pointer",
                      background: selected
                        ? "rgba(99,102,241,0.15)"
                        : "rgba(255,255,255,0.04)",
                    }}
                  >
                    <input
                      type="radio"
                      name="mentionLevel"
                      value={level}
                      checked={selected}
                      onChange={() =>
                        setPendingMentionGrant((p) =>
                          p ? { ...p, selectedLevel: level } : p,
                        )
                      }
                      style={{ marginTop: "2px", accentColor: "#6366f1" }}
                    />
                    <span>
                      <span
                        style={{
                          fontSize: "13px",
                          fontWeight: 600,
                          display: "block",
                          color: "var(--text-primary, #f1f5f9)",
                        }}
                      >
                        {label}
                        {level === "read_comment" && (
                          <span
                            style={{
                              fontWeight: 400,
                              color: "var(--text-muted, #94a3b8)",
                              marginLeft: "6px",
                              fontSize: "12px",
                            }}
                          >
                            {t("recordDetail.recommended")}
                          </span>
                        )}
                      </span>
                      <span
                        style={{
                          fontSize: "12px",
                          color: "var(--text-muted, #94a3b8)",
                        }}
                      >
                        {desc}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
          <div className="modal-footer">
            <Button variant="secondary" onClick={cancelMentionGrant}>
              {t("recordDetail.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (!pendingMentionGrant) return;
                const { text, mentions, replyTo, selectedLevel } =
                  pendingMentionGrant;
                const settle = mentionGrantSettleRef.current;
                mentionGrantSettleRef.current = null;
                setPendingMentionGrant(null);
                const existingIds = new Set(accessList.map((e) => e.userId));
                const mentionEntries = mentions.map((uid) => ({
                  userId: uid,
                  level: existingIds.has(uid)
                    ? ((accessList.find((e) => e.userId === uid)?.level ??
                        "read_comment") as AccessLevel)
                    : selectedLevel,
                }));
                doSubmitComment(
                  text,
                  mentionEntries,
                  replyTo,
                  pendingMentionGrant.fileIds ?? [],
                ).then(
                  () => settle?.resolve(true),
                  (err: unknown) => settle?.reject(err),
                );
              }}
            >
              {t("recordDetail.grantAndPost")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Archive confirmation modal ───────────────────── */}
      <AlertDialog
        open={archiveConfirm !== null}
        onOpenChange={(next) => {
          if (!next) setArchiveConfirm(null);
        }}
      >
        <AlertDialogContent className="modal" style={DIALOG_CONTENT_RESET}>
          <div className="modal-header">
            <AlertDialogTitle asChild>
              <h3 className="modal-title">{t("recordDetail.archiveTitle")}</h3>
            </AlertDialogTitle>
          </div>
          <div className="modal-body">
            <AlertDialogDescription asChild>
              <p className="rcd-modal-desc">
                <Trans
                  i18nKey="recordDetail.archiveDesc"
                  count={archiveConfirm?.childCount ?? 0}
                  components={{ strong: <strong /> }}
                />
              </p>
            </AlertDialogDescription>
          </div>
          <AlertDialogFooter className="modal-footer">
            <AlertDialogCancel asChild>
              <Button variant="secondary">{t("recordDetail.cancel")}</Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                variant="primary"
                className="rcd-btn-archive-confirm"
                disabled={archiving}
                onClick={(e) => {
                  e.preventDefault();
                  void archiveRecord(true);
                }}
              >
                {archiving
                  ? t("recordDetail.archiving")
                  : t("recordDetail.archiveAll", {
                      count: (archiveConfirm?.childCount ?? 0) + 1,
                    })}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Create sub-task modal ────────────────────────── */}
      <Dialog
        open={showCreateChild}
        onOpenChange={(next) => {
          if (!next) {
            setShowCreateChild(false);
            setNewChildTitle("");
            setNewChildAssignedTo("");
            setNewChildDueDate("");
            setNewChildDescription("");
            setCreateChildError(null);
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">{t("recordDetail.newSubtask")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            {createChildError && (
              <div
                className="portal-alert-error"
                style={{ marginBottom: "12px" }}
              >
                {createChildError}
              </div>
            )}
            <div className="form-group">
              <label className="form-label">
                {t("recordDetail.titleRequired")}
              </label>
              <input
                className="form-input"
                type="text"
                placeholder={t("recordDetail.subtaskTitlePlaceholder")}
                value={newChildTitle}
                onChange={(e) => setNewChildTitle(e.target.value)}
                autoFocus
              />
            </div>
            <div className="form-group">
              <label className="form-label">{t("recordDetail.assignTo")}</label>
              <AssignDropdown
                value={newChildAssignedTo}
                users={users}
                onChange={setNewChildAssignedTo}
                className="asgn-drop-full"
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="new-child-due">
                {t("recordDetail.dueDateRequired")}
              </label>
              <input
                id="new-child-due"
                className="form-input"
                type="datetime-local"
                value={newChildDueDate}
                onChange={(e) => setNewChildDueDate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="new-child-severity">
                {t("recordDetail.severityRequired")}
              </label>
              <select
                id="new-child-severity"
                className="form-input"
                value={newChildSeverity}
                onChange={(e) =>
                  // The options are exactly SEVERITY_LEVELS.
                  setNewChildSeverity(e.target.value as Severity)
                }
              >
                {SEVERITY_LEVELS.map((s) => (
                  <option key={s} value={s}>
                    {SEVERITY_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="new-child-remark">
                {t("recordDetail.remarkRequired")}
              </label>
              <textarea
                id="new-child-remark"
                className="form-input"
                rows={2}
                placeholder={t("recordDetail.subtaskRemarkPlaceholder")}
                value={newChildRemark}
                onChange={(e) => setNewChildRemark(e.target.value)}
                style={{ resize: "vertical" }}
              />
            </div>
            <div className="form-group">
              <label className="form-label">
                {t("recordDetail.description")}
              </label>
              <textarea
                className="form-input"
                rows={3}
                placeholder={t("recordDetail.subtaskDescriptionPlaceholder")}
                value={newChildDescription}
                onChange={(e) => setNewChildDescription(e.target.value)}
                style={{ resize: "vertical" }}
              />
            </div>
          </div>
          <div className="modal-footer">
            <Button
              variant="secondary"
              onClick={() => {
                setShowCreateChild(false);
                setNewChildTitle("");
                setNewChildAssignedTo("");
                setNewChildDueDate("");
                setNewChildDescription("");
                setNewChildRemark("");
                setNewChildSeverity(DEFAULT_SEVERITY);
                setCreateChildError(null);
              }}
            >
              {t("recordDetail.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={creatingChild}
              onClick={() => void createChild()}
            >
              {creatingChild
                ? t("recordDetail.creating")
                : t("recordDetail.createSubtask")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Admin state override (docs/specs/state-override.md) ──── */}
      <Dialog
        open={overrideOpen}
        onOpenChange={(next) => {
          if (!next) {
            setOverrideOpen(false);
            setOverrideTarget("");
            setOverrideReason("");
            setOverrideError(null);
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">
                {t("recordDetail.overrideStateTitle")}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            <p className="rd-muted" style={{ marginBottom: "12px" }}>
              {t("recordDetail.overrideDesc")}
            </p>
            {overrideError && (
              <div
                className="portal-alert-error"
                style={{ marginBottom: "12px" }}
              >
                {overrideError}
              </div>
            )}
            <div className="form-group">
              <label className="form-label" htmlFor="override-target">
                {t("recordDetail.moveToRequired")}
              </label>
              <select
                id="override-target"
                className="form-input"
                value={overrideTarget}
                disabled={overriding}
                onChange={(e) => setOverrideTarget(e.target.value)}
              >
                <option value="">{t("recordDetail.selectStep")}</option>
                {allStates
                  .filter((st) => st.name !== record.currentState)
                  .map((st) => (
                    <option key={st.name} value={st.name}>
                      {st.label || st.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="override-reason">
                {t("recordDetail.reasonRequired")}
              </label>
              <textarea
                id="override-reason"
                className="form-input"
                rows={3}
                value={overrideReason}
                disabled={overriding}
                onChange={(e) => setOverrideReason(e.target.value)}
              />
            </div>
          </div>
          <div className="modal-footer">
            <Button
              variant="secondary"
              onClick={() => {
                setOverrideOpen(false);
                setOverrideTarget("");
                setOverrideReason("");
                setOverrideError(null);
              }}
            >
              {t("recordDetail.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={overriding}
              onClick={() => void submitOverride()}
            >
              {overriding
                ? t("recordDetail.overriding")
                : t("recordDetail.overrideStateTitle")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Add tag modal (docs/specs/ticket-severity-and-tags.md R4) ──── */}
      <Dialog
        open={tagModalOpen}
        onOpenChange={(next) => {
          if (!next) {
            setTagModalOpen(false);
            setNewTagText("");
            setTagError(null);
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">{t("recordDetail.addTagTitle")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            {tagError && (
              <div
                className="portal-alert-error"
                style={{ marginBottom: "12px" }}
              >
                {tagError}
              </div>
            )}
            <div className="form-group">
              <label className="form-label">{t("recordDetail.tag")}</label>
              <input
                className="form-input"
                type="text"
                placeholder={t("recordDetail.tagPlaceholder")}
                value={newTagText}
                disabled={addingTag}
                onChange={(e) => setNewTagText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void addTag();
                  }
                }}
                autoFocus
              />
            </div>
          </div>
          <div className="modal-footer">
            <Button variant="secondary" onClick={() => setTagModalOpen(false)}>
              {t("recordDetail.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={addingTag || !newTagText.trim()}
              onClick={() => void addTag()}
            >
              {addingTag ? t("recordDetail.adding") : t("recordDetail.add")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Link ticket modal ────────────────────────────── */}
      {showLinkModal && (
        <div
          className="modal-overlay"
          onClick={() => {
            setShowLinkModal(false);
            setLinkQuery("");
            setLinkError(null);
          }}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                {linkStep === "tickets" && (
                  <button
                    type="button"
                    className="rcd-bc-link"
                    style={{ marginRight: 8 }}
                    onClick={() => {
                      setLinkStep("workflows");
                      setSelectedLinkWorkflow(null);
                      setLinkQuery("");
                    }}
                  >
                    ←
                  </button>
                )}
                {linkStep === "workflows"
                  ? t("recordDetail.linkChooseWorkflow")
                  : t("recordDetail.linkTitleWorkflow", {
                      workflow: selectedLinkWorkflow?.workflowName ?? "",
                    })}
              </h3>
              <button
                className="modal-close"
                onClick={() => {
                  setShowLinkModal(false);
                  setLinkQuery("");
                  setLinkError(null);
                }}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              {linkError && (
                <div
                  className="portal-alert-error"
                  style={{ marginBottom: "12px" }}
                >
                  {linkError}
                </div>
              )}
              {linkCandidatesLoading ? (
                <p className="rcd-sidebar-hint">{t("recordDetail.loading")}</p>
              ) : linkStep === "workflows" ? (
                linkWorkflows.length === 0 ? (
                  <p className="rcd-sidebar-hint">
                    {t("recordDetail.noLinkWorkflows")}
                  </p>
                ) : (
                  <div className="rcd-sidebar-children">
                    {linkWorkflows.map((w) => (
                      <button
                        key={w.workflowId}
                        type="button"
                        className="rcd-child-card"
                        style={{
                          width: "100%",
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                        onClick={() => {
                          setSelectedLinkWorkflow(w);
                          setLinkStep("tickets");
                          setLinkQuery("");
                        }}
                      >
                        <div className="rcd-child-card-title-row">
                          <span className="rcd-child-card-title">
                            {w.workflowName}
                          </span>
                          <span className="rcd-sidebar-count">
                            {(linkTicketsByWorkflow[w.workflowId] ?? []).length}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )
              ) : (
                <>
                  <div className="form-group">
                    <label className="form-label">
                      {t("recordDetail.searchTicketsIn", {
                        workflow: selectedLinkWorkflow?.workflowName ?? "",
                      })}
                    </label>
                    <input
                      className="form-input"
                      type="text"
                      placeholder={t("recordDetail.searchByTitle")}
                      value={linkQuery}
                      onChange={(e) => setLinkQuery(e.target.value)}
                      autoFocus
                    />
                  </div>
                  {(() => {
                    const alreadyLinked = new Set(
                      linkedTickets.map((lt) => lt.targetId),
                    );
                    const q = linkQuery.trim().toLowerCase();
                    const matches = (
                      linkTicketsByWorkflow[
                        selectedLinkWorkflow?.workflowId ?? ""
                      ] ?? []
                    )
                      .filter((c) => !alreadyLinked.has(c.id))
                      .filter((c) => !q || c.title.toLowerCase().includes(q))
                      .slice(0, 25);
                    if (matches.length === 0) {
                      return (
                        <p className="rcd-sidebar-hint">
                          {t("recordDetail.noMatchingTickets")}
                        </p>
                      );
                    }
                    return (
                      <div className="rcd-sidebar-children">
                        {matches.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className="rcd-child-card"
                            style={{
                              width: "100%",
                              textAlign: "left",
                              cursor: "pointer",
                            }}
                            onClick={() => setPendingLinkTarget(c)}
                          >
                            <div className="rcd-child-card-title-row">
                              <span className="rcd-child-card-title">
                                {c.title}
                              </span>
                              <span className="rcd-child-id">
                                #{c.id.slice(0, 6)}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Confirm link ─────────────────────────────────── */}
      {pendingLinkTarget && (
        <div
          className="modal-overlay"
          onClick={() => !linkSubmitting && setPendingLinkTarget(null)}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                {t("recordDetail.linkConfirmTitle")}
              </h3>
              <button
                className="modal-close"
                onClick={() => setPendingLinkTarget(null)}
                disabled={linkSubmitting}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <p>
                <Trans
                  i18nKey="recordDetail.linkConfirmDesc"
                  values={{
                    title: pendingLinkTarget.title,
                    workflow: selectedLinkWorkflow?.workflowName ?? "",
                  }}
                  components={{ strong: <strong /> }}
                />
              </p>
            </div>
            <div className="modal-footer">
              <button
                className="btn-secondary"
                onClick={() => setPendingLinkTarget(null)}
                disabled={linkSubmitting}
              >
                {t("recordDetail.cancel")}
              </button>
              <button
                className="btn-primary"
                disabled={linkSubmitting}
                onClick={() => void submitLink(pendingLinkTarget.id)}
              >
                {linkSubmitting
                  ? t("recordDetail.linking")
                  : t("recordDetail.linkTicket")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Unlink confirm ───────────────────────────────── */}
      {unlinkConfirm && (
        <div className="modal-overlay" onClick={() => setUnlinkConfirm(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                {t("recordDetail.removeLinkTitle")}
              </h3>
              <button
                className="modal-close"
                onClick={() => setUnlinkConfirm(null)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <p>{t("recordDetail.removeLinkDesc")}</p>
            </div>
            <div className="modal-footer">
              <button
                className="btn-secondary"
                onClick={() => setUnlinkConfirm(null)}
              >
                {t("recordDetail.cancel")}
              </button>
              <button
                className="btn-primary"
                onClick={() => void unlinkTicket(unlinkConfirm)}
              >
                {t("recordDetail.removeLink")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Next-step requirements (ADR-033) ─────────────── */}
      {usesNextSteps && id && (
        <NextStepDialog
          step={activeStep}
          fieldDefs={fields}
          moduleSlug={typeSlug ?? "unknown"}
          entityId={id}
          busy={stepBusy}
          error={stepError}
          onConfirm={(values, userComment) => {
            if (activeStep) void takeStep(activeStep, values, userComment);
          }}
          onCancel={() => {
            setActiveStep(null);
            setStepError(null);
          }}
        />
      )}

      {/* ── Transition modal ─────────────────────────────── */}
      <Dialog
        open={stateModal !== null}
        onOpenChange={(next) => {
          if (!next) {
            setStateModal(null);
            setComment("");
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">
                {t("recordDetail.moveToTitle", {
                  name:
                    (stateModal?.label ?? "") || (stateModal?.toState ?? ""),
                })}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            <p className="rcd-modal-desc">
              <Trans
                i18nKey="recordDetail.transitionDesc"
                values={{
                  from: record.currentState,
                  to: stateModal?.toState,
                }}
                components={{ strong: <strong /> }}
              />
            </p>
            <div className="form-group">
              <label className="form-label">
                {stateModal?.requiresComment
                  ? t("recordDetail.commentLabelRequired")
                  : t("recordDetail.commentLabelOptional")}
              </label>
              <textarea
                className="form-input portal-textarea"
                rows={3}
                placeholder={t("recordDetail.transitionNotePlaceholder")}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                autoFocus
              />
            </div>
          </div>
          <div className="modal-footer">
            <Button
              variant="secondary"
              onClick={() => {
                setStateModal(null);
                setComment("");
              }}
            >
              {t("recordDetail.cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={
                (Boolean(stateModal?.requiresComment) && !comment.trim()) ||
                transitioning === stateModal?.id
              }
              onClick={() => {
                if (!stateModal) return;
                void executeTransition(stateModal, comment || undefined);
              }}
            >
              {transitioning === stateModal?.id
                ? t("recordDetail.moving")
                : t("recordDetail.confirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Confirm access-request modal. Previously gated `!accessDenied &&`
          to dodge a z-index conflict with the separate rcd-access-overlay's
          own duplicate of this modal — now a real Radix Dialog, so its
          portal renders above everything and that workaround (and the
          duplicate content inside rcd-access-overlay) is no longer needed. */}
      <Dialog
        open={confirmReqLevel !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmReqLevel(null);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <span className="modal-title">
                {t("recordDetail.requestAccessTitle")}
              </span>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ×
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            <p
              style={{
                margin: "0 0 18px",
                color: "var(--text-secondary)",
                fontSize: "14px",
              }}
            >
              {confirmReqLevel === "read_comment"
                ? t("recordDetail.requestCommentAccessDesc")
                : t("recordDetail.requestViewAccessDesc")}
            </p>
            <div className="rcd-access-modal-actions">
              <button
                type="button"
                className="portal-btn-secondary"
                onClick={() => setConfirmReqLevel(null)}
              >
                {t("recordDetail.cancel")}
              </button>
              <button
                type="button"
                className="portal-btn-primary"
                disabled={requestingAccess}
                onClick={() => {
                  if (confirmReqLevel === null) return;
                  const lvl = confirmReqLevel;
                  setConfirmReqLevel(null);
                  void submitAccessRequest(lvl);
                }}
              >
                {requestingAccess
                  ? t("recordDetail.sending")
                  : t("recordDetail.sendRequest")}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Resolve access-request modal ─────────────────────── */}
      <Dialog
        open={resolveModal !== null}
        onOpenChange={(next) => {
          if (!next) setResolveModal(null);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">
                {t("recordDetail.reviewAccessRequest")}
              </h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ✕
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            <p
              style={{
                fontSize: "13px",
                color: "var(--text-secondary)",
                marginBottom: "14px",
              }}
            >
              <Trans
                i18nKey="recordDetail.resolveRequested"
                values={{
                  name:
                    users.find((u) => u.userId === resolveModal?.requesterId)
                      ?.displayName ??
                    resolveModal?.requesterId ??
                    "",
                  level:
                    resolveModal?.currentRequestedLevel === "read_only"
                      ? t("recordDetail.levelViewOnlyShort")
                      : resolveModal?.currentRequestedLevel === "read_comment"
                        ? t("recordDetail.reqViewComment")
                        : t("recordDetail.levelFullShort"),
                }}
                components={{ strong: <strong /> }}
              />
            </p>
            <div className="modal-access-opts">
              {(
                [
                  {
                    value: "read_only",
                    label: t("recordDetail.reqViewOnly"),
                    desc: t("recordDetail.resolveViewOnlyDesc"),
                  },
                  {
                    value: "read_comment",
                    label: t("recordDetail.reqViewComment"),
                    desc: t("recordDetail.resolveViewCommentDesc"),
                  },
                  {
                    value: "read_write",
                    label: t("recordDetail.reqFullAccess"),
                    desc: t("recordDetail.resolveFullAccessDesc"),
                  },
                ] as { value: AccessLevel; label: string; desc: string }[]
              ).map((opt) => (
                <label
                  key={opt.value}
                  className={`modal-access-opt ${resolveLevel === opt.value ? "modal-access-opt--active" : ""}`}
                >
                  <input
                    type="radio"
                    name="resolve-level"
                    value={opt.value}
                    checked={resolveLevel === opt.value}
                    onChange={() => setResolveLevel(opt.value)}
                  />
                  <span className="modal-access-opt-label">{opt.label}</span>
                  <span className="modal-access-opt-desc">{opt.desc}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="modal-footer">
            <button
              type="button"
              className="portal-btn-secondary"
              disabled={resolveSaving}
              onClick={() => {
                if (!resolveModal) return;
                void resolveAccessRequest(
                  resolveModal.reqId,
                  "reject",
                  resolveLevel,
                );
              }}
            >
              {t("recordDetail.reject")}
            </button>
            <button
              type="button"
              className="portal-btn-primary"
              disabled={resolveSaving}
              onClick={() => {
                if (!resolveModal) return;
                void resolveAccessRequest(
                  resolveModal.reqId,
                  "approve",
                  resolveLevel,
                );
              }}
            >
              {resolveSaving
                ? t("recordDetail.saving")
                : t("recordDetail.approve")}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Ticket alerts modal ──────────────────────────────── */}
      <Dialog
        open={alertsModalOpen}
        onOpenChange={(next) => setAlertsModalOpen(next)}
      >
        <DialogContent
          showCloseButton={false}
          className="modal"
          style={DIALOG_CONTENT_RESET}
        >
          <div className="modal-header">
            <DialogTitle asChild>
              <h3 className="modal-title">{t("recordDetail.alerts")}</h3>
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                className="modal-close"
                aria-label={t("recordDetail.close")}
              >
                ✕
              </button>
            </DialogClose>
          </div>
          <div className="modal-body">
            {alertsError && (
              <p
                style={{
                  color: "var(--danger, #e5484d)",
                  fontSize: "13px",
                  marginBottom: "10px",
                }}
              >
                {alertsError}
              </p>
            )}

            {alertsLoading ? (
              <p style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                {t("recordDetail.loading")}
              </p>
            ) : alerts.length === 0 ? (
              <p style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                {t("recordDetail.noAlerts")}
              </p>
            ) : (
              <div className="alerts-list">
                {alerts.map((alert) => {
                  const isOwn = alert.createdBy === currentUserId;
                  return (
                    <div key={alert.id} className="alert-row">
                      <div className="alert-row-main">
                        <span className="alert-row-note">{alert.note}</span>
                        <span className="alert-row-meta">
                          {new Date(alert.fireAt).toLocaleString()} ·{" "}
                          {alert.scope === "all"
                            ? t("recordDetail.alertEveryone")
                            : t("recordDetail.alertJustMe")}
                          {!isOwn && ` ${t("recordDetail.alertShared")}`}
                        </span>
                      </div>
                      <div className="alert-row-status">
                        {alert.status === "pending" && (
                          <span className="alert-badge alert-badge-pending">
                            {t("recordDetail.alertPending")}
                          </span>
                        )}
                        {alert.status === "fired" && (
                          <span className="alert-badge alert-badge-fired">
                            {t("recordDetail.alertFired")}
                            {alert.firedAt
                              ? ` · ${new Date(alert.firedAt).toLocaleString()}`
                              : ""}
                          </span>
                        )}
                        {alert.status === "cancelled" && (
                          <span className="alert-badge alert-badge-cancelled">
                            {t("recordDetail.alertCancelled")}
                          </span>
                        )}
                      </div>
                      {isOwn && alert.status === "pending" && (
                        <div className="alert-row-actions">
                          <button
                            type="button"
                            className="alert-row-action-btn"
                            aria-label={t("recordDetail.editAlert")}
                            onClick={() => startEditAlert(alert)}
                          >
                            ✎
                          </button>
                          <button
                            type="button"
                            className="alert-row-action-btn"
                            aria-label={t("recordDetail.cancelAlert")}
                            onClick={() => void cancelAlert(alert.id)}
                          >
                            ✕
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="alert-form">
              <div className="alert-form-title">
                {editingAlertId
                  ? t("recordDetail.editAlertTitle")
                  : t("recordDetail.addAlertTitle")}
              </div>
              <input
                className="portal-input"
                type="text"
                placeholder={t("recordDetail.notePlaceholder")}
                value={alertFormNote}
                onChange={(e) => setAlertFormNote(e.target.value)}
                maxLength={2000}
              />
              <input
                className="portal-input"
                type="datetime-local"
                value={alertFormFireAt}
                onChange={(e) => setAlertFormFireAt(e.target.value)}
              />
              <div className="modal-access-opts">
                <label>
                  <input
                    type="radio"
                    name="alert-scope"
                    checked={alertFormScope === "me"}
                    onChange={() => setAlertFormScope("me")}
                  />{" "}
                  {t("recordDetail.alertJustMe")}
                </label>
                <label>
                  <input
                    type="radio"
                    name="alert-scope"
                    checked={alertFormScope === "all"}
                    onChange={() => setAlertFormScope("all")}
                  />{" "}
                  {t("recordDetail.alertEveryone")}
                </label>
              </div>
              <div className="alert-form-actions">
                {editingAlertId && (
                  <button
                    type="button"
                    className="portal-btn-secondary"
                    disabled={alertSaving}
                    onClick={resetAlertForm}
                  >
                    {t("recordDetail.cancelEdit")}
                  </button>
                )}
                <button
                  type="button"
                  className="portal-btn-primary"
                  disabled={
                    alertSaving || !alertFormNote.trim() || !alertFormFireAt
                  }
                  onClick={() => void saveAlert()}
                >
                  {alertSaving
                    ? t("recordDetail.saving")
                    : editingAlertId
                      ? t("recordDetail.updateAlert")
                      : t("recordDetail.saveAlert")}
                </button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── File preview modal ───────────────────────────────── */}
      {previewFile && (
        <FilePreviewModal
          file={previewFile}
          onClose={() => setPreviewFile(null)}
        />
      )}
    </div>
  );
}

/**
 * Format a `workflow_events` timeline comment for display. For `source_update`
 * events (integration contract R12), performer attribution lives in `metadata`
 * (`performedByName` / `performedByEmail`) so `workflow_events.comment` stays
 * free of personal data and append-only.
 */
export function formatSourceUpdateComment(
  event: {
    comment: string | null;
    metadata?: Record<string, unknown>;
  },
  options?: { showUnmatchedEmail?: boolean },
): string | null {
  const base = event.comment;
  const meta = event.metadata;
  if (meta?.type !== "source_update") return base;

  const performedByName =
    typeof meta.performedByName === "string" ? meta.performedByName : null;
  const performedByEmail =
    typeof meta.performedByEmail === "string" ? meta.performedByEmail : null;
  const performedByUserId =
    typeof meta.performedByUserId === "string" ? meta.performedByUserId : null;

  let suffix: string | null = null;
  if (performedByName === "[REDACTED]" || performedByEmail === "[REDACTED]") {
    suffix = "performed by [REDACTED]";
  } else if (performedByName) {
    suffix = `performed by ${performedByName}`;
  } else if (performedByEmail) {
    if (meta.performedByMatched === true) {
      suffix = `performed by ${performedByEmail}`;
    } else if (options?.showUnmatchedEmail !== false) {
      suffix = `performed by ${performedByEmail} (unmatched)`;
    }
  } else if (performedByUserId === "[REDACTED]") {
    suffix = "performed by [REDACTED]";
  }

  if (!suffix) return base;
  return base ? `${base}, ${suffix}` : suffix;
}
