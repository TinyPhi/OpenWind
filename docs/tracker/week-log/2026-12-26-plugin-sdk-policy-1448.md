# 2026-12-26 — plugin SDK versioning and deprecation policy, proposed (#1448)

**Track:** 3B (plugin system). ADR-011 OQ-2, owner decision of 2026-12-23.

## Done

- `docs/plugin-sdk-policy.md`, status Proposed: what the public surface is (the exports of `@platform/plugin-sdk`, the manifest format, the permission
  strings, the slot names and page paths), what counts as a breaking change, how versions are numbered, and the deprecation period (at least 2 minor
  versions, the figure in #6) with how a deprecation is announced.
- Written from the code: `version-compat.ts` is the only versioning mechanism today, and the SDK is a private package at `0.0.1`.

## Not done

- The numbering rule (the surface changes only in a platform major release) and the pre-1.0 rule are proposals; the **Owner** marks in the document name them.
- The install-time warning for a deprecated field is described, not built; it comes with the first deprecation.
- ADR-011 OQ-2 and the item on #6 should point at the document once it is accepted; ADR files are the owner's to edit.
