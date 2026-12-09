// Which in-app notification types also send a WhatsApp alert, and as which
// alert in the organisation's template mapping (whatsapp-alert-worker.ts decides the
// rest: severity, reopen, …). Kept in its own module so notification-worker.ts
// can read it without starting that worker.
export const WHATSAPP_ALERT_BY_EVENT_TYPE: ReadonlyMap<string, string> =
  new Map([
    ["entity.assigned", "ticket.assigned"],
    ["workflow.transitioned", "ticket.reopened"],
    ["entity.due_date_approaching", "ticket.sla"],
    ["comment.mentioned", "ticket.mentioned"],
  ]);

export const WHATSAPP_ALERT_EVENT_TYPES: ReadonlySet<string> = new Set(
  WHATSAPP_ALERT_BY_EVENT_TYPE.keys(),
);
