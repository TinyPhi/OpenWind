import { describe, expect, it, vi } from "vitest";

const mockWithTenantContext = vi.fn();
vi.mock("@platform/db", () => ({
  tenantSettings: {},
  withTenantContext: (...args: unknown[]) => mockWithTenantContext(...args),
}));
vi.mock("drizzle-orm", () => ({ eq: () => ({}) }));

import {
  hidesMemberDetails,
  maskMemberNames,
  memberNameFilter,
  namesOnly,
  safeMemberName,
  filterEventMetadataForViewer,
} from "./member-details.js";

const caller = (...roles: string[]) => ({
  userId: "u1",
  tenantId: "t1",
  roles,
  email: "",
  displayName: "u1",
});

describe("hidesMemberDetails (#1687)", () => {
  it("never hides from an admin or an agent, and reads nothing for them", async () => {
    expect(await hidesMemberDetails(caller("admin"))).toBe(false);
    expect(await hidesMemberDetails(caller("user", "agent"))).toBe(false);
    expect(mockWithTenantContext).not.toHaveBeenCalled();
  });

  it("follows the tenant setting for a plain user, visible when there is no row", async () => {
    mockWithTenantContext.mockResolvedValueOnce([]);
    expect(await hidesMemberDetails(caller("user"))).toBe(false);
    mockWithTenantContext.mockResolvedValueOnce([{ visible: true }]);
    expect(await hidesMemberDetails(caller("user"))).toBe(false);
    mockWithTenantContext.mockResolvedValueOnce([{ visible: false }]);
    expect(await hidesMemberDetails(caller("user"))).toBe(true);
  });
});

describe("what stays when details are hidden", () => {
  it("replaces a name that is an address", () => {
    expect(safeMemberName("Asha Rao", "user-1234")).toBe("Asha Rao");
    expect(safeMemberName("asha@example.test", "user-1234")).toBe(
      "Member 1234",
    );
  });

  it("blanks e-mail, title and department at every depth, keeping the tree", () => {
    const person = {
      userId: "user-1234",
      name: "asha@example.test",
      title: "Lead",
      department: "Legal",
      email: "asha@example.test",
    };
    const blank = {
      userId: "user-1234",
      name: "Member 1234",
      title: "",
      department: "",
      email: "",
    };
    expect(
      namesOnly({ root: person, nodesByParentId: { a: [person] } }),
    ).toEqual({ root: blank, nodesByParentId: { a: [blank] } });
    expect(namesOnly(null)).toBeNull();
  });
});

describe("after review of #1689", () => {
  it("drops a node field nobody has listed", () => {
    const out = namesOnly([
      { userId: "u-1234", name: "Ana", phone: "555", location: "Pune" },
    ]);
    expect(out[0]).not.toHaveProperty("phone");
    expect(out[0]).not.toHaveProperty("location");
  });

  it("leaves names alone, without reading the setting, when none is an address", async () => {
    const filter = await memberNameFilter(
      { tenantId: "t", userId: "u", roles: ["user"] } as never,
      ["Ana", null, undefined],
    );
    expect(filter("Ana", "u-1234")).toBe("Ana");
  });

  it("replaces an address for a plain user when the tenant hides details", async () => {
    mockWithTenantContext.mockResolvedValueOnce([{ visible: false }]);
    const filter = await memberNameFilter(caller("user"), ["a@example.com"]);
    expect(filter("a@example.com", "user-1234")).toBe("Member 1234");
    expect(filter("Ana", "user-1234")).toBe("Ana");
  });

  it("masks address-shaped names in a map in place", async () => {
    mockWithTenantContext.mockResolvedValueOnce([{ visible: false }]);
    const names = new Map([
      ["user-1234", "a@example.com"],
      ["user-5678", "Ana"],
    ]);
    await maskMemberNames(caller("user"), names);
    expect([...names.values()]).toEqual(["Member 1234", "Ana"]);
  });
});

describe("safeMemberName without a user id (#1701)", () => {
  it("does not leave a bare 'Member '", () => {
    expect(safeMemberName("priya@example.test", "")).toBe("A member");
  });
});

describe("filterEventMetadataForViewer (#1833)", () => {
  it("strips performedByEmail and unlisted keys for non-staff viewers while preserving allowlisted keys", () => {
    const meta = {
      type: "source_update",
      performedByMatched: false,
      performedByEmail: "ext@example.com",
      actingPersonId: "u-2",
      futurePiiField: "secret@example.com",
    };
    const out = filterEventMetadataForViewer(["user"], meta);
    expect(out).toEqual({
      type: "source_update",
      performedByMatched: false,
    });
    expect(out).not.toHaveProperty("performedByEmail");
    expect(out).not.toHaveProperty("futurePiiField");
  });

  it("retains performedByEmail for admin and agent viewers", () => {
    const meta = {
      type: "source_update",
      performedByMatched: false,
      performedByEmail: "ext@example.com",
    };
    expect(filterEventMetadataForViewer(["admin"], meta)).toBe(meta);
    expect(filterEventMetadataForViewer(["agent"], meta)).toBe(meta);
  });

  it("returns the same reference when all keys are allowlisted", () => {
    const meta = { type: "source_update", performedByMatched: true };
    expect(filterEventMetadataForViewer(["user"], meta)).toBe(meta);
  });

  it("preserves every metadata key read by record-detail.tsx across all event types", () => {
    const shapes: Record<string, unknown>[] = [
      {
        type: "comment",
        text: "Reply text",
        fileIds: ["f-1"],
        mentions: ["u-2"],
        replyTo: "ev-parent",
        actorName: "Alice",
      },
      {
        type: "update",
        changed: { title: { old: "A", new: "B" } },
        actorName: "Alice",
      },
      {
        type: "access_grant",
        targetUserId: "u-2",
        level: "read_comment",
        actorName: "Alice",
      },
      {
        type: "file_attached",
        fileId: "f-1",
        originalName: "report.pdf",
        actorName: "Alice",
      },
      {
        type: "file_deleted",
        fileId: "f-1",
        originalName: "report.pdf",
        actorName: "Alice",
      },
      {
        type: "file_downloaded",
        fileId: "f-1",
        originalName: "report.pdf",
        actorName: "Alice",
      },
      {
        type: "file_viewed",
        fileId: "f-1",
        originalName: "report.pdf",
        actorName: "Alice",
      },
      {
        type: "severity_changed",
        previousSeverity: "low",
        severity: "high",
        actorName: "Alice",
      },
      {
        type: "tag_added",
        tagText: "billing",
        actorName: "Alice",
      },
      {
        type: "tag_removed",
        tagText: "billing",
        actorName: "Alice",
      },
      {
        type: "link_created",
        counterpartId: "rec-2",
        linkType: "blocks",
        actorName: "Alice",
      },
      {
        type: "reference_removed",
        counterpartId: "rec-2",
        linkType: "relates_to",
        actorName: "Alice",
      },
      {
        type: "source_update",
        performedByMatched: true,
        performedByName: "Alice",
      },
    ];

    for (const shape of shapes) {
      expect(filterEventMetadataForViewer(["user"], shape)).toEqual(shape);
    }
  });
});
