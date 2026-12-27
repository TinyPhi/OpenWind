import "../i18n.js";
import type React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NextStepDialog } from "./next-step-dialog.js";
import type { NextStep } from "../lib/next-steps.js";

// The real editor uploads files over HTTP; here it is a plain input that reports the field it was given.
vi.mock("./field-input.js", () => ({
  FieldInput: ({
    field,
    onChange,
  }: {
    field: { name: string; fieldType: string };
    onChange: (v: unknown) => void;
  }) => (
    <input
      aria-label={`editor-${field.name}-${field.fieldType}`}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

afterEach(() => {
  cleanup();
});

// The dialog renders in a portal; the comment is its only textarea (the mocked editor is an input).
function commentBox(): HTMLTextAreaElement {
  const box = document.body.querySelector("textarea");
  if (!box) throw new Error("no comment box");
  return box;
}

const needsFileAndComment: NextStep = {
  transitionId: "t1",
  label: "Approve Legal",
  toState: "pending_final",
  status: "needs_input",
  blockedBy: [],
  requirements: [
    {
      kind: "field",
      name: "legal_review",
      label: "Legal review",
      fieldType: "file",
      satisfied: false,
    },
    { kind: "comment", satisfied: false },
  ],
};

function renderDialog(
  over: Partial<React.ComponentProps<typeof NextStepDialog>> = {},
): { onConfirm: ReturnType<typeof vi.fn>; onCancel: ReturnType<typeof vi.fn> } {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <NextStepDialog
      step={needsFileAndComment}
      fieldDefs={[]}
      moduleSlug="vendor"
      entityId="rec-1"
      busy={false}
      error={null}
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...over}
    />,
  );
  return { onConfirm, onCancel };
}

describe("NextStepDialog", () => {
  it("renders nothing while no step is chosen", () => {
    renderDialog({ step: null });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for the missing field with its own editor and for the comment", () => {
    renderDialog();
    expect(screen.getByLabelText("editor-legal_review-file")).toBeDefined();
    expect(screen.getByText("Comment (required)")).toBeDefined();
  });

  it("keeps confirm disabled until the field and the comment are supplied", () => {
    renderDialog();
    const confirm = screen.getByRole("button", {
      name: "Approve Legal",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("editor-legal_review-file"), {
      target: { value: "file-1" },
    });
    expect(confirm.disabled).toBe(true);

    fireEvent.change(commentBox(), {
      target: { value: "looks fine" },
    });
    expect(confirm.disabled).toBe(false);
  });

  it("hands back only the supplied fields and the trimmed comment on confirm", () => {
    const { onConfirm } = renderDialog();
    fireEvent.change(screen.getByLabelText("editor-legal_review-file"), {
      target: { value: "file-1" },
    });
    fireEvent.change(commentBox(), {
      target: { value: "  looks fine  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve Legal" }));
    expect(onConfirm).toHaveBeenCalledWith(
      { legal_review: "file-1" },
      "looks fine",
    );
  });

  it("says a file is waiting for its scan and does not allow confirming", () => {
    renderDialog({
      step: {
        ...needsFileAndComment,
        requirements: [
          {
            kind: "field",
            name: "legal_review",
            label: "Legal review",
            fieldType: "file",
            satisfied: false,
            waitingForScan: true,
          },
        ],
      },
    });
    expect(
      screen.getByText("Waiting for the file scan to finish."),
    ).toBeDefined();
    expect(screen.queryByLabelText("editor-legal_review-file")).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "Approve Legal",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("shows a failure from the last confirm inside the dialog", () => {
    renderDialog({ error: "Required fields are missing for this transition" });
    expect(screen.getByRole("alert").textContent).toContain(
      "Required fields are missing",
    );
  });

  it("asks only for the comment when no field is missing", () => {
    renderDialog({
      step: {
        ...needsFileAndComment,
        requirements: [{ kind: "comment", satisfied: false }],
      },
    });
    expect(screen.queryByLabelText("editor-legal_review-file")).toBeNull();
    expect(screen.getByText("Comment (required)")).toBeDefined();
  });

  it("starts empty when a different step is chosen, so an old comment cannot carry over", () => {
    const props = {
      fieldDefs: [],
      moduleSlug: "vendor",
      entityId: "rec-1",
      busy: false,
      error: null,
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    };
    const commentOnly = (id: string): NextStep => ({
      ...needsFileAndComment,
      transitionId: id,
      requirements: [{ kind: "comment", satisfied: false }],
    });
    const { rerender } = render(
      <NextStepDialog {...props} step={commentOnly("t1")} />,
    );
    fireEvent.change(commentBox(), { target: { value: "old note" } });
    expect(commentBox().value).toBe("old note");

    rerender(<NextStepDialog {...props} step={null} />);
    rerender(<NextStepDialog {...props} step={commentOnly("t2")} />);
    expect(commentBox().value).toBe("");
  });

  it("keeps what was typed when the same step comes back, for example after a scan wait", () => {
    const props = {
      fieldDefs: [],
      moduleSlug: "vendor",
      entityId: "rec-1",
      busy: false,
      error: null,
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    };
    const { rerender } = render(
      <NextStepDialog {...props} step={needsFileAndComment} />,
    );
    fireEvent.change(commentBox(), { target: { value: "keep me" } });
    rerender(
      <NextStepDialog
        {...props}
        step={{ ...needsFileAndComment }}
        error="still scanning"
      />,
    );
    expect(commentBox().value).toBe("keep me");
  });

  it("calls cancel from the cancel button", () => {
    const { onCancel } = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
