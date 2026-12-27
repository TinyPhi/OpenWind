import { act } from "@testing-library/react";
import { i18n } from "../i18n.js";
import en from "../locales/en/common.json";

/** The same texts, each wrapped in brackets, so a text still written in the code stands out. */
function bracketed(texts: object): object {
  return Object.fromEntries(
    Object.entries(texts).map(([key, text]) => [
      key,
      typeof text === "string" ? `[${text}]` : bracketed(text as object),
    ]),
  );
}

/** Switches the app to a "language" that is the English text in brackets. */
export async function switchToBracketedLanguage(): Promise<void> {
  i18n.addResourceBundle("de", "common", {
    whatsappAlerts: bracketed(en.whatsappAlerts),
    whatsappConsent: bracketed(en.whatsappConsent),
  });
  await act(async () => {
    await i18n.changeLanguage("de");
  });
}

export async function restoreEnglish(): Promise<void> {
  await i18n.changeLanguage("en");
  i18n.removeResourceBundle("de", "common");
}

/** What is left of a text once every (also nested) bracketed part is taken out. */
function outsideBrackets(text: string): string {
  let rest = text;
  for (;;) {
    const next = rest.replace(/\[[^[\]]*\]/g, "");
    if (next === rest) return rest;
    rest = next;
  }
}

/**
 * Every text on the page a person reads or hears that does not come from the
 * translations. `data` lists texts that are data (the policy, a date), which
 * no translation file holds.
 */
export function untranslated(data: readonly string[] = []): string[] {
  const root = document.body;
  const found: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) found.push(walker.currentNode.textContent ?? "");
  for (const el of root.querySelectorAll("*")) {
    for (const name of ["aria-label", "placeholder", "title", "alt"]) {
      const value = el.getAttribute(name);
      if (value) found.push(value);
    }
  }
  return found.filter(
    (text) => !data.includes(text) && /\p{L}/u.test(outsideBrackets(text)),
  );
}
