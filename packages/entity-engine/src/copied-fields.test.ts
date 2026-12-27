import { describe, expect, it, vi } from "vitest";
import { checkCopiedFieldsReadOnly } from "./engine.js";

function makeDbWithCopiedFields(copiedFields: string[]) {
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => [{ copiedFields }]),
        })),
      })),
    })),
  };
}

describe("checkCopiedFieldsReadOnly", () => {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const workflowId = "22222222-2222-4222-8222-222222222222";

  it("allows editing copied fields on non-source-linked items", async () => {
    const db = makeDbWithCopiedFields(["asset_name"]);
    const errors = await checkCopiedFieldsReadOnly(
      db as never,
      tenantId,
      workflowId,
      null,
      { asset_name: "Laptop-1" },
      { asset_name: "Laptop-2" },
    );
    expect(errors).toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it("allows unchanged copied fields echoed back by edit forms", async () => {
    const db = makeDbWithCopiedFields(["asset_name", "asset_meta"]);
    const errors = await checkCopiedFieldsReadOnly(
      db as never,
      tenantId,
      workflowId,
      "assetflow",
      { asset_name: "Laptop-1", asset_meta: { a: 1, b: 2 }, note: "old" },
      { asset_name: "Laptop-1", asset_meta: { b: 2, a: 1 }, note: "new" },
    );
    expect(errors).toEqual([]);
  });

  it("rejects modifying a copied field on a source-linked item", async () => {
    const db = makeDbWithCopiedFields(["asset_name", "asset_meta"]);
    const errors = await checkCopiedFieldsReadOnly(
      db as never,
      tenantId,
      workflowId,
      "assetflow",
      { asset_name: "Laptop-1", note: "old" },
      { asset_name: "Laptop-2", note: "new" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      field: "asset_name",
      code: "COPIED_FIELD_READ_ONLY",
    });
  });

  it("rejects introducing a copied field that was previously unset", async () => {
    const db = makeDbWithCopiedFields(["asset_name"]);
    const errors = await checkCopiedFieldsReadOnly(
      db as never,
      tenantId,
      workflowId,
      "assetflow",
      {},
      { asset_name: "Laptop-1" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.field).toBe("asset_name");
  });
});
