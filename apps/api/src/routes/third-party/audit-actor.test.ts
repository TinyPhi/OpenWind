import { describe, it, expect } from "vitest";
import { thirdPartyAuditActor } from "./audit-actor.js";

const KEY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("thirdPartyAuditActor (#1473)", () => {
  it("attributes a person-backed key's row to the key, with the person as acting person", () => {
    expect(
      thirdPartyAuditActor(KEY_ID, { userId: "person-1" }, { eventId: "e-1" }),
    ).toEqual({
      actorId: KEY_ID,
      actorType: "api_key",
      actingPersonId: "person-1",
      metadata: { eventId: "e-1" },
    });
  });

  it("leaves metadata absent for a person-backed key when the row had none", () => {
    expect(
      thirdPartyAuditActor(KEY_ID, { userId: "person-1", isService: false })
        .metadata,
    ).toBeUndefined();
  });

  it("attributes a service key's row to the service, with the key id in metadata and no acting person", () => {
    expect(
      thirdPartyAuditActor(
        KEY_ID,
        { userId: "service:svc-1", isService: true },
        { transitionId: "tr-1" },
      ),
    ).toEqual({
      actorId: "service:svc-1",
      actorType: "service",
      actingPersonId: undefined,
      metadata: { transitionId: "tr-1", apiKeyId: KEY_ID },
    });
  });

  it("does not let route metadata overwrite the key id on a service row", () => {
    expect(
      thirdPartyAuditActor(
        KEY_ID,
        { userId: "service:svc-1", isService: true },
        { apiKeyId: "spoofed" },
      ).metadata,
    ).toEqual({ apiKeyId: KEY_ID });
  });
});
