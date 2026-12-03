import { env, type WhatsAppTemplates } from "@platform/config";
import {
  createNmsWhatsAppClient,
  type NmsTemplateComponent,
  type NmsWhatsAppClient,
} from "./whatsapp-nms.js";

/**
 * Glue between config (NOTIFY_* settings) and the NMS client: which client to
 * use, and which approved template an OpenWind alert maps to. Kept apart from
 * whatsapp-nms.ts so that client stays free of env reads.
 */

// WhatsApp rejects template values with new lines, tabs or long runs of
// spaces, so values are collapsed to single spaces and capped.
const MAX_VARIABLE_LENGTH = 1024;

export interface ResolvedWhatsAppTemplate {
  templateId: string;
  language: string;
  components: NmsTemplateComponent[] | undefined;
}

export class WhatsAppTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WhatsAppTemplateError";
  }
}

/** The NMS client, or null when WhatsApp alerts are switched off. */
export function getNmsWhatsAppClient(): NmsWhatsAppClient | null {
  if (
    !env.NOTIFY_WHATSAPP_ENABLED ||
    env.NOTIFY_BASE_URL === undefined ||
    env.NOTIFY_WABA_ACCESS_TOKEN === undefined
  ) {
    return null;
  }
  return createNmsWhatsAppClient({
    baseUrl: env.NOTIFY_BASE_URL,
    apiKey: env.NOTIFY_WABA_ACCESS_TOKEN,
  });
}

function cleanVariable(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_VARIABLE_LENGTH);
}

/**
 * Looks up the template configured for an alert and fills its {{1}}, {{2}}…
 * placeholders, in the order the config lists them, from `values`.
 */
export function resolveWhatsAppTemplate(
  alertKey: string,
  values: Record<string, string>,
  templates: WhatsAppTemplates = env.NOTIFY_WHATSAPP_TEMPLATES,
): ResolvedWhatsAppTemplate {
  const template = templates[alertKey];
  if (template === undefined) {
    throw new WhatsAppTemplateError(
      `No WhatsApp template configured for alert "${alertKey}"`,
    );
  }

  const valueOf = (name: string): string => {
    const value = values[name];
    const text = value === undefined ? "" : cleanVariable(value);
    if (text === "") {
      throw new WhatsAppTemplateError(
        `WhatsApp template for "${alertKey}" needs a value for "${name}"`,
      );
    }
    return text;
  };

  const components: NmsTemplateComponent[] = [];
  const parameters = template.variables.map((name) => ({
    type: "text" as const,
    text: valueOf(name),
  }));
  if (parameters.length > 0) components.push({ type: "body", parameters });
  // The URL button's {{1}} — Meta appends it to the URL in the template.
  if (template.button !== undefined) {
    components.push({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: valueOf(template.button) }],
    });
  }

  return {
    templateId: template.templateId,
    language: template.language,
    components: components.length > 0 ? components : undefined,
  };
}
