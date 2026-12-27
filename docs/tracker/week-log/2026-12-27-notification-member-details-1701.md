# 2026-12-27 — notification text and the member details setting (#1701)

Follow-up of #1687. The notification worker put the actor's stored name, which can be an address, into the
notification text. It now replaces such a name when the organisation hides members' details.

- One notification row is shared by its recipients, so the replacement applies to all of them.
- Notifications written before the change keep their text.
- A history event with no actor and an address as its name now reads "A member".
- The admin guide now says what the setting covers and what it does not.
