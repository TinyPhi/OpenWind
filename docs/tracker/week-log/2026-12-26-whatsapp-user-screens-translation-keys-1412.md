# 2026-12-26 — user and consent WhatsApp screens use translation keys (#1412, part 2)

**Track:** none (follow-up of #1220, part of #1228). Refs #1412.

## Done

- The three remaining WhatsApp screens read their text from translation keys: the sign-in consent pop-up
  (`whatsappConsent.*`), and the user's own section with the summary picker (`whatsappAlerts.*`). The English on
  screen is the same as before.
- Sentences that were joined from parts are now one key per case, so a translation can change the word order.
- One sentence still takes a translated part: "Your summary comes {{schedule}}." and "Organisation default:
  {{schedule}}." share the same schedule phrases, so the English stays as it was ("Your summary comes off.").
- The new keys are in all 11 locale files. The 10 other languages hold the English text for now, as in part 1.
- What is sent and stored is unchanged: an answer to the pop-up still sends `agreed` and `policyVersion` only.
- New tests show the screens with marked texts and look for any text still written in the code.

## Not done

- #1412 stays open. The consent wording is legal text, so each translation needs a reviewer who reads that
  language. The translations themselves are not written.
- The policy text comes from the server in one language, and the stored consent does not say in which language the
  pop-up was shown. This matters once a second language can be chosen; it is not decided here.
- Error messages written by the API stay English.
