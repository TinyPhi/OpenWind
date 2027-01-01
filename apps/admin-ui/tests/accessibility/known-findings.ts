/**
 * Colour-contrast findings that are accepted for now, each with its reason (#1743). They need a design decision, not a
 * code fix. An entry covers exact pairs of text and background colour, so the same colour in a new combination still
 * fails. The check also fails on a pair nothing matches any more, so remove a pair when it is fixed.
 */
interface KnownFinding {
  reason: string;
  /** Text colour, then background colour, as axe reports them. */
  pairs: Array<[foreground: string, background: string]>;
}

const KNOWN_CONTRAST_FINDINGS: KnownFinding[] = [
  {
    reason:
      "Default accent colour: white on the teal, and teal text on white or a light tint, reach about 2.0 to 2.3:1. The accent is the product's look and the user can change it in Settings.",
    pairs: [
      ["#ffffff", "#22bfb2"],
      ["#22bfb2", "#ffffff"],
      ["#22bfb2", "#f9f7fe"],
      ["#22bfb2", "#efecfd"],
    ],
  },
  {
    reason:
      "Danger colour: the red for Sign out, Erase and overdue dates reaches about 2.7 to 3.7:1. It is also a button background, so one new value has to suit both uses.",
    pairs: [
      ["#eb4763", "#ffffff"],
      ["#eb4763", "#f5e9ed"],
      ["#eb4763", "#dbdfe6"],
      ["#eb4763", "#272c36"],
      ["#eb4763", "#372d39"],
      ["#eb4763", "#3b414f"],
    ],
  },
  {
    reason:
      "Due-soon amber: the due date on the dashboard reaches about 2.3:1 on white. It needs its own value for each theme.",
    pairs: [["#f2930d", "#ffffff"]],
  },
  {
    reason:
      "Workflow state colours: labels use the colour an admin picked for the state on a tint of the same colour, so any colour can be too light.",
    pairs: [
      ["#3b82f6", "#e7effe"],
      ["#3b82f6", "#dde7f9"],
      ["#3b82f6", "#2a374e"],
      ["#f59e0b", "#f6ebd9"],
    ],
  },
];

export const KNOWN_PAIRS = KNOWN_CONTRAST_FINDINGS.flatMap(({ pairs }) =>
  pairs.map(([foreground, background]) => `${foreground} on ${background}`),
);

/** Half-transparent backgrounds are rounded differently from place to place, by a step or so per channel. */
const ROUNDING = 2;

function sameColour(a: string, b: string): boolean {
  return [1, 3, 5].every(
    (at) =>
      Math.abs(
        parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16),
      ) <= ROUNDING,
  );
}

/** The listed pair these two colours belong to, if there is one. */
export function findKnownPair(
  foreground: string,
  background: string,
): string | undefined {
  return KNOWN_PAIRS.find((pair) => {
    const [knownForeground = "", knownBackground = ""] = pair.split(" on ");
    return (
      sameColour(foreground, knownForeground) &&
      sameColour(background, knownBackground)
    );
  });
}
