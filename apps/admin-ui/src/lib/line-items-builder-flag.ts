/**
 * Whether the entity-type page offers the line-items field type and its builder (docs/specs/line-items-field.md T8).
 *
 * It is flipped together with the engine's `LINE_ITEMS_FIELD_ENABLED` (packages/entity-engine/src/line-items-wiring.ts),
 * which refuses to create the field type while it is false, and `line-items-builder-flag.test.ts` fails if the two
 * disagree. The flip is the last step of the line-items work, after the record forms (T9) and the phone audit (T11),
 * so no admin can define a table that nobody can fill in.
 */
// Typed boolean, not the literal, so the code behind it is not reported as unreachable.
export const LINE_ITEMS_BUILDER_ENABLED: boolean = false;
