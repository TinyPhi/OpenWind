const UNIT_MS: Record<string, number> = {
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
};

/** "-14d" -> -1209600000. Callers validate the shape with OffsetSchema first. */
export function offsetMs(offset: string): number {
  const match = /^([+-])(\d+)([mhdw])$/.exec(offset);
  if (!match) throw new Error(`invalid offset: ${offset}`);
  const sign = match[1] === "-" ? -1 : 1;
  // Groups 2 and 3 exist whenever the pattern matched; UNIT_MS covers every [mhdw].
  return sign * Number(match[2]) * (UNIT_MS[match[3] as string] as number);
}

export function applyOffset(base: Date, offset: string): Date {
  return new Date(base.getTime() + offsetMs(offset));
}
