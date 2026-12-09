/**
 * Shared by the API Keys page tests (#1311, #1209 S2: it was copied into three files).
 *
 * A key that stays active whatever day the suite runs: a fixed date here stopped the suite passing
 * when it went by.
 */
export const FAR_FUTURE = new Date(
  Date.now() + 2 * 365 * 24 * 60 * 60 * 1000,
).toISOString();
