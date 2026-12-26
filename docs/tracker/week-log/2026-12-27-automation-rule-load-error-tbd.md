## 2026-12-27 — an automation rule that cannot be loaded is not opened as an empty form

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-automation-rule-load-error`

### Done

- When loading a rule for editing failed, the wizard opened empty under the title "Edit Automation Rule". The error was
  kept for the last step only. Someone who filled it in and saved would have replaced the real rule's trigger,
  conditions and actions.
- The page now shows "Failed to load rule" and a Back button instead of the wizard. Both texts existed already.

### Not done

- An address whose id is not a UUID still opens the wizard for a new rule, as before; it cannot overwrite anything.
