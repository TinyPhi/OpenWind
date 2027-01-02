/**
 * Answers the admin UI's API calls with one small, fixed organisation, so the accessibility check needs no
 * API, database or Zitadel. Dates are relative to now, because the screens show "overdue" and "due soon".
 */
const DAY_MS = 86_400_000;
const at = (days: number): string =>
  new Date(Date.now() + days * DAY_MS).toISOString();

export const USER_ID = "user-asha";
export const ENTITY_TYPE_ID = "11111111-1111-4111-8111-111111111111";
export const WORKFLOW_ID = "22222222-2222-4222-8222-222222222222";
export const TICKET_ID = "33333333-3333-4333-8333-333333333333";
const SECOND_TICKET_ID = "44444444-4444-4444-8444-444444444444";

const states = [
  {
    id: "s1",
    name: "open",
    label: "Open",
    color: "#3b82f6",
    isTerminal: false,
  },
  {
    id: "s2",
    name: "in_progress",
    label: "In progress",
    color: "#f59e0b",
    isTerminal: false,
  },
  {
    id: "s3",
    name: "closed",
    label: "Closed",
    color: "#22c55e",
    isTerminal: true,
  },
];

const transitions = [
  {
    id: "t1",
    fromState: "open",
    toState: "in_progress",
    label: "Start work",
    requiresComment: false,
    requiresFields: [],
    allowedRoles: [],
  },
  {
    id: "t2",
    fromState: "in_progress",
    toState: "closed",
    label: "Close",
    requiresComment: true,
    requiresFields: [],
    allowedRoles: [],
  },
];

const workflow = {
  id: WORKFLOW_ID,
  name: "Helpdesk",
  entityTypeId: ENTITY_TYPE_ID,
  initialState: "open",
  isActive: true,
  recordCount: 2,
  createdBy: USER_ID,
  assignedTo: [USER_ID],
  createdAt: at(-30),
  states,
  transitions,
};

const field = (
  name: string,
  label: string,
  fieldType: string,
  isRequired = false,
  config: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: `f-${name}`,
  name,
  label,
  fieldType,
  isRequired,
  isSystem: false,
  config,
});

const fields = [
  field("title", "Title", "text", true),
  field("category", "Category", "enum", false, {
    options: ["Hardware", "Software"],
  }),
  field("quantity", "Quantity", "number"),
  field("notes", "Notes", "longtext"),
  field("cost", "Cost", "currency"),
  field("bought_on", "Bought on", "date"),
  field("under_warranty", "Under warranty", "boolean"),
];

const ticket = (
  id: string,
  title: string,
  currentState: string,
  dueInDays: number,
  severity: string,
): Record<string, unknown> => ({
  id,
  entityTypeId: ENTITY_TYPE_ID,
  workflowId: WORKFLOW_ID,
  currentState,
  fields: {
    title,
    category: "Hardware",
    quantity: 2,
    notes: "Second floor",
    remark: "Seen by two people",
  },
  createdAt: at(-3),
  updatedAt: at(-1),
  assignedTo: USER_ID,
  dueDate: at(dueInDays),
  createdBy: USER_ID,
  parentId: null,
  childCount: 0,
  canAddChildren: true,
  deletedAt: null,
  severity,
  tags: [],
});

const tickets = [
  ticket(TICKET_ID, "Printer does not start", "open", -1, "high"),
  ticket(
    SECOND_TICKET_ID,
    "Laptop battery drains fast",
    "in_progress",
    4,
    "medium",
  ),
];

const users = [
  {
    userId: USER_ID,
    email: "asha@example.com",
    displayName: "Asha Rao",
    loginName: "asha",
    roles: ["admin"],
    createdAt: at(-90),
  },
  {
    userId: "user-ben",
    email: "ben@example.com",
    displayName: "Ben Cole",
    loginName: "ben",
    roles: ["agent"],
    createdAt: at(-60),
  },
];

const listItem = (
  id: string,
  title: string,
  dueInDays: number,
): Record<string, unknown> => ({
  entityId: id,
  entityTypeId: ENTITY_TYPE_ID,
  entityTypeName: "Ticket",
  workflowId: WORKFLOW_ID,
  workflowName: "Helpdesk",
  stateName: "Open",
  title,
  dueDate: at(dueInDays),
  isOverdue: dueInDays < 0,
});

const dashboardItems = [
  listItem(TICKET_ID, "Printer does not start", -1),
  listItem(SECOND_TICKET_ID, "Laptop battery drains fast", 4),
];

const responses: Record<string, unknown> = {
  "/auth/access": { data: { allowed: true } },
  "/me/org": { data: null },
  "/entity-types": {
    data: [
      {
        id: ENTITY_TYPE_ID,
        name: "Ticket",
        plural: "Tickets",
        icon: null,
        moduleId: null,
      },
    ],
    nextCursor: null,
  },
  [`/entity-types/${ENTITY_TYPE_ID}/fields`]: { data: fields },
  "/workflows": { data: [workflow] },
  "/workflows/slugs": { data: [{ id: WORKFLOW_ID, name: "Helpdesk" }] },
  [`/workflows/${WORKFLOW_ID}`]: { data: workflow },
  "/entities": { data: tickets, nextCursor: null },
  [`/entities/${TICKET_ID}`]: { data: tickets[0] },
  [`/entities/${TICKET_ID}/transitions/history`]: {
    data: [
      {
        id: "c1",
        fromState: null,
        toState: "open",
        actorId: "user-ben",
        actorDisplayName: "Ben Cole",
        comment: "I will look at it today.",
        triggeredAt: at(-1),
        createdAt: at(-1),
        metadata: { type: "comment" },
      },
    ],
    nextCursor: null,
  },
  [`/entities/${TICKET_ID}/transitions`]: { data: [transitions[0]] },
  [`/entities/${TICKET_ID}/next-steps`]: {
    data: {
      state: { name: "open", label: "Open", isFinal: false },
      steps: [
        {
          transitionId: "t1",
          label: "Start work",
          toState: "in_progress",
          status: "ready",
          requirements: [],
          blockedBy: [],
        },
      ],
      waitingOn: null,
    },
  },
  [`/entities/${TICKET_ID}/access`]: {
    data: [{ userId: "user-ben", level: "read_write", tag: "manual" }],
  },
  [`/entities/${TICKET_ID}/tags`]: {
    data: [
      {
        id: "tag-1",
        tagText: "printer",
        createdBy: USER_ID,
        createdAt: at(-2),
      },
    ],
  },
  "/users": { data: users },
  "/admin/teams": {
    data: [{ id: "team-1", name: "Field support" }],
    nextCursor: null,
  },
  "/dashboard/my-view": {
    data: {
      workflows: [],
      tickets: { items: dashboardItems, totalQualifying: 2 },
      dueDates: { items: dashboardItems, totalQualifying: 2 },
      slaRisk: { items: [], totalQualifying: 0 },
      adminWorkflows: [],
      savedViews: [],
      pendingApprovals: { items: [], totalQualifying: 0 },
    },
  },
  "/dashboard/overview": {
    data: {
      days: 30,
      workflowId: null,
      workflows: [{ id: WORKFLOW_ID, name: "Helpdesk" }],
      kpis: {
        open: 2,
        overdue: 1,
        created: { current: 6, previous: 4 },
        resolved: { current: 4, previous: 5 },
        avgResolutionHours: 20,
      },
      series: [
        { day: at(-2).slice(0, 10), created: 3, resolved: 1 },
        { day: at(-1).slice(0, 10), created: 3, resolved: 3 },
      ],
      byState: states.map(({ label, color, isTerminal }) => ({
        label,
        color,
        isTerminal,
        count: 1,
      })),
      bySeverity: [
        { severity: "high", count: 1 },
        { severity: "medium", count: 1 },
      ],
      aging: [
        { bucket: "under_1d", count: 1 },
        { bucket: "3_to_7d", count: 1 },
      ],
      workload: [{ userId: USER_ID, name: "Asha Rao", count: 2 }],
    },
  },
  "/dashboard/org-view/has-reports": { data: { hasReports: false } },
  "/notifications/unread-count": { data: { count: 0 } },
  "/admin/tenant-settings": {
    data: { defaultTimezone: "Asia/Kolkata", memberDetailsVisible: true },
  },
  "/admin/platform-settings": { data: { outboundNotificationsEnabled: false } },
  // No WhatsApp on this server, so no consent dialog covers the screen being checked.
  "/preferences/whatsapp": { data: null },
  "/admin/whatsapp-settings": { data: null },
};

/** The JSON body for an API path (without `/api` and the query string). A path not listed answers an empty list. */
export function mockApiResponse(path: string): unknown {
  return responses[path] ?? { data: [], nextCursor: null };
}
