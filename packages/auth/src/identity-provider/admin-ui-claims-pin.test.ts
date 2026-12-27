import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ROLES_CLAIM } from "../claims.js";

/**
 * The browser sign-in is outside the provider interface (ADR-032), but it reads the roles claim by name,
 * so it must keep agreeing with the server's mapping. The file is read as text: the admin UI cannot
 * import this server package.
 */
describe("the admin UI's roles claim agrees with the server mapping", () => {
  it("names the same claim", () => {
    const source = readFileSync(
      new URL(
        "../../../../apps/admin-ui/src/lib/identity-claims.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(/export const ROLES_CLAIM = "([^"]+)"/.exec(source)?.[1]).toBe(
      ROLES_CLAIM,
    );
  });
});
