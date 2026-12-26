## 2026-12-26 — the admin is warned when a new WhatsApp key may stop alerts (#1407, the minimum)

**Session type:** Bug fix
**PR:** the one that says "Refs #1407"
**Branch:** `fix/PLAT-1407-tell-admin-key-changed`

### Done

- Saving a WhatsApp key while users have WhatsApp on now answers with how many (`consentsBeforeKey`), and the
  form in Settings → Notifications shows a warning beside "Saved.". It is a count only, never a number or a user id.
- Consents outlive removed credentials, so the count also covers removing the credentials and adding them again.
- It counts users who agreed to the current policy version. The sign-in pop-up asks the others again, and agreeing
  there opts them in with the new key.

### Good to know

- The server cannot tell whether a key is for the same NMS project, so the warning says "if". Saving a new key for
  the same project shows it too.
- Turning alerts off and on again does fix it for a user: turning on opts the number in with the key saved now.
  Turning on while alerts are already on does not, because nothing changes and no opt-in is sent.
- That only works while WhatsApp is on for the organisation. Removing or adding credentials switches it off, and a
  user who turns alerts off then cannot turn them on again until an admin switches it on. The warning says so.
- The count is of stored consents, so it can include someone who has since lost access to the organisation; the
  worker does not send to them.

### Not done

- #1407 stays open for the owner's choice: opt the consenting users in again at the new project, or ask them again.
  No consent is switched off or changed here.
