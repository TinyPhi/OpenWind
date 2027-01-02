import "../i18n.js";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NextSteps } from "./next-steps.js";
import type { NextStep, NextStepsAnswer } from "../lib/next-steps.js";

afterEach(() => {
  cleanup();
});

function step(over: Partial<NextStep>): NextStep {
  return {
    transitionId: "t1",
    label: "Approve",
    toState: "approved",
    status: "ready",
    requirements: [],
    blockedBy: [],
    ...over,
  };
}

function answer(over: Partial<NextStepsAnswer>): NextStepsAnswer {
  return {
    state: { name: "review", label: "Review", isFinal: false },
    steps: [],
    waitingOn: null,
    ...over,
  };
}

const base = {
  loading: false,
  error: false,
  onRetry: vi.fn(),
  onChoose: vi.fn(),
};

describe("NextSteps", () => {
  it("shows a placeholder while the first answer loads", () => {
    render(<NextSteps {...base} answer={null} loading />);
    expect(screen.getByText("Loading actions…")).toBeDefined();
  });

  it("says it could not load and offers a retry when the request failed", () => {
    const onRetry = vi.fn();
    render(<NextSteps {...base} answer={null} error onRetry={onRetry} />);
    expect(
      screen.getByText("Couldn't load the actions for this record."),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows a ready step as a button that chooses it", () => {
    const onChoose = vi.fn();
    const ready = step({});
    render(
      <NextSteps
        {...base}
        answer={answer({ steps: [ready] })}
        onChoose={onChoose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onChoose).toHaveBeenCalledWith(ready);
  });

  it("says what a step needs, naming each missing field and the comment", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({
          steps: [
            step({
              status: "needs_input",
              requirements: [
                {
                  kind: "field",
                  name: "contract",
                  label: "Signed contract",
                  satisfied: false,
                },
                { kind: "comment", satisfied: false },
              ],
            }),
          ],
        })}
      />,
    );
    expect(screen.getByText("Needs: Signed contract, a comment")).toBeDefined();
  });

  it("says a file is waiting for its scan instead of calling it missing", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({
          steps: [
            step({
              status: "needs_input",
              requirements: [
                {
                  kind: "field",
                  name: "contract",
                  label: "Signed contract",
                  satisfied: false,
                  waitingForScan: true,
                },
              ],
            }),
          ],
        })}
      />,
    );
    expect(
      screen.getByText("Waiting for the file scan to finish."),
    ).toBeDefined();
  });

  it("disables a blocked step and gives its reason as text", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({
          steps: [
            step({
              status: "blocked",
              blockedBy: [{ code: "CREATOR_RULE" }],
            }),
          ],
        })}
      />,
    );
    const button = screen.getByRole("button", { name: "Approve" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(
      screen.getByText(
        "You created this record, so someone else has to do this.",
      ),
    ).toBeDefined();
  });

  it("reads a reason code it does not know as a generic block", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({
          steps: [
            step({ status: "blocked", blockedBy: [{ code: "SOMETHING_NEW" }] }),
          ],
        })}
      />,
    );
    expect(
      screen.getByText("This step isn't available right now."),
    ).toBeDefined();
  });

  it("says who the record is waiting on when the caller has no step", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({
          waitingOn: {
            roles: null,
            anyone: false,
            assignee: null,
            someoneElse: true,
          },
        })}
      />,
    );
    expect(
      screen.getByText("There is nothing you can do on this record right now."),
    ).toBeDefined();
    expect(screen.getByText("Waiting on someone else.")).toBeDefined();
  });

  it("names the roles the record waits on for a caller who can act", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({
          steps: [step({})],
          waitingOn: {
            roles: ["finance", "legal"],
            anyone: false,
            assignee: null,
            someoneElse: true,
          },
        })}
      />,
    );
    expect(screen.getByText("Waiting on finance, legal.")).toBeDefined();
  });

  it("says a final record is complete", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({
          state: { name: "done", label: "Done", isFinal: true },
        })}
      />,
    );
    expect(
      screen.getByText("This record is complete. Nothing more to do."),
    ).toBeDefined();
  });

  it("shows what changed after a refused step", () => {
    render(
      <NextSteps
        {...base}
        answer={answer({ steps: [step({})] })}
        notice="This record changed while you were looking. The actions below are up to date."
      />,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "This record changed",
    );
  });

  it("disables every step while one is being taken", () => {
    render(<NextSteps {...base} answer={answer({ steps: [step({})] })} busy />);
    expect(
      (screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("does not highlight or add a checkmark to a terminal rejected step", () => {
    const onChoose = vi.fn();
    const approveStep = step({
      transitionId: "t-approve",
      label: "Approve",
      toState: "approved",
      status: "ready",
    });
    const rejectStep = step({
      transitionId: "t-reject",
      label: "Reject",
      toState: "rejected",
      status: "needs_input",
      requirements: [{ kind: "comment", satisfied: false }],
    });
    render(
      <NextSteps
        {...base}
        answer={answer({ steps: [approveStep, rejectStep] })}
        onChoose={onChoose}
      />,
    );

    const approveBtn = screen.getByRole("button", { name: "Approve" });
    const rejectBtn = screen.getByRole("button", { name: "Reject" });
    expect(approveBtn.className).not.toContain("ns-mark-done-btn");
    expect(rejectBtn.className).not.toContain("ns-mark-done-btn");
    expect(rejectBtn.querySelector("svg")).toBeNull();
    expect(approveBtn.querySelector("svg")).toBeNull();
    expect(screen.getByText("Needs: a comment")).toBeDefined();

    fireEvent.click(rejectBtn);
    expect(onChoose).toHaveBeenCalledWith(rejectStep);
  });
});
