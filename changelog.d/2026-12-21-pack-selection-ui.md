## [Unreleased — the dashboard can create a sandbox with a demo pack, shows it, and its Reset says what it will do (#1261, UI)]

### Added

- **A demo pack picker in the New sandbox dialog.** When the server has packs, a "Demo pack" list appears (None first, then each pack with its version). Choosing a pack sets and locks the "Include the standard business modules" box to what the pack needs (a pack that brings its own configuration unticks it; one that lists required modules ticks it and names them), so the admin cannot build a request the API refuses, and sends the pack id. A server with no packs (production has no packs mount), or a failed lookup, shows no picker and the form is exactly as before.
- **The pack on the list and in the detail panel**, with its version, for a sandbox that has one.
- **Reset says what it will do.** For a sandbox with a pack, the confirmation says the pack will be loaded again and offers "Forget the demo pack instead of putting it back", which sends `{"pack": null}` (the way out when the pack is no longer installed on the server). Other sandboxes see the same dialog and the same request as before. The choice survives the one-time-code prompt that a reset can ask for (a dialog closing used to clear it before the retry).
- **A failed reset on a pack sandbox says what to do.** The reset can fail after the wipe, which leaves the sandbox empty, so the alert adds "The sandbox may now be empty. Run the reset again, and check that the pack is still installed on the server." (not for "already in progress", where nothing was wiped).
- Strings in all 11 locale files (English values in the non-English stubs, as for the other recent additions).

### Not in this change

- The **handover persona label** (T10): the one-time credentials list still shows the `admin` and `user` role of each seeded account. Showing the pack's persona names there needs the worker to write them to the handover store after the pack applies, which is a backend change of its own.
- **Not checked in a browser.** I could not sign in as the operator to see the screens; the behaviour is covered by component tests only.
