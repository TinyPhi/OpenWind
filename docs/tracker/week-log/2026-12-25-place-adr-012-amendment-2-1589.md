## 2026-12-25 — ADR-012 Amendment 2 placed and accepted (#1589, #1590)

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1589-place-adr-012-amendment-2`

The reviewer (abmish) approved the integration contract's second-review fixes at `5fa19bf5` on PR #1484, which
met the draft's condition for placing it. A human applied the ADR edits; the agent prepared the text and did the
rest.

### Done

- **ADR-012:** Amendment 2 (decisions C1 to C8) appended as **Proposed**, dated 2026-12-25; the header's
  **Amended by** names it. The draft text was brought up to date before placing: the status line says what is
  built (`source_slug` #1489, slug transfer #1524, T20 #1567), the "Order" paragraph is in the past tense because
  T20 lifted the service-key `transition` gate, Consequences splits done from not started, and
  `SERVICE_VERB_NOT_YET_AVAILABLE` is out of the error-code list (it is no longer in the code).
- **ADR-012 Amendment 1:** the status line and the Consequences "Build work" bullet no longer call the service key
  unbuilt (#1588).
- **Review fixes on PR #1614:** the 2026-12-23 update in ADR-012's Deferred Decisions gets a dated note that
  Amendment 1 was accepted and built (G-1). The "Order" paragraph names the engine's run-time refusal of a marked
  transition into a terminal state (`SERVICE_NOT_PERMITTED_TERMINAL`) beside the route check (S-1).
- **ADR-010:** a dated note under Decision 3 says Amendment 2 lets a service key register one subscription and makes
  #1237 a prerequisite of the contract's event phase.
- **`docs/decisions/README.md`:** ADR-010's **Amended by** is `ADR-012 Amendment 2 (Proposed)`, ADR-012's is
  `Amendments 1, 2 (2 Proposed)`.
- **Specs:** `docs/specs/adr-012-amendment-2-draft.md` deleted and its row removed from `docs/specs/README.md`;
  `integration-contract.md` §D, Questions and T1 say the amendment is placed and T1 closes on acceptance.
- **Tracker:** the 3A row names the placement and the child issues.
- **Issues:** the pending work of #1505 is filed as #1589 to #1613, each linked to #1505.

- **abmish's review of `f834bb21`:** Consequences now lists setting `source_slug` as built (minting a key with a
  new inline service sets it, #1524); setting it on an existing service, and releasing it, are not started.
- **C2 lines from transition-outcomes (#1615):** the owner's Q-1 and Q-7 decisions are added to C2 with a dated
  note, since they were taken the day Amendment 2 was accepted. On a source-linked item an unlabelled transition
  into a terminal state is deciding (unless labelled `completed` or `cancelled`), and no transition into a
  terminal state is ever service-permitted. The contract's D9, R6, R17, V6 and STRIDE row match.
- **Accepted (#1590):** the owner accepted Amendment 2 as written the same day (approval is acceptance; decision
  comment on #1590). ADR-012's status line and header, the ADR-010 note and the two index cells say accepted, and
  the Owner decisions log has a 2026-12-25 row. The contract's T1 is done, and its Q-13 row and Questions preamble
  say so.

- **abmish's review of `224b235c`:** the contract's T3 row says setting the slug on a new inline service and
  transfer are built. The contract moves to `accepted` in the change that accepts Amendment 2, as the owner set on
  #1614 (#1591). The acceptance record (the #1590 decision and the Owner decisions row) covers the complete text,
  C2 included.

### Verification

- `pnpm check-adr-references`: OK, 30 ADRs, no dead references.
- prettier: clean on every changed file (checked with LF endings; the working copy is CRLF under `autocrlf`).

### Not done

- Nothing for #1589 to #1591.
