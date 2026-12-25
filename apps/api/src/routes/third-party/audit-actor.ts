import type { ActingPersonContext } from "@platform/auth";

export type ThirdPartyAuditActorFields = {
  actorId: string;
  actorType: "api_key" | "service";
  actingPersonId: string | undefined;
  metadata: Record<string, unknown> | undefined;
};

/**
 * The actor columns of an admin_audit_log row written by a third-party route
 * (#1473, ADR-012 Amendment 1). A person-backed key keeps its attribution:
 * the key is the actor and the person is acting_person_id. A service key has
 * no person behind it, so the registered service is the actor
 * (`service:<id>`, as requireActingPerson sets it) and the key that made the
 * call is kept in metadata.apiKeyId, which the Access Log reads back.
 */
export function thirdPartyAuditActor(
  applicationActorId: string,
  actingPerson: {
    userId: ActingPersonContext["userId"];
    isService?: boolean | undefined;
  },
  metadata?: Record<string, unknown>,
): ThirdPartyAuditActorFields {
  if (actingPerson.isService === true) {
    return {
      actorId: actingPerson.userId,
      actorType: "service",
      actingPersonId: undefined,
      metadata: { ...metadata, apiKeyId: applicationActorId },
    };
  }
  return {
    actorId: applicationActorId,
    actorType: "api_key",
    actingPersonId: actingPerson.userId,
    metadata,
  };
}
