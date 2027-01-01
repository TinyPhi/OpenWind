import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../i18n.js";
import { TransitionPanel, toCanvasSaveDraft } from "./workflow-canvas.js";

describe("TransitionPanel accessibility", () => {
  afterEach(cleanup);

  it("exposes the slide-in editor as a labelled region with labelled fields", () => {
    render(
      <TransitionPanel
        data={{
          mode: "new",
          fromState: "open",
          toState: "closed",
          label: "",
          allowedRoles: "",
          requiresComment: false,
          outcome: "",
        }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("region", { name: "New Transition" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Label" })).toBeTruthy();
    expect(
      screen.getByRole("textbox", {
        name: "Allowed roles (comma-separated)",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Outcome" })).toBeTruthy();
  });

  it("omits servicePermitted from canvas save payloads so R6 auto-clear can run", () => {
    const inputWithExtraFlag = [
      {
        id: "t-1",
        fromState: "open",
        toState: "review",
        label: "Approve",
        allowedRoles: ["admin"],
        requiresComment: false,
        requiresFields: [],
        outcome: "approved" as const,
        servicePermitted: true,
      },
    ];
    const draft = toCanvasSaveDraft([], inputWithExtraFlag);
    expect(draft.transitions).toHaveLength(1);
    expect("servicePermitted" in (draft.transitions[0] ?? {})).toBe(false);
    expect(draft.transitions[0]?.outcome).toBe("approved");
  });
});
