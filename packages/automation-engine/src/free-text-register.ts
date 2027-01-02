import { and, eq } from "drizzle-orm";
import {
  type DbOrTx,
  entityFields,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  dataSubjectsForCategories,
  purposeForCategories,
  extractHostOnly,
} from "@platform/db";
import { writeAuditEntry } from "@platform/audit";
import type { FieldType } from "@platform/entity-engine";
import type { TriggerEvent } from "./event-schemas.js";
import type { ActionConfig, WebhookActionConfig } from "./types.js";

/**
 * Outbound personal-data register R10 (#1805, Refs #1652, Q-11 to Q-14):
 *
 * Q-11: A "free-text field" is a field of type `text` or `longtext`, a comment
 * or transition note, and any template that interpolates one of them. Choice,
 * number, date, and boolean fields are not free text. Detection ignores tags
 * (`pii`/`financial` remain redacted per ADR-009 Decision 10).
 */
export const FREE_TEXT_FIELD_TYPES: ReadonlySet<string> = new Set<FieldType>([
  "text",
  "longtext",
]);

export const BUILTIN_FREE_TEXT_FIELDS: ReadonlySet<string> = new Set([
  "comment",
  "note",
  "remark",
  "transitionNote",
]);

const TEMPLATE_PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export function isFreeTextField(
  fieldName: string,
  fieldTypesByName: ReadonlyMap<string, string>,
): boolean {
  if (BUILTIN_FREE_TEXT_FIELDS.has(fieldName)) return true;
  const fieldType = fieldTypesByName.get(fieldName);
  return fieldType !== undefined && FREE_TEXT_FIELD_TYPES.has(fieldType);
}

export function extractTemplateVariables(template: string): string[] {
  const vars: string[] = [];
  for (const match of template.matchAll(TEMPLATE_PLACEHOLDER_RE)) {
    const name = match[1];
    if (name) vars.push(name);
  }
  return vars;
}

/**
 * Returns the mapped free-text field names carried by a webhook action config
 * (Q-11). Empty array means no register entry is required.
 */
export function detectWebhookFreeTextFields(
  config: WebhookActionConfig,
  fieldTypesByName: ReadonlyMap<string, string> = new Map(),
): string[] {
  if (!config.includePayload) return [];

  if (config.sendFields && config.sendFields.length > 0) {
    return config.sendFields.filter((f) =>
      isFreeTextField(f, fieldTypesByName),
    );
  }

  // includePayload without sendFields: non-entity.created events (such as
  // workflow.transitioned) carry transition comment/note when present.
  return ["comment"];
}

/**
 * Returns mapped free-text field names for a non-write-back connector outbound
 * action (Q-11, R10). Write-back actions are handled separately by T19.
 */
export function detectConnectorActionFreeTextFields(
  config: Record<string, unknown>,
  fieldTypesByName: ReadonlyMap<string, string> = new Map(),
): string[] {
  if (config.deliveryKind === "write_back") return [];

  const found = new Set<string>();
  const mappedFields = config.sendFields ?? config.fields;
  if (Array.isArray(mappedFields)) {
    for (const item of mappedFields) {
      if (typeof item === "string" && isFreeTextField(item, fieldTypesByName)) {
        found.add(item);
      }
    }
  } else if (mappedFields && typeof mappedFields === "object") {
    for (const [key, val] of Object.entries(
      mappedFields as Record<string, unknown>,
    )) {
      if (isFreeTextField(key, fieldTypesByName)) {
        found.add(key);
      }
      if (typeof val === "string") {
        for (const v of extractTemplateVariables(val)) {
          if (isFreeTextField(v, fieldTypesByName)) found.add(v);
        }
      }
    }
  }

  if (typeof config.template === "string") {
    for (const v of extractTemplateVariables(config.template)) {
      if (isFreeTextField(v, fieldTypesByName)) found.add(v);
    }
  }
  if (typeof config.body === "string") {
    for (const v of extractTemplateVariables(config.body)) {
      if (isFreeTextField(v, fieldTypesByName)) found.add(v);
    }
  }

  return [...found];
}

export async function loadTenantFieldTypes(
  tx: DbOrTx,
  tenantId: string,
  entityTypeId?: string,
): Promise<Map<string, string>> {
  const whereClause = entityTypeId
    ? and(
        eq(entityFields.tenantId, tenantId),
        eq(entityFields.entityTypeId, entityTypeId),
      )
    : eq(entityFields.tenantId, tenantId);
  const rows = await tx
    .select({
      name: entityFields.name,
      fieldType: entityFields.fieldType,
    })
    .from(entityFields)
    .where(whereClause);

  const map = new Map<string, string>();
  for (const r of rows) {
    const existing = map.get(r.name);
    // When scanning across all entity types, never let a non-free-text field
    // overwrite a free-text definition sharing the same name on another type.
    if (!existing || FREE_TEXT_FIELD_TYPES.has(r.fieldType)) {
      map.set(r.name, r.fieldType);
    }
  }
  return map;
}

export interface WebhookRegisterEnforcementResult {
  payload: Record<string, unknown>;
  withheldCount: number;
  notified: boolean;
}

/**
 * Send-time check for an automation webhook action (R1, R10, Q-13, V1).
 * When the payload carries a free-text field and the rule has no active
 * register entry covering `free_text_note`, the free-text value is withheld
 * (set to null) and an R3 notice is recorded once per `(tenant, automation_rule, ruleId)`.
 */
export async function enforceWebhookFreeTextRegister(
  tx: DbOrTx,
  tenantId: string,
  ruleId: string,
  event: TriggerEvent,
  config: WebhookActionConfig,
  payload: Record<string, unknown>,
): Promise<WebhookRegisterEnforcementResult> {
  if (!config.includePayload) {
    return { payload, withheldCount: 0, notified: false };
  }

  const eventEntityTypeId =
    "entityTypeId" in event && typeof event.entityTypeId === "string"
      ? event.entityTypeId
      : undefined;
  const fieldTypesByName = await loadTenantFieldTypes(
    tx,
    tenantId,
    eventEntityTypeId,
  );
  const freeTextKeys = new Set<string>();
  const changedFreeTextKeys = new Set<string>();

  if (event.eventType === "entity.created") {
    const fieldsObj = payload.fields as Record<string, unknown> | undefined;
    if (fieldsObj) {
      for (const key of Object.keys(fieldsObj)) {
        if (
          fieldsObj[key] !== null &&
          fieldsObj[key] !== undefined &&
          isFreeTextField(key, fieldTypesByName)
        ) {
          freeTextKeys.add(key);
        }
      }
    }
  } else {
    if (event.eventType === "entity.updated") {
      const changedObj = payload.changed as
        | Record<string, { old?: unknown; new?: unknown } | undefined>
        | undefined;
      if (changedObj && typeof changedObj === "object") {
        for (const [key, diff] of Object.entries(changedObj)) {
          if (!diff) continue;
          const hasValue =
            (diff.old !== null && diff.old !== undefined) ||
            (diff.new !== null && diff.new !== undefined);
          if (hasValue && isFreeTextField(key, fieldTypesByName)) {
            changedFreeTextKeys.add(key);
          }
        }
      }
    }
    for (const key of BUILTIN_FREE_TEXT_FIELDS) {
      if (
        key in payload &&
        payload[key] !== null &&
        payload[key] !== undefined
      ) {
        freeTextKeys.add(key);
      }
    }
  }

  if (freeTextKeys.size === 0 && changedFreeTextKeys.size === 0) {
    return { payload, withheldCount: 0, notified: false };
  }

  let targetHost: string | null = null;
  try {
    targetHost = extractHostOnly(config.url);
  } catch {
    targetHost = null;
  }

  const [activeEntry] = await tx
    .select({
      categories: outboundDataRegisterEntries.categories,
      recipientHosts: outboundDataRegisterEntries.recipientHosts,
    })
    .from(outboundDataRegisterEntries)
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, tenantId),
        eq(outboundDataRegisterEntries.flowKind, "automation_rule"),
        eq(outboundDataRegisterEntries.flowId, ruleId),
        eq(outboundDataRegisterEntries.status, "active"),
      ),
    )
    .limit(1);

  if (
    targetHost !== null &&
    activeEntry?.categories.includes("free_text_note") &&
    activeEntry.recipientHosts.includes(targetHost)
  ) {
    return { payload, withheldCount: 0, notified: false };
  }

  const sanitized: Record<string, unknown> = { ...payload };
  let withheldCount = 0;

  if (event.eventType === "entity.created") {
    const fieldsObj = {
      ...((sanitized.fields as Record<string, unknown> | undefined) ?? {}),
    };
    for (const key of freeTextKeys) {
      if (key in fieldsObj && fieldsObj[key] !== null) {
        fieldsObj[key] = null;
        withheldCount++;
      }
    }
    sanitized.fields = fieldsObj;
  } else {
    if (event.eventType === "entity.updated" && changedFreeTextKeys.size > 0) {
      const changedObj = {
        ...((sanitized.changed as
          | Record<string, { old?: unknown; new?: unknown }>
          | undefined) ?? {}),
      };
      for (const key of changedFreeTextKeys) {
        const diff = changedObj[key];
        if (!diff) continue;
        changedObj[key] = {
          ...diff,
          ...(diff.old !== undefined ? { old: null } : {}),
          ...(diff.new !== undefined ? { new: null } : {}),
        };
        withheldCount++;
      }
      sanitized.changed = changedObj;
    }
    for (const key of freeTextKeys) {
      if (key in sanitized && sanitized[key] !== null) {
        sanitized[key] = null;
        withheldCount++;
      }
    }
  }

  let notified = false;
  if (withheldCount > 0) {
    const inserted = await tx
      .insert(outboundDataRegisterNotices)
      .values({
        tenantId,
        flowKind: "automation_rule",
        flowId: ruleId,
        category: "free_text_note",
      })
      .onConflictDoNothing({
        target: [
          outboundDataRegisterNotices.tenantId,
          outboundDataRegisterNotices.flowKind,
          outboundDataRegisterNotices.flowId,
          outboundDataRegisterNotices.category,
        ],
      })
      .returning({ id: outboundDataRegisterNotices.id });
    notified = inserted.length > 0;
  }

  return { payload: sanitized, withheldCount, notified };
}

export interface AutomationRuleActor {
  actorId: string;
  isAdmin: boolean;
}

/**
 * Synchronizes the `outbound_data_register_entries` row for an automation rule
 * on create/update/delete (R10, Q-12, Q-13, V5).
 *
 * - Only a tenant admin write (`actor.isAdmin === true`) creates or widens an entry.
 * - Non-admin saves write no entry; send-time enforcement withholds free text
 *   and emits the R3 admin notice instead (Q-13).
 * - Removing all free-text actions or deleting the rule retires any active entry.
 */
export async function syncAutomationRuleRegisterEntry(
  tx: DbOrTx,
  params: {
    tenantId: string;
    ruleId: string;
    ruleName: string;
    actions: readonly ActionConfig[];
    actor: AutomationRuleActor;
    retireOnly?: boolean;
  },
): Promise<void> {
  const { tenantId, ruleId, ruleName, actions, actor, retireOnly } = params;
  const fieldTypesByName = retireOnly
    ? new Map<string, string>()
    : await loadTenantFieldTypes(tx, tenantId);

  const hosts: string[] = [];
  let carriesFreeText = false;

  if (!retireOnly) {
    for (const action of actions) {
      if (action.type === "webhook") {
        const freeText = detectWebhookFreeTextFields(
          action.config,
          fieldTypesByName,
        );
        if (freeText.length > 0) {
          carriesFreeText = true;
          try {
            hosts.push(extractHostOnly(action.config.url));
          } catch {
            // Invalid URL will be rejected by SSRF/validation; skip host extraction.
          }
        }
      } else if (action.type === "connector.action") {
        const freeText = detectConnectorActionFreeTextFields(
          action.config,
          fieldTypesByName,
        );
        if (freeText.length > 0) {
          carriesFreeText = true;
        }
      }
    }
  }

  const [activeEntry] = await tx
    .select()
    .from(outboundDataRegisterEntries)
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, tenantId),
        eq(outboundDataRegisterEntries.flowKind, "automation_rule"),
        eq(outboundDataRegisterEntries.flowId, ruleId),
        eq(outboundDataRegisterEntries.status, "active"),
      ),
    )
    .limit(1);

  if (!carriesFreeText || retireOnly) {
    if (activeEntry) {
      const reason = retireOnly ? "flow_deleted" : "no_personal_data";
      await tx
        .update(outboundDataRegisterEntries)
        .set({
          status: "retired",
          retiredBy: actor.actorId,
          retiredByKind: "user",
          retiredAt: new Date(),
          retireReason: reason,
        })
        .where(
          and(
            eq(outboundDataRegisterEntries.tenantId, tenantId),
            eq(outboundDataRegisterEntries.id, activeEntry.id),
            eq(outboundDataRegisterEntries.status, "active"),
          ),
        );
      await writeAuditEntry(tx, {
        tenantId,
        actorId: actor.actorId,
        actorType: "user",
        resourceType: "outbound_data_register",
        resourceId: activeEntry.id,
        action: "data_register.entry_retired",
        metadata: {
          actorKind: "user",
          flowKind: "automation_rule",
          flowId: ruleId,
          retireReason: reason,
        },
      });
    }
    await tx
      .delete(outboundDataRegisterNotices)
      .where(
        and(
          eq(outboundDataRegisterNotices.tenantId, tenantId),
          eq(outboundDataRegisterNotices.flowKind, "automation_rule"),
          eq(outboundDataRegisterNotices.flowId, ruleId),
        ),
      );
    return;
  }

  // Q-13 / V5: non-admin rule saves never create or widen a register entry.
  if (!actor.isAdmin || hosts.length === 0) {
    return;
  }

  const uniqueHosts = [...new Set(hosts)];
  const categories = ["free_text_note"] as const;
  const dataSubjects = dataSubjectsForCategories(categories);
  const purpose = purposeForCategories(categories);

  if (activeEntry) {
    const hostsUnchanged =
      activeEntry.recipientHosts.length === uniqueHosts.length &&
      uniqueHosts.every((h) => activeEntry.recipientHosts.includes(h));
    if (
      hostsUnchanged &&
      activeEntry.recipientName === ruleName.trim() &&
      activeEntry.categories.includes("free_text_note")
    ) {
      return;
    }

    await tx
      .update(outboundDataRegisterEntries)
      .set({
        status: "retired",
        retiredBy: actor.actorId,
        retiredByKind: "user",
        retiredAt: new Date(),
        retireReason: "superseded",
      })
      .where(
        and(
          eq(outboundDataRegisterEntries.tenantId, tenantId),
          eq(outboundDataRegisterEntries.id, activeEntry.id),
          eq(outboundDataRegisterEntries.status, "active"),
        ),
      );
    await writeAuditEntry(tx, {
      tenantId,
      actorId: actor.actorId,
      actorType: "user",
      resourceType: "outbound_data_register",
      resourceId: activeEntry.id,
      action: "data_register.entry_retired",
      metadata: {
        actorKind: "user",
        flowKind: "automation_rule",
        flowId: ruleId,
        retireReason: "superseded",
      },
    });
  }

  const [created] = await tx
    .insert(outboundDataRegisterEntries)
    .values({
      tenantId,
      flowKind: "automation_rule",
      flowId: ruleId,
      automationRuleId: ruleId,
      recipientName: ruleName.trim().slice(0, 200),
      recipientHosts: uniqueHosts,
      categories: [...categories],
      dataSubjects,
      purpose,
      receiverKeepsCopy: true,
      legalBasis: activeEntry?.legalBasis ?? null,
      legalBasisNote: activeEntry?.legalBasisNote ?? null,
      transferCountry: activeEntry?.transferCountry ?? null,
      transferSafeguard: activeEntry?.transferSafeguard ?? null,
      adminNote: activeEntry?.adminNote ?? null,
      status: "active",
      supersedesId: activeEntry?.id ?? null,
      createdBy: actor.actorId,
      createdByKind: "user",
    })
    .returning();

  if (created) {
    await writeAuditEntry(tx, {
      tenantId,
      actorId: actor.actorId,
      actorType: "user",
      resourceType: "outbound_data_register",
      resourceId: created.id,
      action: "data_register.entry_written",
      metadata: {
        actorKind: "user",
        flowKind: "automation_rule",
        flowId: ruleId,
        categories: [...categories],
        supersedesId: activeEntry?.id ?? null,
      },
    });
  }

  await tx
    .delete(outboundDataRegisterNotices)
    .where(
      and(
        eq(outboundDataRegisterNotices.tenantId, tenantId),
        eq(outboundDataRegisterNotices.flowKind, "automation_rule"),
        eq(outboundDataRegisterNotices.flowId, ruleId),
        eq(outboundDataRegisterNotices.category, "free_text_note"),
      ),
    );
}
