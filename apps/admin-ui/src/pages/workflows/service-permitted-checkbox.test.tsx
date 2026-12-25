import "../../i18n.js";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ServicePermittedCheckbox } from "./detail.js";

afterEach(() => {
  cleanup();
});

function box(): HTMLInputElement {
  // getByRole returns HTMLElement; the role "checkbox" here is always an <input type="checkbox">.
  return screen.getByRole("checkbox") as HTMLInputElement;
}

describe("ServicePermittedCheckbox", () => {
  it("is off by default and reports a change when ticked", () => {
    const onChange = vi.fn();
    render(
      <ServicePermittedCheckbox
        checked={false}
        targetIsTerminal={false}
        onChange={onChange}
      />,
    );
    expect(screen.getByText("Services may make this transition")).toBeDefined();
    expect(box().checked).toBe(false);
    expect(box().disabled).toBe(false);
    fireEvent.click(box());
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("is disabled and shown off when the transition leads into a final step", () => {
    render(
      <ServicePermittedCheckbox checked targetIsTerminal onChange={vi.fn()} />,
    );
    expect(box().disabled).toBe(true);
    expect(box().checked).toBe(false);
    expect(
      screen.getByText(/this transition leads into a final step/),
    ).toBeDefined();
  });
});
