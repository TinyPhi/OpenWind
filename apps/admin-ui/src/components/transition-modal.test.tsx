import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "../i18n.js";
import { TransitionModal } from "./transition-modal.js";

afterEach(() => {
  cleanup();
});

const BASE_RECORD = { fields: {} };

describe("TransitionModal", () => {
  it("renders nothing when closed", () => {
    render(
      <TransitionModal
        open={false}
        record={BASE_RECORD}
        transition={{ requiresComment: false, requiresFields: [] }}
        toStateLabel="Resolved"
        allFields={[]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders the target state and an accessible dialog when open", () => {
    render(
      <TransitionModal
        open
        record={BASE_RECORD}
        transition={{ requiresComment: false, requiresFields: [] }}
        toStateLabel="Resolved"
        allFields={[]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByText("Move to Resolved")).toBeDefined();
  });

  it("keeps the line breaks of a long text the record already has", () => {
    render(
      <TransitionModal
        open
        record={{ fields: { summary: "line 1\nline 2" } }}
        transition={{ requiresComment: false, requiresFields: ["summary"] }}
        toStateLabel="Resolved"
        allFields={[
          {
            id: "f-1",
            name: "summary",
            label: "Summary",
            fieldType: "longtext",
            config: {},
          },
        ]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(document.querySelector("textarea")?.value).toBe("line 1\nline 2");
  });

  it("Confirm is disabled until a required comment is entered", () => {
    render(
      <TransitionModal
        open
        record={BASE_RECORD}
        transition={{ requiresComment: true, requiresFields: [] }}
        toStateLabel="Resolved"
        allFields={[]}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const confirmButton = screen.getByRole("button", { name: "Confirm" });
    expect(confirmButton).toHaveProperty("disabled", true);

    fireEvent.change(
      screen.getByPlaceholderText("Add a comment for this transition…"),
      { target: { value: "Looks good" } },
    );
    expect(confirmButton).toHaveProperty("disabled", false);
  });

  it("calls onConfirm with the comment and field updates", () => {
    const onConfirm = vi.fn();
    render(
      <TransitionModal
        open
        record={BASE_RECORD}
        transition={{ requiresComment: true, requiresFields: ["priority"] }}
        toStateLabel="Resolved"
        allFields={[
          {
            id: "f1",
            name: "priority",
            label: "Priority",
            fieldType: "text",
            config: {},
          },
        ]}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.change(
      screen.getByPlaceholderText("Add a comment for this transition…"),
      { target: { value: "Done" } },
    );
    fireEvent.change(screen.getByPlaceholderText("Enter priority…"), {
      target: { value: "high" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    expect(onConfirm).toHaveBeenCalledWith("Done", { priority: "high" });
  });

  it("calls onCancel when Cancel is clicked", () => {
    const onCancel = vi.fn();
    render(
      <TransitionModal
        open
        record={BASE_RECORD}
        transition={{ requiresComment: false, requiresFields: [] }}
        toStateLabel="Resolved"
        allFields={[]}
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  describe("with values the record already has", () => {
    function open(
      fieldType: string,
      value: unknown,
    ): { input: HTMLInputElement; confirm: HTMLElement; sent: () => unknown } {
      const onConfirm = vi.fn();
      render(
        <TransitionModal
          open
          record={{ fields: { due: value } }}
          transition={{ requiresComment: false, requiresFields: ["due"] }}
          toStateLabel="Resolved"
          allFields={[
            {
              id: "f1",
              name: "due",
              label: "Due",
              fieldType,
              config: { options: ["low", { label: "High", value: "high" }] },
            },
          ]}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />,
      );
      const input = document.querySelector<HTMLInputElement>(".tm-input");
      if (!input) throw new Error("no input");
      const confirm = screen.getByRole("button", { name: "Confirm" });
      return { input, confirm, sent: () => onConfirm.mock.calls[0] };
    }

    it.each([
      ["text", "Known", "Known"],
      ["number", 5, "5"],
      ["date", "2026-10-05", "2026-10-05"],
      ["enum", "high", "high"],
    ])(
      "shows a value of type %s and does not send it back",
      (type, value, shown) => {
        const { input, confirm, sent } = open(type, value);
        expect(input.value).toBe(shown);
        fireEvent.click(confirm);
        expect(sent()).toEqual(["", {}]);
      },
    );

    it.each([
      ["datetime", "2026-10-05T10:00:00.000Z"],
      ["currency", { amount: 5, currency: "INR" }],
      ["multi_enum", ["a", "b"]],
      ["enum", "retired"],
    ])("asks for a value of type %s its input cannot show", (type, value) => {
      const { input, confirm } = open(type, value);
      expect(input.value).toBe("");
      expect(confirm).toHaveProperty("disabled", true);
    });

    it("sends a changed value", () => {
      const { input, confirm, sent } = open("text", "Known");
      fireEvent.change(input, { target: { value: " New " } });
      fireEvent.click(confirm);
      expect(sent()).toEqual(["", { due: "New" }]);
    });

    it("does not let a value be cleared", () => {
      const { input, confirm, sent } = open("text", "Known");
      fireEvent.change(input, { target: { value: "  " } });
      expect(confirm).toHaveProperty("disabled", true);
      fireEvent.click(confirm);
      expect(sent()).toBeUndefined();
    });
  });
});
