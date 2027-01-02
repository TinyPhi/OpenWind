import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockRows } = vi.hoisted(() => ({
  mockRows: [] as Array<{
    userId: string | null;
    name: string;
    email: string;
    emailVerified: boolean;
  }>,
}));

vi.mock("@platform/db", () => {
  const makeTx = () => ({
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => Promise.resolve(mockRows),
        }),
        where: () => Promise.resolve(mockRows),
      }),
    }),
  });
  return {
    withTenantContext: async (
      _tenantId: string,
      fn: (tx: unknown) => unknown,
    ) => fn(makeTx()),
    orgEmployees: {
      tenantId: "tenantId",
      userId: "userId",
      name: "name",
      email: "email",
      emailVerified: "emailVerified",
      isRoot: "isRoot",
    },
    tenantUsers: {
      tenantId: "tenantId",
      userId: "userId",
    },
    orgDirectorySyncRuns: {},
  };
});

import { findActivePersonByVerifiedEmail } from "./query.js";

describe("findActivePersonByVerifiedEmail (T10 / R12)", () => {
  beforeEach(() => {
    mockRows.length = 0;
  });

  it("matches when exactly one active person has a verified email (case-insensitive)", async () => {
    mockRows.push({
      userId: "user-1",
      name: "Alice Smith",
      email: "Alice@Example.com",
      emailVerified: true,
    });

    const res = await findActivePersonByVerifiedEmail(
      "tenant-1",
      "alice@example.com",
    );
    expect(res).toEqual({
      matched: true,
      userId: "user-1",
      name: "Alice Smith",
      email: "Alice@Example.com",
    });
  });

  it("never matches on an unverified email", async () => {
    mockRows.push({
      userId: "user-2",
      name: "Bob Unverified",
      email: "bob@example.com",
      emailVerified: false,
    });

    const res = await findActivePersonByVerifiedEmail(
      "tenant-1",
      "bob@example.com",
    );
    expect(res).toEqual({ matched: false, reason: "unverified" });
  });

  it("returns not_found when no org-directory row matches", async () => {
    const res = await findActivePersonByVerifiedEmail(
      "tenant-1",
      "nobody@example.com",
    );
    expect(res).toEqual({ matched: false, reason: "not_found" });
  });

  it("treats multiple verified matches as ambiguous (unmatched)", async () => {
    mockRows.push(
      {
        userId: "user-1",
        name: "Alice One",
        email: "shared@example.com",
        emailVerified: true,
      },
      {
        userId: "user-2",
        name: "Alice Two",
        email: "shared@example.com",
        emailVerified: true,
      },
    );

    const res = await findActivePersonByVerifiedEmail(
      "tenant-1",
      "shared@example.com",
    );
    expect(res).toEqual({ matched: false, reason: "ambiguous" });
  });
});
