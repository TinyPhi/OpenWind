import "../i18n.js";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { BoardStepDialog } from "./board-step-dialog.js";
import type { NextStep, NextStepsAnswer } from "../lib/next-steps.js";

const fetchWithAuth = vi.fn();
vi.mock("../lib/api.js", () => ({
  API_URL: "/api",
  fetchWithAuth: (...args: unknown[]) => fetchWithAuth(...args) as unknown,
}));

vi.mock("./field-input.js", () => ({
  FieldInput: ({
    field,
    onChange,
  }: {
    field: { name: string };
    onChange: (v: unknown) => void;
  }) => (
    <input
      aria-label={`editor-${field.name}`}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

const requirement = {
  kind: "field" as const,
  name: "evidence",
  label: "Evidence",
  fieldType: "file",
  satisfied: false,
};

function answer(step: Partial<NextStep>): { data: NextStepsAnswer } {
  return {
    data: {
      state: { name: "draft", label: "Draft", isFinal: false },
      steps: [
        {
          transitionId: "t1",
          label: "Submit",
          toState: "review",
          status: "needs_input",
          requirements: [requirement],
          blockedBy: [],
          ...step,
        },
      ],
      waitingOn: null,
    },
  };
}

const onSaved = vi.fn();
const onTaken = vi.fn();
const onClose = vi.fn();
const onMessage = vi.fn();

function open(): ReturnType<typeof render> {
  return render(
    <BoardStepDialog
      recordId="r1"
      transitionId="t1"
      fieldDefs={[]}
      moduleSlug="vendor"
      onSaved={onSaved}
      onTaken={onTaken}
      onClose={onClose}
      onMessage={onMessage}
    />,
  );
}

function calls(): string[] {
  return fetchWithAuth.mock.calls.map((c) => {
    const [url, init] = c as [string, { method?: string } | undefined];
    return `${init?.method ?? "GET"} ${url}`;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("BoardStepDialog", () => {
  it("asks for the file, saves it, then takes the step", async () => {
    fetchWithAuth
      .mockResolvedValueOnce(answer({}))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(
        answer({
          status: "ready",
          requirements: [{ ...requirement, satisfied: true }],
        }),
      )
      .mockResolvedValueOnce({});
    open();
    fireEvent.change(await screen.findByLabelText("editor-evidence"), {
      target: { value: "file-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onTaken).toHaveBeenCalled());
    expect(onSaved).toHaveBeenCalledWith({ evidence: "file-1" });
    expect(calls()).toEqual([
      "GET /api/entities/r1/next-steps",
      "PATCH /api/entities/r1",
      "GET /api/entities/r1/next-steps",
      "POST /api/entities/r1/transitions",
    ]);
  });

  it("does not take the step while the file is still being scanned", async () => {
    fetchWithAuth
      .mockResolvedValueOnce(answer({}))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(
        answer({
          requirements: [{ ...requirement, waitingForScan: true }],
        }),
      );
    open();
    fireEvent.change(await screen.findByLabelText("editor-evidence"), {
      target: { value: "file-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      await screen.findByText("Waiting for the file scan to finish."),
    ).toBeTruthy();
    expect(onTaken).not.toHaveBeenCalled();
    expect(calls().some((c) => c.startsWith("POST"))).toBe(false);
  });

  it("takes a step that is already ready without asking anything", async () => {
    fetchWithAuth
      .mockResolvedValueOnce(answer({ status: "ready", requirements: [] }))
      .mockResolvedValueOnce({});
    open();
    await waitFor(() => expect(onTaken).toHaveBeenCalled());
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("says why a blocked step cannot be taken, and closes", async () => {
    fetchWithAuth.mockResolvedValueOnce(
      answer({ status: "blocked", blockedBy: [{ code: "CREATOR_RULE" }] }),
    );
    open();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onMessage).toHaveBeenCalledWith(
      "You created this record, so someone else has to do this.",
    );
  });

  it("says the fields were saved when the step then fails", async () => {
    fetchWithAuth
      .mockResolvedValueOnce(answer({}))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(
        answer({
          status: "ready",
          requirements: [{ ...requirement, satisfied: true }],
        }),
      )
      .mockRejectedValueOnce(new Error("locked"));
    open();
    fireEvent.change(await screen.findByLabelText("editor-evidence"), {
      target: { value: "file-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      await screen.findByText(
        "Your changes were saved, but the step was not taken. locked",
      ),
    ).toBeTruthy();
    expect(onTaken).not.toHaveBeenCalled();
  });
});
