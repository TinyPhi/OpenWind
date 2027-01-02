import { describe, it, expect, afterEach, vi } from "vitest";
import "../i18n.js";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  act,
} from "@testing-library/react";
import type * as GlobalAlertDialogViewModule from "./global-alert-dialog-view.js";
import type { GlobalAlertDialogViewProps } from "./global-alert-dialog-view.js";

let shouldThrowView = false;
vi.mock("./global-alert-dialog-view.js", async () => {
  const actual = await vi.importActual<typeof GlobalAlertDialogViewModule>(
    "./global-alert-dialog-view.js",
  );
  return {
    GlobalAlertDialogView: (props: GlobalAlertDialogViewProps) => {
      if (shouldThrowView) throw new Error("Chunk load failed");
      return <actual.GlobalAlertDialogView {...props} />;
    },
  };
});

const { GlobalAlertDialog, showAlert, showConfirm } =
  await import("./global-alert-dialog.js");

afterEach(() => {
  shouldThrowView = false;
  vi.restoreAllMocks();
  cleanup();
});

describe("GlobalAlertDialog", () => {
  it("renders nothing until showAlert/showConfirm is called", () => {
    render(<GlobalAlertDialog />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("showAlert renders a single-button dialog with the message", async () => {
    render(<GlobalAlertDialog />);
    act(() => {
      showAlert("Something went wrong", "Error");
    });

    expect(await screen.findByRole("alertdialog")).toBeDefined();
    expect(screen.getByText("Error")).toBeDefined();
    expect(screen.getByText("Something went wrong")).toBeDefined();
    expect(screen.queryByText("Cancel")).toBeNull();
    expect(screen.getByText("OK")).toBeDefined();
  });

  it("uses a translated default title when the caller gives none (#1236)", async () => {
    render(<GlobalAlertDialog />);
    act(() => {
      showAlert("Heads up");
    });
    const alertDialog = await screen.findByRole("alertdialog");
    expect(alertDialog.textContent).toContain("Notice");
    expect(alertDialog.textContent).not.toMatch(/globalAlert\./);
    fireEvent.click(screen.getByText("OK"));

    act(() => {
      void showConfirm("Delete this?");
    });
    // One "Confirm" is the default title, the other is the button.
    expect(await screen.findAllByText("Confirm")).toHaveLength(2);
    expect(screen.getByRole("alertdialog").textContent).not.toMatch(
      /globalAlert\./,
    );
  });

  it("showAlert's dialog dismisses on OK", async () => {
    render(<GlobalAlertDialog />);
    act(() => {
      showAlert("Heads up");
    });
    fireEvent.click(await screen.findByText("OK"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("showConfirm resolves true when Confirm is clicked", async () => {
    render(<GlobalAlertDialog />);
    let pending!: Promise<boolean>;
    act(() => {
      pending = showConfirm("Delete this?", "Delete record");
    });

    expect(await screen.findByText("Delete record")).toBeDefined();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await expect(pending).resolves.toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("showConfirm resolves false when Cancel is clicked", async () => {
    render(<GlobalAlertDialog />);
    let pending!: Promise<boolean>;
    act(() => {
      pending = showConfirm("Delete this?", "Delete record");
    });

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await expect(pending).resolves.toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("queues a second request while the first is open", async () => {
    render(<GlobalAlertDialog />);
    act(() => {
      showAlert("First message");
      showAlert("Second message");
    });

    expect(await screen.findByText("First message")).toBeDefined();
    expect(screen.queryByText("Second message")).toBeNull();

    fireEvent.click(screen.getByText("OK"));
    expect(await screen.findByText("Second message")).toBeDefined();
  });

  it("falls back to window.confirm/alert on view error, settles showConfirm, and resets on next request", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const alertSpy = vi
      .spyOn(window, "alert")
      .mockImplementation(() => undefined);

    shouldThrowView = true;
    render(
      <div>
        <span>App still alive</span>
        <GlobalAlertDialog />
      </div>,
    );

    let confirmPromise!: Promise<boolean>;
    act(() => {
      confirmPromise = showConfirm("Proceed anyway?", "Confirm action");
    });

    await expect(confirmPromise).resolves.toBe(true);
    expect(confirmSpy).toHaveBeenCalledWith(
      "Confirm action\n\nProceed anyway?",
    );
    expect(screen.getByText("App still alive")).toBeDefined();

    act(() => {
      showAlert("Fallback alert", "Notice");
    });
    expect(alertSpy).toHaveBeenCalledWith("Notice\n\nFallback alert");

    // Next request resets the ErrorBoundary via key={current.id}.
    shouldThrowView = false;
    act(() => {
      showAlert("Recovered dialog");
    });
    expect(await screen.findByText("Recovered dialog")).toBeDefined();
    consoleError.mockRestore();
  });
});
