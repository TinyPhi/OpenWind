import type { KeyboardEvent } from "react";

/**
 * Lets a clickable card be opened from the keyboard too: it can be focused, and Enter opens it, like a link.
 * For a card that cannot be a real <a>, for example because it is draggable.
 */
export function cardLinkProps(open: () => void): {
  role: "link";
  tabIndex: 0;
  onClick: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
} {
  return {
    role: "link",
    tabIndex: 0,
    onClick: open,
    onKeyDown: (event) => {
      // Enter on a control inside the card belongs to that control.
      if (event.key === "Enter" && event.target === event.currentTarget) open();
    },
  };
}
