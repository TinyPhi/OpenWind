/**
 * outcome.test.ts — AuditAction -> allowed/denied classification.
 */

import { describe, it, expect } from "vitest";
import {
  classifyOutcome,
  actionsForOutcome,
  ALL_AUDIT_ACTIONS,
} from "./outcome.js";
import type { AuditAction } from "./index.js";
import { classifyRequestKind } from "./request-kind.js";

const ALL_ACTIONS: readonly AuditAction[] = ALL_AUDIT_ACTIONS;

const DENIED: AuditAction[] = [
  "tag.misuse_rate_capped",
  "transition.access_denied",
  "comment.access_denied",
  "child.access_denied",
  "attachment.reference_denied",
  "ticket.view_denied",
  "attachment.download_denied",
  "reporting.guest_token_denied",
  "export.download_denied",
];

describe("classifyOutcome", () => {
  it.each(DENIED)("classifies %s as denied", (action) => {
    expect(classifyOutcome(action)).toBe("denied");
  });

  it.each(ALL_ACTIONS.filter((a) => !DENIED.includes(a)))(
    "classifies %s as allowed",
    (action) => {
      expect(classifyOutcome(action)).toBe("allowed");
    },
  );

  it("covers every AuditAction value with no unmapped fallthrough", () => {
    for (const action of ALL_ACTIONS) {
      expect(["allowed", "denied"]).toContain(classifyOutcome(action));
    }
  });
});

describe("role/permission-change actions (#640)", () => {
  const NEW: AuditAction[] = [
    "access.granted",
    "access.updated",
    "access.revoked",
    "workflow.admins_updated",
    "workflow.transition_roles_updated",
    "workflow.transition_conditions_updated",
    "workflow.state_overridden",
    "workflow.override_policy_updated",
  ];

  it.each(NEW)("classifies %s as allowed", (action) => {
    expect(ALL_ACTIONS).toContain(action);
    expect(classifyOutcome(action)).toBe("allowed");
  });

  it.each(NEW)("classifies %s as a write request kind", (action) => {
    expect(classifyRequestKind(action)).toBe("write");
  });
});

describe("definition-edit actions (#1248)", () => {
  const DEFINITION_EDITS: AuditAction[] = [
    "workflow.state_added",
    "workflow.state_updated",
    "workflow.state_removed",
    "workflow.sla_hours_updated",
    "workflow.transition_added",
    "workflow.transition_removed",
    "entity_field.added",
    "entity_field.updated",
    "entity_field.removed",
  ];

  it.each(DEFINITION_EDITS)("classifies %s as allowed", (action) => {
    expect(ALL_ACTIONS).toContain(action);
    expect(classifyOutcome(action)).toBe("allowed");
  });

  it.each(DEFINITION_EDITS)(
    "classifies %s as a write request kind",
    (action) => {
      expect(classifyRequestKind(action)).toBe("write");
    },
  );
});

describe("actionsForOutcome", () => {
  it("returns exactly the denied actions for 'denied'", () => {
    expect(new Set(actionsForOutcome("denied"))).toEqual(new Set(DENIED));
  });

  it("returns exactly the non-denied actions for 'allowed'", () => {
    const expected = ALL_ACTIONS.filter((a) => !DENIED.includes(a));
    expect(new Set(actionsForOutcome("allowed"))).toEqual(new Set(expected));
  });
});
