import type { NmsTemplateComponent } from "./whatsapp-nms.js";
import type { WhatsAppTemplates } from "./whatsapp-credentials.js";

/**
 * Which approved template an OpenWind alert maps to, and its filled-in
 * placeholders. The mapping is the organisation's own
 * (tenant_messaging_credentials.templates, ADR-025 Decision 7); the client
 * comes from loadWhatsAppSender in whatsapp-credentials.ts.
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

function cleanVariable(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_VARIABLE_LENGTH);
}

/**
 * Looks up the organisation's template for an alert and fills its {{1}},
 * {{2}}… placeholders, in the order the mapping lists them, from `values`.
 */
export function resolveWhatsAppTemplate(
  alertKey: string,
  values: Record<string, string>,
  templates: WhatsAppTemplates,
): ResolvedWhatsAppTemplate {
  const template = Object.hasOwn(templates, alertKey)
    ? templates[alertKey]
    : undefined;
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
