import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import "../../i18n.js";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@testing-library/react";

interface FetchError extends Error {
  status?: number;
  code?: string;
}

const mockFetchWithAuth = vi.fn(
  (_url: string, _options?: RequestInit): Promise<unknown> =>
    Promise.resolve({ data: {} }),
);
vi.mock("../../lib/api.js", () => ({
  fetchWithAuth: (url: string, options?: RequestInit) =>
    mockFetchWithAuth(url, options),
  API_URL: "/api",
}));

const mockShowAlert = vi.fn((_message: string): void => {});
vi.mock("../../components/global-alert-dialog.js", () => ({
  showAlert: (message: string) => mockShowAlert(message),
}));

// Shallow-mocked: change-trial-dialog.test.tsx covers the dialog itself.
vi.mock("./extend-trial-dialog.js", () => ({
  ExtendTrialDialog: (props: {
    onSaved: () => void;
    trialEndsAt: string | null;
  }) => (
    <div>
      Trial dialog ({props.trialEndsAt ?? "none"})
      <button type="button" onClick={props.onSaved}>
        Save trial
      </button>
    </div>
  ),
}));

// Shallow-mocked: edit-branding-dialog.test.tsx covers the dialog itself.
vi.mock("./edit-branding-dialog.js", () => ({
  EditBrandingDialog: (props: {
    onSaved: () => void;
    onClose: () => void;
    logo: string | null;
  }) => (
    <div>
      Branding dialog ({props.logo ?? "no logo"})
      <button type="button" onClick={props.onSaved}>
        Save branding
      </button>
      <button type="button" onClick={props.onClose}>
        Close branding
      </button>
    </div>
  ),
}));

// Shallow-mocked: step-up-mfa-dialog.test.tsx covers the dialog itself.
vi.mock("./step-up-mfa-dialog.js", () => ({
  StepUpMfaDialog: (props: {
    onVerified: () => void;
    onCancel: () => void;
  }) => (
    <div>
      Verify dialog
      <button type="button" onClick={props.onVerified}>
        Mock verify
      </button>
      <button type="button" onClick={props.onCancel}>
        Mock cancel
      </button>
    </div>
  ),
}));

const { SandboxRowActions } = await import("./sandbox-row-actions.js");

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
// Relative to now: the component hides "End trial" once the trial has ended, so a fixed date
// here stopped the suite passing the day it went by (2026-12-01).
const TRIAL_ENDS_AT = new Date(
  Date.now() + 30 * 24 * 60 * 60 * 1000,
).toISOString();

function renderComponent(onDone: () => void = vi.fn()): () => void {
  render(
    <SandboxRowActions
      tenantId={TENANT_ID}
      tenantName="Acme Sandbox"
      trialEndsAt={TRIAL_ENDS_AT}
      logo={null}
      loginKey="3f9a1c7e2b4d8a60"
      onDone={onDone}
    />,
  );
  return onDone;
}

function choose(
  item:
    | "Reset"
    | "Delete"
    | "Extend trial"
    | "End trial"
    | "Seed org chart"
    | "Edit branding"
    | "Copy login link",
): void {
  fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

/** The dialog's confirm button shares its label with the menu item that opened it. */
function getConfirmButton(label: string): HTMLElement {
  const matches = screen.getAllByText(label);
  const confirmButton = matches[matches.length - 1];
  expect(confirmButton).toBeTruthy();
  return confirmButton as HTMLElement;
}

describe("SandboxRowActions", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows a confirmation dialog before resetting", () => {
    renderComponent();
    choose("Reset");

    expect(screen.getByText("Reset this sandbox?")).toBeTruthy();
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
  });

  it("calls the seed-org-tree endpoint and onDone after confirming", async () => {
    const onDone = renderComponent();
    choose("Seed org chart");
    expect(screen.getByText("Seed the org chart?")).toBeTruthy();
    expect(mockFetchWithAuth).not.toHaveBeenCalled();

    fireEvent.click(getConfirmButton("Seed org chart"));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        `/api/platform-admin/sandboxes/${TENANT_ID}/seed-org-tree`,
        { method: "POST" },
      );
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("calls the reset endpoint and onDone after confirming", async () => {
    const onDone = renderComponent();
    choose("Reset");
    fireEvent.click(getConfirmButton("Reset"));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        `/api/platform-admin/sandboxes/${TENANT_ID}/reset`,
        { method: "POST" },
      );
      expect(onDone).toHaveBeenCalled();
    });
  });

  it("shows a confirmation dialog before deleting, mentioning the Zitadel org", () => {
    renderComponent();
    choose("Delete");

    expect(screen.getByText("Delete this sandbox?")).toBeTruthy();
    expect(screen.getByText(/Zitadel organization/)).toBeTruthy();
  });

  it("calls the delete endpoint after confirming", async () => {
    renderComponent();
    choose("Delete");
    fireEvent.click(getConfirmButton("Delete"));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        `/api/platform-admin/sandboxes/${TENANT_ID}/delete`,
        { method: "POST" },
      );
    });
  });

  describe("step-up MFA for reset and delete (#865)", () => {
    function reauthError(): FetchError {
      const err: FetchError = new Error("Enter a new verification code");
      err.status = 403;
      err.code = "MFA_REAUTH_REQUIRED";
      return err;
    }

    it.each([
      ["Reset", "reset"],
      ["Delete", "delete"],
      ["Seed org chart", "seed-org-tree"],
    ] as const)(
      "%s: opens the code dialog instead of an error, and retries the same action once verified",
      async (label, path) => {
        mockFetchWithAuth.mockRejectedValueOnce(reauthError());
        const onDone = renderComponent();
        choose(label);
        fireEvent.click(getConfirmButton(label));

        await waitFor(() => {
          expect(screen.getByText("Verify dialog")).toBeTruthy();
        });
        expect(mockShowAlert).not.toHaveBeenCalled();
        expect(onDone).not.toHaveBeenCalled();

        fireEvent.click(screen.getByText("Mock verify"));

        await waitFor(() => {
          expect(onDone).toHaveBeenCalledTimes(1);
        });
        const url = `/api/platform-admin/sandboxes/${TENANT_ID}/${path}`;
        const calls = mockFetchWithAuth.mock.calls.filter((c) => c[0] === url);
        expect(calls).toHaveLength(2);
        expect(screen.queryByText("Verify dialog")).toBeNull();
      },
    );

    it("cancelling the dialog abandons the action: no retry, no alert, no refresh", async () => {
      mockFetchWithAuth.mockRejectedValueOnce(reauthError());
      const onDone = renderComponent();
      choose("Delete");
      fireEvent.click(getConfirmButton("Delete"));
      await waitFor(() => {
        expect(screen.getByText("Verify dialog")).toBeTruthy();
      });

      fireEvent.click(screen.getByText("Mock cancel"));

      await waitFor(() => {
        expect(screen.queryByText("Verify dialog")).toBeNull();
      });
      expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
      expect(mockShowAlert).not.toHaveBeenCalled();
      expect(onDone).not.toHaveBeenCalled();
    });

    it("does not loop: a second MFA_REAUTH_REQUIRED right after verifying is shown as an alert", async () => {
      mockFetchWithAuth
        .mockRejectedValueOnce(reauthError())
        .mockRejectedValueOnce(reauthError());
      renderComponent();
      choose("Reset");
      fireEvent.click(getConfirmButton("Reset"));
      await waitFor(() => {
        expect(screen.getByText("Verify dialog")).toBeTruthy();
      });

      fireEvent.click(screen.getByText("Mock verify"));

      await waitFor(() => {
        expect(mockShowAlert).toHaveBeenCalledWith(
          "Enter a new verification code",
        );
      });
      expect(screen.queryByText("Verify dialog")).toBeNull();
    });

    it("an ordinary 403 (no MFA code) is an alert, not a code prompt", async () => {
      const err: FetchError = new Error("Not authorized");
      err.status = 403;
      err.code = "FORBIDDEN";
      mockFetchWithAuth.mockRejectedValueOnce(err);
      renderComponent();
      choose("Reset");
      fireEvent.click(getConfirmButton("Reset"));

      await waitFor(() => {
        expect(mockShowAlert).toHaveBeenCalledWith("Not authorized");
      });
      expect(screen.queryByText("Verify dialog")).toBeNull();
    });
  });

  it("shows a specific alert for a 409 (already in progress) response", async () => {
    const err: FetchError = new Error("conflict");
    err.status = 409;
    mockFetchWithAuth.mockRejectedValue(err);
    renderComponent();
    choose("Reset");
    fireEvent.click(getConfirmButton("Reset"));

    await waitFor(() => {
      expect(mockShowAlert).toHaveBeenCalledWith(
        "Already in progress for this sandbox — try again shortly.",
      );
    });
  });

  it("shows the raw error message for a non-409 failure", async () => {
    mockFetchWithAuth.mockRejectedValue(new Error("Could not reach server"));
    renderComponent();
    choose("Delete");
    fireEvent.click(getConfirmButton("Delete"));

    await waitFor(() => {
      expect(mockShowAlert).toHaveBeenCalledWith("Could not reach server");
    });
  });

  it("cancelling the dialog does not call the endpoint", () => {
    renderComponent();
    choose("Reset");
    fireEvent.click(screen.getByText("Cancel"));

    expect(screen.queryByText("Reset this sandbox?")).toBeNull();
    expect(mockFetchWithAuth).not.toHaveBeenCalled();
  });

  it("keeps actions inside a closed menu until it is opened", () => {
    renderComponent();
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      [
        "Reset",
        "Seed org chart",
        "Extend trial",
        "Edit branding",
        "Copy login link",
        "End trial",
        "Delete",
      ],
    );
  });

  it("renders the open menu outside the row, on document.body", () => {
    const { container } = render(
      <div className="pa-table-wrap">
        <SandboxRowActions
          tenantId={TENANT_ID}
          tenantName="Acme Sandbox"
          trialEndsAt={null}
          logo={null}
          loginKey="3f9a1c7e2b4d8a60"
          onDone={vi.fn()}
        />
      </div>,
    );
    fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));

    const menu = screen.getByRole("menu");
    expect(container.contains(menu)).toBe(false);
    expect(menu.parentElement).toBe(document.body);
    expect(menu.style.position).toBe("fixed");
  });

  it("opens below the button when there is room, above it near the viewport bottom", () => {
    renderComponent();
    const button = screen.getByLabelText("Actions for Acme Sandbox");
    const rectAt = (top: number): DOMRect =>
      // Only the edges menuPositionFor reads matter here.
      ({ top, bottom: top + 32, right: 500, left: 468 }) as DOMRect;

    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(rectAt(100));
    fireEvent.click(button);
    expect(screen.getByRole("menu").style.top).toBe("138px");
    fireEvent.click(button);

    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(
      rectAt(window.innerHeight - 40),
    );
    fireEvent.click(button);
    const menu = screen.getByRole("menu");
    expect(menu.style.top).toBe("auto");
    expect(menu.style.bottom).toBe("46px");
  });

  it("closes the menu when anything scrolls", () => {
    renderComponent();
    fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));
    fireEvent.scroll(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes the menu on Escape", () => {
    renderComponent();
    fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("asks for confirmation, then ends the trial through /trial/end", async () => {
    mockFetchWithAuth.mockResolvedValue({ data: {} });
    const onDone = renderComponent();
    choose("End trial");
    expect(screen.getByText("End this trial now?")).toBeTruthy();
    expect(mockFetchWithAuth).not.toHaveBeenCalled();

    fireEvent.click(getConfirmButton("End trial"));

    await waitFor(() => {
      expect(mockFetchWithAuth).toHaveBeenCalledWith(
        `/api/platform-admin/sandboxes/${TENANT_ID}/trial/end`,
        { method: "POST" },
      );
      expect(onDone).toHaveBeenCalledTimes(1);
    });
  });

  it("hides End trial once the trial has already ended", () => {
    render(
      <SandboxRowActions
        tenantId={TENANT_ID}
        tenantName="Acme Sandbox"
        trialEndsAt="2026-01-01T00:00:00.000Z"
        logo={null}
        loginKey="3f9a1c7e2b4d8a60"
        onDone={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      [
        "Reset",
        "Seed org chart",
        "Extend trial",
        "Edit branding",
        "Copy login link",
        "Delete",
      ],
    );
  });

  // PR #880 review C: ending "no trial" would create an expired one and lock users out.
  it("hides End trial when no trial is set", () => {
    render(
      <SandboxRowActions
        tenantId={TENANT_ID}
        tenantName="Acme Sandbox"
        trialEndsAt={null}
        logo={null}
        loginKey="3f9a1c7e2b4d8a60"
        onDone={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      [
        "Reset",
        "Seed org chart",
        "Extend trial",
        "Edit branding",
        "Copy login link",
        "Delete",
      ],
    );
  });

  it("opens the trial dialog with the current end and calls onDone after saving", () => {
    const onDone = renderComponent();
    choose("Extend trial");
    expect(screen.getByText(`Trial dialog (${TRIAL_ENDS_AT})`)).toBeTruthy();
    fireEvent.click(screen.getByText("Save trial"));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Trial dialog/)).toBeNull();
  });

  it("offers no Copy login link for a sandbox that has no login key", () => {
    render(
      <SandboxRowActions
        tenantId={TENANT_ID}
        tenantName="Acme Sandbox"
        trialEndsAt={null}
        logo={null}
        loginKey={null}
        onDone={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("Actions for Acme Sandbox"));

    expect(
      screen.queryByRole("menuitem", { name: "Copy login link" }),
    ).toBeNull();
  });

  describe("Copy login link (R13)", () => {
    const writeText = vi.fn();

    beforeEach(() => {
      writeText.mockReset().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
        writable: true,
      });
    });

    it("copies the sandbox's /login?org=<login key> link and closes the menu", async () => {
      renderComponent();
      choose("Copy login link");

      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          `${window.location.origin}/login?org=3f9a1c7e2b4d8a60`,
        ),
      );
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("confirms the copy on the button and to assistive technology", async () => {
      renderComponent();
      choose("Copy login link");

      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe(
          "Login link copied",
        ),
      );
      expect(
        screen.getByLabelText("Actions for Acme Sandbox").textContent,
      ).toBe("✓");
    });

    it("says so, and does not claim success, when the clipboard is refused", async () => {
      writeText.mockRejectedValueOnce(new Error("denied"));
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      renderComponent();
      choose("Copy login link");

      await waitFor(() =>
        expect(mockShowAlert).toHaveBeenCalledWith(
          "Could not copy the login link",
        ),
      );
      expect(screen.getByRole("status").textContent).toBe("");
      consoleError.mockRestore();
    });
  });

  it("opens the branding dialog with the current logo and calls onDone after saving", () => {
    const onDone = renderComponent();
    choose("Edit branding");
    expect(screen.getByText("Branding dialog (no logo)")).toBeTruthy();
    fireEvent.click(screen.getByText("Save branding"));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Branding dialog/)).toBeNull();
  });

  it("closes the branding dialog without calling onDone when it is dismissed", () => {
    const onDone = renderComponent();
    choose("Edit branding");
    fireEvent.click(screen.getByText("Close branding"));
    expect(screen.queryByText(/Branding dialog/)).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("disables the actions menu while a request for this row is in flight", async () => {
    let resolveRequest!: () => void;
    mockFetchWithAuth.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = () => resolve({ data: {} });
      }),
    );
    renderComponent();
    choose("Reset");
    fireEvent.click(getConfirmButton("Reset"));

    await waitFor(() => {
      expect(screen.getByLabelText("Actions for Acme Sandbox")).toHaveProperty(
        "disabled",
        true,
      );
    });

    resolveRequest();
  });
});

describe("SandboxRowActions reset with a demo pack (ADR-022 Amendment 1, #1261)", () => {
  const RESET_URL = `/api/platform-admin/sandboxes/${TENANT_ID}/reset`;

  function renderWithPack(onDone: () => void = vi.fn()): () => void {
    render(
      <SandboxRowActions
        tenantId={TENANT_ID}
        tenantName="Acme Sandbox"
        trialEndsAt={TRIAL_ENDS_AT}
        logo={null}
        loginKey="3f9a1c7e2b4d8a60"
        demoPack="housekeeping-residential"
        onDone={onDone}
      />,
    );
    return onDone;
  }

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("says the pack will be loaded again, and offers to forget it instead", () => {
    renderWithPack();
    choose("Reset");

    expect(
      screen.getByText(/loads its demo pack, housekeeping-residential, again/),
    ).toBeTruthy();
    const forget = screen.getByLabelText(
      "Forget the demo pack instead of putting it back",
    ) as HTMLInputElement;
    expect(forget.checked).toBe(false);
  });

  it("sends the same plain request as before when the pack is to be put back", async () => {
    const onDone = renderWithPack();
    choose("Reset");
    fireEvent.click(getConfirmButton("Reset"));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockFetchWithAuth).toHaveBeenCalledWith(RESET_URL, {
      method: "POST",
    });
  });

  it("sends a pack of null when the admin ticks 'forget the pack', and says it will stay empty", async () => {
    const onDone = renderWithPack();
    choose("Reset");
    fireEvent.click(
      screen.getByLabelText("Forget the demo pack instead of putting it back"),
    );
    expect(screen.getByText(/will no longer be put back/)).toBeTruthy();
    fireEvent.click(getConfirmButton("Reset"));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockFetchWithAuth).toHaveBeenCalledWith(RESET_URL, {
      method: "POST",
      body: JSON.stringify({ pack: null }),
    });
  });

  it("does not remember the choice after cancelling", () => {
    renderWithPack();
    choose("Reset");
    fireEvent.click(
      screen.getByLabelText("Forget the demo pack instead of putting it back"),
    );
    fireEvent.click(screen.getByText("Cancel"));

    choose("Reset");

    expect(
      (
        screen.getByLabelText(
          "Forget the demo pack instead of putting it back",
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
  });

  it("keeps the choice through the code prompt, so the retry still forgets the pack", async () => {
    const err = new Error("Enter a new verification code") as Error & {
      status?: number;
      code?: string;
    };
    err.status = 403;
    err.code = "MFA_REAUTH_REQUIRED";
    mockFetchWithAuth.mockRejectedValueOnce(err);
    const onDone = renderWithPack();
    choose("Reset");
    fireEvent.click(
      screen.getByLabelText("Forget the demo pack instead of putting it back"),
    );
    fireEvent.click(getConfirmButton("Reset"));
    await waitFor(() => screen.getByText("Verify dialog"));

    fireEvent.click(screen.getByText("Mock verify"));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const calls = mockFetchWithAuth.mock.calls.filter(
      (c) => c[0] === RESET_URL,
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[1]).toEqual({
      method: "POST",
      body: JSON.stringify({ pack: null }),
    });
  });

  it("adds what to do when a reset that puts a pack back fails, since the sandbox may be empty", async () => {
    mockFetchWithAuth.mockRejectedValue(
      new Error("Sandbox reset did not complete successfully"),
    );
    renderWithPack();
    choose("Reset");
    fireEvent.click(getConfirmButton("Reset"));

    await waitFor(() => expect(mockShowAlert).toHaveBeenCalled());
    expect(mockShowAlert.mock.calls[0]?.[0]).toBe(
      "Sandbox reset did not complete successfully The sandbox may now be empty. Run the reset again, and check that the pack is still installed on the server.",
    );
  });

  it("does not add that hint for 'already in progress', where nothing was wiped", async () => {
    const err = new Error("conflict") as Error & { status?: number };
    err.status = 409;
    mockFetchWithAuth.mockRejectedValue(err);
    renderWithPack();
    choose("Reset");
    fireEvent.click(getConfirmButton("Reset"));

    await waitFor(() => expect(mockShowAlert).toHaveBeenCalled());
    expect(String(mockShowAlert.mock.calls[0]?.[0])).not.toContain(
      "may now be empty",
    );
  });

  it("keeps the plain reset text and no checkbox for a sandbox without a pack", () => {
    renderComponent();
    choose("Reset");

    expect(
      screen.queryByLabelText(
        "Forget the demo pack instead of putting it back",
      ),
    ).toBeNull();
    expect(screen.getByText(/wipes and re-seeds all module data/)).toBeTruthy();
  });
});
