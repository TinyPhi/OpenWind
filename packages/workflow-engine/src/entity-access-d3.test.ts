import { describe, expect, it, vi } from "vitest";

vi.mock("./workflow-crud.js", () => ({
  getWorkflow: vi.fn(),
}));

import {
  matchesServiceOwner,
  isTransferredClosedItem,
  hasEntityReadAccess,
  hasEntityCommentAccess,
} from "./entity-access.js";

describe("D3 service access precedence", () => {
  it("matches by source slug when sourceSystem is set, ignoring createdBy", () => {
    const item = { createdBy: "service:old-id", sourceSystem: "assetflow" };
    // Successor holding slug reaches item even though createdBy names old service.
    expect(
      matchesServiceOwner(item, "service:new-id", {
        isService: true,
        serviceSourceSlug: "assetflow",
      }),
    ).toBe(true);
    // Re-enabled old service without slug is denied even though createdBy matches.
    expect(
      matchesServiceOwner(item, "service:old-id", {
        isService: true,
        serviceSourceSlug: null,
      }),
    ).toBe(false);
  });

  it("falls back to createdBy for pre-T3 items with no sourceSystem", () => {
    const legacy = { createdBy: "service:old-id", sourceSystem: null };
    expect(
      matchesServiceOwner(legacy, "service:old-id", {
        isService: true,
        serviceSourceSlug: null,
      }),
    ).toBe(true);
    expect(
      matchesServiceOwner(legacy, "service:new-id", {
        isService: true,
        serviceSourceSlug: "assetflow",
      }),
    ).toBe(false);
  });

  it("treats items closed before or at transfer timestamp as read-only (fail-closed <=)", () => {
    const transferredAt = new Date("2026-12-26T10:00:00.000Z");
    const service = {
      isService: true,
      serviceSourceSlug: "assetflow",
      serviceSlugTransferredAt: transferredAt,
    };

    expect(
      isTransferredClosedItem(
        { closedAt: new Date("2026-12-26T09:59:59.000Z") },
        service,
      ),
    ).toBe(true);
    // Exact boundary tie fails closed.
    expect(isTransferredClosedItem({ closedAt: transferredAt }, service)).toBe(
      true,
    );
    expect(
      isTransferredClosedItem(
        { closedAt: new Date("2026-12-26T10:00:01.000Z") },
        service,
      ),
    ).toBe(false);
    expect(isTransferredClosedItem({ closedAt: null }, service)).toBe(false);
  });

  it("ignores role bypass and __accessUsers grants for service callers", () => {
    const item = {
      createdBy: "service:other",
      assignedTo: "service:me",
      sourceSystem: "other-slug",
      fields: { __accessUsers: { "service:me": { level: "read_write" } } },
    };
    const service = { isService: true, serviceSourceSlug: "my-slug" };
    expect(hasEntityReadAccess(item, "service:me", ["admin"], service)).toBe(
      false,
    );
    expect(hasEntityCommentAccess(item, "service:me", ["admin"], service)).toBe(
      false,
    );
  });
});
