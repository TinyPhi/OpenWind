export * from "./types.js";
export * from "./event-schemas.js";
export {
  createAutomationRule,
  getAutomationRule,
  listAutomationRules,
  updateAutomationRule,
  deleteAutomationRule,
} from "./automation-crud.js";
export { executeAutomationRules } from "./executor.js";
export { SCOPE_KEYS as TRIGGER_SCOPE_KEYS } from "./trigger-scope.js";
export { isOpen, recordFailure, reset } from "./circuit-breaker.js";
export {
  registerFallbackAssigneeResolver,
  type FallbackAssigneeResolver,
} from "./actions/ticket-template.js";
export {
  OUTBOUND_HANDOFF_EVENT,
  requestOutboundHandoff,
} from "./actions/outbound-handoff.js";
export {
  FREE_TEXT_FIELD_TYPES,
  BUILTIN_FREE_TEXT_FIELDS,
  isFreeTextField,
  extractTemplateVariables,
  detectWebhookFreeTextFields,
  detectConnectorActionFreeTextFields,
  enforceWebhookFreeTextRegister,
  syncAutomationRuleRegisterEntry,
  type AutomationRuleActor,
  type WebhookRegisterEnforcementResult,
} from "./free-text-register.js";
