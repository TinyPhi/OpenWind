import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type * as ReactRouterDom from "react-router-dom";
import "../i18n.js";

const navigateSpy = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual =
    await vi.importActual<typeof ReactRouterDom>("react-router-dom");
  return { ...actual, useNavigate: () => navigateSpy };
});

const signinCallback = vi.fn();
vi.mock("../authProvider.js", () => ({
  userManager: { signinCallback },
}));

const fetchWithAuth = vi.fn();
vi.mock("../lib/api.js", () => ({
  fetchWithAuth: (...args: unknown[]): unknown => fetchWithAuth(...args),
  API_URL: "/api",
}));

const { AuthCallback, isHandoffState } = await import("./callback.js");
const {
  setPlatformAdminMfaSession,
  getPlatformAdminMfaSession,
  clearPlatformAdminMfaSession,
} = await import("../lib/platform-admin-mfa-session.js");

function renderCallback(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={["/auth/callback"]}>
      <AuthCallback />
    </MemoryRouter>,
  );
}

describe("AuthCallback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    clearPlatformAdminMfaSession();
  });

  afterEach(() => {
    cleanup();
  });

  // Hosted ticket-create handoff (docs/specs/hosted-ticket-create-handoff.md,
  // spec R2 + T6) -- unrelated logins (no handoff state) must be unaffected.
  it("with no handoff state, navigates to /dashboard as before", async () => {
    signinCallback.mockResolvedValue({ state: undefined });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  // A ticket link opened while signed out (e.g. from a WhatsApp alert) lands on that ticket.
  it("returns to the page saved before sign-in, once", async () => {
    const { saveReturnPath, takeReturnPath } =
      await import("../lib/return-path.js");
    saveReturnPath("/records/ticket/e60c8865-f9ad-4b42-9582-baba969eb37d");
    signinCallback.mockResolvedValue({ state: undefined });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith(
        "/records/ticket/e60c8865-f9ad-4b42-9582-baba969eb37d",
      );
    });
    expect(takeReturnPath()).toBeNull();
  });

  // docs/specs/multi-org-sandbox.md R1 -- a code on every platform-admin sign-in.
  it("ends the previous sign-in's platform-admin MFA session on the server, then drops it", async () => {
    setPlatformAdminMfaSession("old-session");
    fetchWithAuth.mockReturnValue(new Promise(() => {})); // never answers: sign-in must not wait
    signinCallback.mockResolvedValue({ state: undefined });
    renderCallback();

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith("/dashboard"));
    // The token rides in the request itself, since storage is cleared straight after.
    expect(fetchWithAuth).toHaveBeenCalledWith("/api/platform-admin/mfa/end", {
      method: "POST",
      headers: { "X-Platform-Admin-Mfa": "old-session" },
    });
    expect(getPlatformAdminMfaSession()).toBeNull();
  });

  it("still drops the token and continues when ending it on the server fails", async () => {
    setPlatformAdminMfaSession("old-session");
    fetchWithAuth.mockRejectedValueOnce(new Error("403"));
    signinCallback.mockResolvedValue({ state: undefined });
    renderCallback();

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith("/dashboard"));
    expect(getPlatformAdminMfaSession()).toBeNull();
  });

  it("keeps the MFA session when the callback completes no sign-in", async () => {
    setPlatformAdminMfaSession("current-session");
    signinCallback.mockResolvedValue(undefined);
    renderCallback();

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith("/login"));
    expect(getPlatformAdminMfaSession()).toBe("current-session");
  });

  // T17 (docs/specs/multi-org-sandbox.md) -- a platform_admin token must land on the
  // platform-admin dashboard, not the tenant one it would otherwise always fall through to.
  it("with a platform_admin role claim, navigates to /platform-admin/dashboard instead of /dashboard", async () => {
    signinCallback.mockResolvedValue({
      state: undefined,
      profile: {
        "urn:zitadel:iam:org:project:roles": { platform_admin: {} },
      },
    });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/platform-admin/dashboard");
    });
    expect(navigateSpy).not.toHaveBeenCalledWith("/dashboard");
  });

  it("with a normal (non-platform_admin) role claim, still navigates to /dashboard", async () => {
    signinCallback.mockResolvedValue({
      state: undefined,
      profile: {
        "urn:zitadel:iam:org:project:roles": { admin: {} },
      },
    });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
  });

  it("with no user resolved, navigates back to /login", async () => {
    signinCallback.mockResolvedValue(null);
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/login");
    });
  });

  const WORKFLOW_ID = "11111111-1111-4111-8111-111111111111";
  const ENTITY_TYPE_ID = "22222222-2222-4222-8222-222222222222";

  it("with valid handoff state, resolves the entity type and navigates to the pre-filled create page (spec R1)", async () => {
    signinCallback.mockResolvedValue({
      state: {
        workflowId: WORKFLOW_ID,
        entityTypeId: ENTITY_TYPE_ID,
        prefillFields: { title: "Client dinner" },
        appClientId: "app-1",
      },
    });
    fetchWithAuth.mockResolvedValue({
      data: { id: ENTITY_TYPE_ID, name: "Expense", plural: "Expenses" },
    });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/records/expenses/new", {
        state: {
          workflowId: WORKFLOW_ID,
          entityTypeId: ENTITY_TYPE_ID,
          prefillFields: { title: "Client dinner" },
          appClientId: "app-1",
        },
      });
    });
    expect(fetchWithAuth).toHaveBeenCalledWith(
      `/api/entity-types/${ENTITY_TYPE_ID}`,
    );
  });

  // spec R5 -- a well-formed but nonexistent entityTypeId must degrade
  // gracefully (the backend 404s / fetchWithAuth rejects), not crash.
  it("with a handoff entityTypeId that fails to resolve, falls back to /dashboard instead of crashing", async () => {
    signinCallback.mockResolvedValue({
      // Well-formed UUIDs (not "does-not-exist" -- that would fail the
      // isHandoffState UUID shape check before ever reaching fetchWithAuth,
      // making the mockRejectedValue below pointless) so this test actually
      // exercises the fetch-rejects-with-404 path, not the malformed-shape
      // short-circuit (that's the next test).
      state: {
        workflowId: WORKFLOW_ID,
        entityTypeId: "99999999-9999-4999-8999-999999999999",
        appClientId: "app-1",
      },
    });
    fetchWithAuth.mockRejectedValue(new Error("404"));
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
    expect(screen.queryByText(/error/i)).toBeNull();
  });

  // spec R5 -- malformed (non-object / missing fields) state also degrades gracefully.
  it("with malformed handoff state (missing entityTypeId), falls back to /dashboard without calling fetchWithAuth", async () => {
    signinCallback.mockResolvedValue({
      state: { workflowId: WORKFLOW_ID },
    });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  // PrabhuVijit's PR #542 review: isHandoffState's original typeof-only
  // check let a non-UUID (e.g. a path-traversal payload) reach the
  // fetchWithAuth URL path before anything rejected it. Now rejected at
  // the guard itself, before any fetch is attempted.
  it("rejects a non-UUID entityTypeId at the guard, without ever calling fetchWithAuth", async () => {
    signinCallback.mockResolvedValue({
      state: { workflowId: WORKFLOW_ID, entityTypeId: "../../api/entities" },
    });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it("rejects a non-UUID workflowId at the guard, without ever calling fetchWithAuth", async () => {
    signinCallback.mockResolvedValue({
      state: { workflowId: "not-a-uuid", entityTypeId: ENTITY_TYPE_ID },
    });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  // docs/specs/third-party-api-origin-tagging.md R2 -- appClientId is
  // required exactly like workflowId/entityTypeId; missing it must degrade
  // the same way a missing entityTypeId does, never a partial handoff.
  it("with handoff state missing appClientId, falls back to /dashboard without calling fetchWithAuth", async () => {
    signinCallback.mockResolvedValue({
      state: { workflowId: WORKFLOW_ID, entityTypeId: ENTITY_TYPE_ID },
    });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it("with primitive or null handoff state, falls back to /dashboard without calling fetchWithAuth", async () => {
    for (const invalid of [null, 12345, "invalid", true]) {
      navigateSpy.mockClear();
      fetchWithAuth.mockClear();
      signinCallback.mockResolvedValue({ state: invalid });
      renderCallback();

      await waitFor(() => {
        expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
      });
      expect(fetchWithAuth).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("with empty object handoff state, falls back to /dashboard without calling fetchWithAuth", async () => {
    signinCallback.mockResolvedValue({ state: {} });
    renderCallback();

    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/dashboard");
    });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });
});

describe("isHandoffState", () => {
  const VALID_STATE = {
    workflowId: "11111111-1111-4111-8111-111111111111",
    entityTypeId: "22222222-2222-4222-8222-222222222222",
    appClientId: "app-client-1",
  };

  it("returns true for a well-formed handoff state object", () => {
    expect(isHandoffState(VALID_STATE)).toBe(true);
    expect(
      isHandoffState({ ...VALID_STATE, prefillFields: { foo: "bar" } }),
    ).toBe(true);
  });

  it("returns false for non-object and null values", () => {
    expect(isHandoffState(null)).toBe(false);
    expect(isHandoffState(undefined)).toBe(false);
    expect(isHandoffState(42)).toBe(false);
    expect(isHandoffState("string")).toBe(false);
    expect(isHandoffState(true)).toBe(false);
  });

  it("returns false for an empty object or missing required fields", () => {
    expect(isHandoffState({})).toBe(false);
    expect(
      isHandoffState({
        workflowId: VALID_STATE.workflowId,
        entityTypeId: VALID_STATE.entityTypeId,
      }),
    ).toBe(false);
    expect(
      isHandoffState({
        workflowId: VALID_STATE.workflowId,
        appClientId: VALID_STATE.appClientId,
      }),
    ).toBe(false);
    expect(
      isHandoffState({
        entityTypeId: VALID_STATE.entityTypeId,
        appClientId: VALID_STATE.appClientId,
      }),
    ).toBe(false);
  });

  it("returns false when workflowId or entityTypeId fails UUID regex validation", () => {
    expect(
      isHandoffState({
        ...VALID_STATE,
        entityTypeId: "../../api/entities",
      }),
    ).toBe(false);
    expect(
      isHandoffState({
        ...VALID_STATE,
        workflowId: "not-a-uuid",
      }),
    ).toBe(false);
  });

  it("returns false when appClientId is not a string", () => {
    expect(
      isHandoffState({
        ...VALID_STATE,
        appClientId: 12345,
      }),
    ).toBe(false);
  });
});
