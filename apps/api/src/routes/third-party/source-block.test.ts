import { describe, expect, it } from "vitest";
import {
  SourceBlockCreateSchema,
  isSupportedContractVersion,
  formatSourceBlock,
  applyInternalSourceVisibility,
  validateSummaryPayload,
  SUMMARY_VALUE_MAX_CHARS,
  SUMMARY_MAX_BYTES,
} from "./source-block.js";

describe("SourceBlockCreateSchema", () => {
  const valid = {
    contractVersion: 1,
    externalRef: "ASSET-1042/sub %20 ü",
    sourceUrl: "https://assets.example.com/items/1042",
    sourceVersion: "v1",
    sourceRevision: 1,
    sourceUpdatedAt: "2026-12-26T10:00:00Z",
  };

  it("accepts a valid source block including /, %, spaces, and non-ASCII in externalRef", () => {
    const parsed = SourceBlockCreateSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
  });

  it("ignores unknown optional fields for contract forward compatibility (R11)", () => {
    const parsed = SourceBlockCreateSchema.safeParse({
      ...valid,
      futureAdditiveField: "ok",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects non-https sourceUrl values", () => {
    expect(
      SourceBlockCreateSchema.safeParse({
        ...valid,
        sourceUrl: "http://assets.example.com/items/1042",
      }).success,
    ).toBe(false);
    expect(
      SourceBlockCreateSchema.safeParse({
        ...valid,
        sourceUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
  });

  it("rejects control characters in externalRef and sourceVersion", () => {
    expect(
      SourceBlockCreateSchema.safeParse({
        ...valid,
        externalRef: "bad\u0000ref",
      }).success,
    ).toBe(false);
    expect(
      SourceBlockCreateSchema.safeParse({
        ...valid,
        sourceVersion: "v1\u0007",
      }).success,
    ).toBe(false);
  });

  it("rejects sourceRevision less than 1 or non-integer", () => {
    expect(
      SourceBlockCreateSchema.safeParse({ ...valid, sourceRevision: 0 })
        .success,
    ).toBe(false);
    expect(
      SourceBlockCreateSchema.safeParse({ ...valid, sourceRevision: 1.5 })
        .success,
    ).toBe(false);
  });

  it("preserves optional sourceSystem so the route can return 422 on mismatch", () => {
    const parsed = SourceBlockCreateSchema.parse({
      ...valid,
      sourceSystem: "other-service",
    });
    expect(parsed.sourceSystem).toBe("other-service");
  });
});

describe("isSupportedContractVersion", () => {
  it("supports version 1 and rejects other versions", () => {
    expect(isSupportedContractVersion(1)).toBe(true);
    expect(isSupportedContractVersion(0)).toBe(false);
    expect(isSupportedContractVersion(2)).toBe(false);
  });
});

describe("formatSourceBlock and applyInternalSourceVisibility (Option C)", () => {
  const record = {
    sourceSystem: "assetflow",
    externalRef: "ASSET-42",
    sourceUrl: "https://assets.example.com/42",
    sourceVersion: "v2",
    sourceRevision: 5,
    sourceUpdatedAt: new Date("2026-12-26T12:00:00.000Z"),
  };

  it("includes externalRef and sourceUrl only when explicitly allowed", () => {
    const allowed = formatSourceBlock(record, {
      includeExternalRefAndUrl: true,
    });
    expect(allowed?.externalRef).toBe("ASSET-42");
    expect(allowed?.sourceUrl).toBe("https://assets.example.com/42");

    const hidden = formatSourceBlock(record, {
      includeExternalRefAndUrl: false,
    });
    expect(hidden?.sourceSystem).toBe("assetflow");
    expect(hidden?.sourceVersion).toBe("v2");
    expect("externalRef" in (hidden ?? {})).toBe(false);
    expect("sourceUrl" in (hidden ?? {})).toBe(false);
  });

  it("returns null when sourceSystem is absent", () => {
    expect(
      formatSourceBlock(
        { sourceSystem: null },
        { includeExternalRefAndUrl: true },
      ),
    ).toBeNull();
  });

  it("exposes externalRef and sourceUrl internally only to admin, never agent or customer", () => {
    const adminView = applyInternalSourceVisibility(record, ["admin"]);
    expect(adminView.externalRef).toBe("ASSET-42");
    expect(adminView.sourceUrl).toBe("https://assets.example.com/42");

    const agentView = applyInternalSourceVisibility(record, ["agent"]);
    expect("externalRef" in agentView).toBe(false);
    expect("sourceUrl" in agentView).toBe(false);

    const customerView = applyInternalSourceVisibility(record, ["customer"]);
    expect("externalRef" in customerView).toBe(false);
    expect("sourceUrl" in customerView).toBe(false);
  });
});

describe("validateSummaryPayload", () => {
  it("accepts keys declared in copied_fields within caps", () => {
    const res = validateSummaryPayload(
      { asset_name: "Generator 1", site: "Plant A" },
      ["asset_name", "site"],
    );
    expect(res).toEqual({
      ok: true,
      sanitized: { asset_name: "Generator 1", site: "Plant A" },
    });
  });

  it("rejects keys not declared in copied_fields", () => {
    const res = validateSummaryPayload({ secret_note: "no" }, ["asset_name"]);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fields["secret_note"]).toContain("copied_fields");
    }
  });

  it("rejects values exceeding 4000 serialized characters", () => {
    const res = validateSummaryPayload(
      { note: "x".repeat(SUMMARY_VALUE_MAX_CHARS + 1) },
      ["note"],
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fields["note"]).toContain("4000");
    }
  });

  it("rejects summary objects exceeding 16 KB total UTF-8 bytes", () => {
    const big = "a".repeat(3500);
    const summary: Record<string, unknown> = {
      f1: big,
      f2: big,
      f3: big,
      f4: big,
      f5: big,
    };
    const res = validateSummaryPayload(summary, ["f1", "f2", "f3", "f4", "f5"]);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fields["summary"]).toContain(String(SUMMARY_MAX_BYTES));
    }
  });
});
