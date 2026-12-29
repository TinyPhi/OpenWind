import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "../i18n.js";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const NOTIFICATIONS = ["First", "Second"].map((title, i) => ({
  id: `n-${i + 1}`,
  type: "ticket.assigned",
  title,
  body: "",
  link: `/records/tickets/t-${i + 1}`,
  createdAt: "2026-01-01T00:00:00Z",
  read: false,
}));

const mockMarkRead = vi.fn<(id: string) => Promise<void>>();
const mockMarkAllRead = vi.fn<() => Promise<void>>();
vi.mock("../lib/notifications-client.js", () => ({
  listNotifications: () =>
    Promise.resolve({ data: NOTIFICATIONS, nextCursor: null }),
  subscribeToNotifications: () => () => undefined,
  markNotificationRead: (id: string) => mockMarkRead(id),
  markAllNotificationsRead: () => mockMarkAllRead(),
}));

const { NotificationBell } = await import("./notification-bell.js");

async function openBell(): Promise<HTMLElement> {
  render(
    <MemoryRouter>
      <NotificationBell />
      <Routes>
        <Route path="/" element={null} />
        <Route path="/records/tickets/:id" element={<p>Ticket page</p>} />
      </Routes>
    </MemoryRouter>,
  );
  const bell = screen.getByLabelText("Notifications");
  await waitFor(() => expect(bell.textContent).toBe("2"));
  fireEvent.click(bell);
  return bell;
}

describe("NotificationBell when marking as read fails", () => {
  beforeEach(() => {
    mockMarkRead.mockReset().mockRejectedValue(new Error("refused"));
    mockMarkAllRead.mockReset().mockRejectedValue(new Error("refused"));
  });

  afterEach(() => {
    cleanup();
  });

  it("still opens the ticket, and counts the notification as unread again", async () => {
    const bell = await openBell();
    fireEvent.click(screen.getByText("First"));

    expect(await screen.findByText("Ticket page")).toBeTruthy();
    expect(mockMarkRead).toHaveBeenCalledWith("n-1");
    await waitFor(() => expect(bell.textContent).toBe("2"));
  });

  it("puts all of them back to unread after a failed mark-all-read", async () => {
    const bell = await openBell();
    fireEvent.click(screen.getByText("Mark all as read"));

    expect(bell.textContent).toBe("");
    await waitFor(() => expect(bell.textContent).toBe("2"));
  });
});

describe("NotificationBell when marking as read works", () => {
  beforeEach(() => {
    mockMarkRead.mockReset().mockResolvedValue(undefined);
    mockMarkAllRead.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it("opens the ticket and keeps the notification read", async () => {
    const bell = await openBell();
    fireEvent.click(screen.getByText("First"));

    expect(await screen.findByText("Ticket page")).toBeTruthy();
    expect(bell.textContent).toBe("1");
  });
});
