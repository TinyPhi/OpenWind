# 2026-12-26 — admin WhatsApp settings use translation keys (#1412, part 1)

**Track:** none (follow-up of #1220, part of #1228).

## Done

- The three admin places in Settings → Notifications read their text from `whatsappSettings.*`: the
  organisation switch, the provider form (`whatsapp-credentials-form.tsx`) and the ticket-name option
  (`whatsapp-ticket-name-setting.tsx`). The English on screen is the same as before.
- The new keys are in all 11 locale files. The 10 other languages hold the English text for now: only
  English can be chosen in the app (#1110), and `locale-completeness.test.ts` needs the keys in every file.
- New tests show the screens with marked texts: the provider form is scanned for any text still written in the
  code, and the two switch rows are checked text by text. The form's two fallback error messages (used only when
  something other than an `Error` is thrown) are not tested.

## Not done

- #1412 stays open for the user screens: `whatsapp-alerts-section.tsx`, `whatsapp-consent-gate.tsx` and
  `whatsapp-summary-schedule.tsx`. The consent wording is legal text, so each translation needs a reviewer who
  reads that language.
- The translations themselves for the 10 other languages.
