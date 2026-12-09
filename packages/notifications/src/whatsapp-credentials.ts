import { and, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import { env } from "@platform/config";
import {
  tenantMessagingCredentials,
  withMessagingCredentialReadContext,
  type DbOrTx,
} from "@platform/db";
import { logger } from "@platform/logger";
import { decryptCredential, encryptCredential } from "@platform/secrets";
import {
  createNmsWhatsAppClient,
  type NmsWhatsAppClient,
} from "./whatsapp-nms.js";
import { E164_PHONE } from "./whatsapp-tenant.js";

/**
 * Each organisation's WhatsApp provider settings (ADR-025 Decisions 6, 7, 9):
 * its NMS project key, the sender number it chose, and its template mapping,
 * in tenant_messaging_credentials (migration 0174).
 *
 * - The key is encrypted with OpenBao Transit (tenant id as derived context)
 *   before it is written: encryptWhatsAppApiKey is the only way to make the
 *   value saveWhatsAppCredentials accepts.
 * - The key is decrypted in one place only, loadWhatsAppSender, which reads
 *   the ciphertext as messaging_credential_reader (app_user cannot read it)
 *   and keeps the plaintext in memory inside the returned client.
 * - Nothing here returns, logs or audits the key or its ciphertext.
 * - No row means WhatsApp is unavailable for that organisation.
 */

/** The only provider for v1 (ADR-025 OQ-3); the table's CHECK allows only this. */
export const WHATSAPP_PROVIDER = "nms";

const TICKET_ALERT_VARIABLES = [
  "ticket.name",
  "ticket.short_id",
  "ticket.severity",
  "ticket.link",
  "sla.status",
] as const;

/**
 * The alerts an organisation can map to a template, and the values each one
 * can fill a template with (the names the senders in apps/worker put in
 * `values`). A mapping naming anything else is refused on save.
 */
export const WHATSAPP_TEMPLATE_VARIABLES = {
  "ticket.assigned": TICKET_ALERT_VARIABLES,
  "ticket.reopened": TICKET_ALERT_VARIABLES,
  "ticket.sla": TICKET_ALERT_VARIABLES,
  "ticket.mentioned": TICKET_ALERT_VARIABLES,
  "ticket.bundle": [
    "bundle.total",
    "bundle.ticket_count",
    "bundle.ticket_ids",
    "bundle.assigned",
    "bundle.reopened",
    "bundle.due",
    "bundle.mentioned",
  ],
  "ticket.summary": [
    "summary.date",
    "summary.open",
    "summary.high",
    "summary.overdue",
    "summary.due_period",
    "summary.due_upcoming",
    "summary.due_count",
    "summary.period",
    "summary.new_assigned",
    "summary.severity_up",
  ],
} as const satisfies Record<string, readonly string[]>;

export type WhatsAppAlertKey = keyof typeof WHATSAPP_TEMPLATE_VARIABLES;

export const WHATSAPP_ALERT_KEYS = Object.keys(
  WHATSAPP_TEMPLATE_VARIABLES,
) as WhatsAppAlertKey[];

/** Meta allows more, but no OpenWind alert needs more than this (ADR-025 Decision 7). */
export const WHATSAPP_MAX_TEMPLATE_VARIABLES = 10;

function isAlertKey(key: string): key is WhatsAppAlertKey {
  return Object.hasOwn(WHATSAPP_TEMPLATE_VARIABLES, key);
}

// templateId is the approved template's name in the WABA, as NMS expects it;
// variables lists, in {{1}}, {{2}}… order, which value fills each placeholder;
// button (optional) names the value for the {{1}} at the end of the template's
// URL button (leave it out for a button with a fixed URL).
const WhatsAppTemplateSchema = z
  .object({
    templateId: z
      .string()
      .regex(/^[a-z0-9_]{1,512}$/, "must be a WhatsApp template name"),
    language: z
      .string()
      .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "must be a language code"),
    variables: z
      .array(z.string())
      .max(WHATSAPP_MAX_TEMPLATE_VARIABLES)
      .default([]),
    button: z.string().optional(),
  })
  .strict();

export type WhatsAppTemplate = z.output<typeof WhatsAppTemplateSchema>;

/** Alert key → template. Known alert keys only; values from that key's allowed list. */
export const WhatsAppTemplatesSchema = z
  .record(z.string(), WhatsAppTemplateSchema)
  .superRefine((templates, ctx) => {
    for (const [alertKey, template] of Object.entries(templates)) {
      if (!isAlertKey(alertKey)) {
        ctx.addIssue({
          code: "custom",
          path: [alertKey],
          message: `unknown alert "${alertKey}"; known: ${WHATSAPP_ALERT_KEYS.join(", ")}`,
        });
        continue;
      }
      const allowed: readonly string[] = WHATSAPP_TEMPLATE_VARIABLES[alertKey];
      const names = [
        ...template.variables.map((name, i) => ({
          name,
          path: [alertKey, "variables", i],
        })),
        ...(template.button === undefined
          ? []
          : [{ name: template.button, path: [alertKey, "button"] }]),
      ];
      for (const { name, path } of names) {
        if (!allowed.includes(name)) {
          ctx.addIssue({
            code: "custom",
            path,
            message: `"${name}" is not a value of ${alertKey}; allowed: ${allowed.join(", ")}`,
          });
        }
      }
    }
  });

export type WhatsAppTemplates = z.output<typeof WhatsAppTemplatesSchema>;

/**
 * What an admin sends to save or replace the organisation's settings. The key
 * is required the first time and optional afterwards (left out = keep it).
 */
export const WhatsAppCredentialsInputSchema = z
  .object({
    apiKey: z.string().trim().min(1).max(1024).optional(),
    senderNumber: z
      .string()
      .trim()
      .regex(E164_PHONE, "must be an international number like +91…"),
    templates: WhatsAppTemplatesSchema,
  })
  .strict();

export type WhatsAppCredentialsInput = z.output<
  typeof WhatsAppCredentialsInputSchema
>;

/** What the admin UI may see: never the key, not even masked. */
export interface WhatsAppCredentialsMetadata {
  provider: string;
  /** Always true when a row exists: the key column is NOT NULL. */
  keySet: true;
  senderNumber: string;
  templates: WhatsAppTemplates;
  createdAt: string;
  /** When the key, sender or templates were last saved. */
  updatedAt: string;
}

export class WhatsAppCredentialsError extends Error {
  readonly code: "API_KEY_REQUIRED";
  constructor(code: "API_KEY_REQUIRED", message: string) {
    super(message);
    this.name = "WhatsAppCredentialsError";
    this.code = code;
  }
}

declare const encryptedApiKey: unique symbol;
/** A provider key already encrypted for one tenant; see encryptWhatsAppApiKey. */
export type EncryptedWhatsAppApiKey = string & {
  readonly [encryptedApiKey]: true;
};

/**
 * Encrypts a provider key for one tenant (Transit derived context = tenant
 * id), so the ciphertext only decrypts for that tenant. Call it before the
 * database transaction: it is a network call to OpenBao.
 */
export async function encryptWhatsAppApiKey(
  tenantId: string,
  apiKey: string,
): Promise<EncryptedWhatsAppApiKey> {
  // Cast: brands the value this function alone produces (see the type).
  return (await encryptCredential(tenantId, apiKey)) as EncryptedWhatsAppApiKey;
}

// tenantMessagingCredentials is read inside each function, never at import:
// many tests import this package with a partial @platform/db mock.
function rowFilter(tenantId: string): SQL | undefined {
  return and(
    eq(tenantMessagingCredentials.tenantId, tenantId),
    eq(tenantMessagingCredentials.provider, WHATSAPP_PROVIDER),
  );
}

/**
 * Templates as stored. They were validated on save, so a failure here means
 * the row was changed outside this module; the alerts are then skipped (as
 * for an unmapped alert) rather than sent with an unchecked mapping.
 */
function parseStoredTemplates(
  raw: unknown,
  tenantId: string,
): WhatsAppTemplates {
  const parsed = WhatsAppTemplatesSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  logger.warn(
    { tenantId },
    "whatsapp-credentials: stored template mapping is invalid — ignored",
  );
  return {};
}

export interface SaveWhatsAppCredentials {
  /** Left out: keep the key already saved (required when there is none). */
  apiKey?: EncryptedWhatsAppApiKey;
  senderNumber: string;
  templates: WhatsAppTemplates;
  /** The admin saving it (Zitadel user id). */
  updatedBy: string;
}

/**
 * Saves or replaces the organisation's row. Run inside withTenantContext.
 * Returns whether the row was created or an existing one updated.
 */
export async function saveWhatsAppCredentials(
  tx: DbOrTx,
  tenantId: string,
  input: SaveWhatsAppCredentials,
): Promise<"created" | "updated"> {
  // Validated again here, so no caller can store an unchecked mapping.
  const templates = WhatsAppTemplatesSchema.parse(input.templates);
  if (!E164_PHONE.test(input.senderNumber)) {
    throw new Error("whatsapp-credentials: sender number is not E.164");
  }
  const now = new Date();
  const changes = {
    senderNumber: input.senderNumber,
    templates,
    updatedAt: now,
    updatedBy: input.updatedBy,
    ...(input.apiKey !== undefined ? { apiKeyCiphertext: input.apiKey } : {}),
  };

  const update = (): Promise<{ provider: string }[]> =>
    tx
      .update(tenantMessagingCredentials)
      .set(changes)
      .where(rowFilter(tenantId))
      .returning({ provider: tenantMessagingCredentials.provider });

  if ((await update()).length > 0) return "updated";

  if (input.apiKey === undefined) {
    throw new WhatsAppCredentialsError(
      "API_KEY_REQUIRED",
      "An API key is required the first time WhatsApp is set up",
    );
  }
  // ON CONFLICT DO NOTHING + update: a parallel first save cannot fail on the
  // primary key, and needs no SELECT on the ciphertext (app_user has none).
  const inserted = await tx
    .insert(tenantMessagingCredentials)
    .values({
      tenantId,
      provider: WHATSAPP_PROVIDER,
      apiKeyCiphertext: input.apiKey,
      senderNumber: input.senderNumber,
      templates,
      createdAt: now,
      updatedAt: now,
      updatedBy: input.updatedBy,
    })
    .onConflictDoNothing()
    .returning({ provider: tenantMessagingCredentials.provider });
  if (inserted.length > 0) return "created";
  await update();
  return "updated";
}

/** Removes the organisation's row; true when there was one. Run inside withTenantContext. */
export async function removeWhatsAppCredentials(
  tx: DbOrTx,
  tenantId: string,
): Promise<boolean> {
  const removed = await tx
    .delete(tenantMessagingCredentials)
    .where(rowFilter(tenantId))
    .returning({ provider: tenantMessagingCredentials.provider });
  return removed.length > 0;
}

/** The organisation's settings without the key, or null when none are saved. */
export async function getWhatsAppCredentialsMetadata(
  tx: DbOrTx,
  tenantId: string,
): Promise<WhatsAppCredentialsMetadata | null> {
  const [row] = await tx
    .select({
      provider: tenantMessagingCredentials.provider,
      senderNumber: tenantMessagingCredentials.senderNumber,
      templates: tenantMessagingCredentials.templates,
      createdAt: tenantMessagingCredentials.createdAt,
      updatedAt: tenantMessagingCredentials.updatedAt,
    })
    .from(tenantMessagingCredentials)
    .where(rowFilter(tenantId))
    .limit(1);
  if (row === undefined) return null;
  return {
    provider: row.provider,
    keySet: true,
    senderNumber: row.senderNumber,
    templates: parseStoredTemplates(row.templates, tenantId),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Whether the organisation has saved its settings (WhatsApp can be available). */
export async function hasWhatsAppCredentials(
  tx: DbOrTx,
  tenantId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ provider: tenantMessagingCredentials.provider })
    .from(tenantMessagingCredentials)
    .where(rowFilter(tenantId))
    .limit(1);
  return row !== undefined;
}

/** Whether WhatsApp alerts are switched on for this server (NOTIFY_WHATSAPP_ENABLED). */
export function isWhatsAppServerEnabled(): boolean {
  return env.NOTIFY_WHATSAPP_ENABLED && env.NOTIFY_BASE_URL !== undefined;
}

export interface WhatsAppSender {
  /** Holds the decrypted key in memory; never log or serialise it. */
  client: NmsWhatsAppClient;
  templates: WhatsAppTemplates;
}

export interface LoadWhatsAppSenderDeps {
  decrypt?: (tenantId: string, ciphertext: string) => Promise<string>;
  fetch?: typeof fetch;
}

/**
 * The NMS client for one organisation, built from its own key (decrypted
 * here and nowhere else) and the server's NOTIFY_BASE_URL, with its template
 * mapping. Null when WhatsApp is off on this server or the organisation has
 * no settings saved. A decrypt failure is thrown, so a job retries it.
 */
export async function loadWhatsAppSender(
  tenantId: string,
  deps: LoadWhatsAppSenderDeps = {},
): Promise<WhatsAppSender | null> {
  const baseUrl = env.NOTIFY_BASE_URL;
  if (!env.NOTIFY_WHATSAPP_ENABLED || baseUrl === undefined) return null;

  const [row] = await withMessagingCredentialReadContext(tenantId, (tx) =>
    tx
      .select({
        ciphertext: tenantMessagingCredentials.apiKeyCiphertext,
        templates: tenantMessagingCredentials.templates,
      })
      .from(tenantMessagingCredentials)
      .where(rowFilter(tenantId))
      .limit(1),
  );
  if (row === undefined) return null;

  const decrypt = deps.decrypt ?? decryptCredential;
  const apiKey = await decrypt(tenantId, row.ciphertext);
  return {
    client: createNmsWhatsAppClient({
      baseUrl,
      apiKey,
      ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
    }),
    templates: parseStoredTemplates(row.templates, tenantId),
  };
}
