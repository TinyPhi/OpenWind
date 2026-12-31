/**
 * Serious colour-contrast findings that are accepted for now, each with its reason (#1743). They need a design
 * decision, not a code fix. The check fails on anything not listed here, and on an entry nothing matches any more,
 * so remove an entry when its colour is fixed.
 */
export interface ContrastFinding {
  target: string;
  foreground: string;
  background: string;
}

interface KnownFinding {
  name: string;
  reason: string;
  matches: (finding: ContrastFinding) => boolean;
}

const usesColour =
  (colour: string) =>
  ({ foreground, background }: ContrastFinding): boolean =>
    foreground === colour || background === colour;

const hasForeground =
  (...colours: string[]) =>
  ({ foreground }: ContrastFinding): boolean =>
    colours.includes(foreground);

export const KNOWN_CONTRAST_FINDINGS: KnownFinding[] = [
  {
    name: "default accent colour",
    reason:
      "White on the default teal, and teal text on white, reach about 2.0 to 2.3:1. The accent is the product's look and the user can change it in Settings.",
    matches: usesColour("#22bfb2"),
  },
  {
    name: "danger colour",
    reason:
      "The red for Sign out, Erase and overdue dates reaches about 2.7 to 3.7:1. It is also a button background, so one new value has to suit both uses.",
    matches: hasForeground("#eb4763"),
  },
  {
    name: "due-soon amber",
    reason:
      "The amber due date on the dashboard reaches about 2.3:1 on white. It needs its own value for each theme.",
    matches: hasForeground("#f2930d"),
  },
  {
    name: "workflow state colours",
    reason:
      "State labels use the colour an admin picked for the state on a tint of the same colour, so any colour can be too light.",
    matches: hasForeground("#3b82f6", "#f59e0b"),
  },
];
