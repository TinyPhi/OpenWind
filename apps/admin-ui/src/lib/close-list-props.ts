import type { FocusEvent, KeyboardEvent, RefObject } from "react";

/**
 * Closes an open list for keyboard users: when the focus moves on to something else, and on Escape,
 * which also puts the focus back on the button that opened the list.
 * For the element that holds both that button and the list.
 */
export function closeListProps(
  open: boolean,
  close: () => void,
  triggerRef: RefObject<HTMLElement | null>,
): {
  onBlur: (event: FocusEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
} {
  return {
    onBlur: (event) => {
      // Without a next element the window lost the focus or the mouse was used; useOutsideClick covers the mouse.
      const next = event.relatedTarget;
      if (open && next && !event.currentTarget.contains(next)) close();
    },
    onKeyDown: (event) => {
      if (!open || event.key !== "Escape") return;
      event.stopPropagation();
      close();
      triggerRef.current?.focus();
    },
  };
}
