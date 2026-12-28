import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

const SETUP = readFileSync(
  resolve(import.meta.dirname, "..", "..", "setup.sh"),
  "utf8",
);

// Read as text: running setup.sh would start containers.
describe("setup.sh: the stale Zitadel volume", () => {
  it("looks only for this checkout's own volume", () => {
    const names = [...SETUP.matchAll(/docker volume inspect (\S+)/g)];
    assert.deepEqual(
      names.map((m) => m[1]),
      ['"$ZITA_DB_VOLUME"'],
    );
    assert.match(
      SETUP,
      /^ {2}ZITA_DB_VOLUME="\$\{ZITA_PROJECT_NAME\}_zitadel_db_data"\r?$/m,
    );
  });

  it("stops and explains instead of deleting it, because it holds every Zitadel user", () => {
    assert.match(
      SETUP,
      /if docker volume inspect "\$ZITA_DB_VOLUME"[^\n]*\n\s*fail "/,
    );
    // The one mention is the command printed for the user.
    const removals = SETUP.split(/\r?\n/).filter((l) =>
      /docker volume (?:rm|prune)|down .*-v/.test(l),
    );
    assert.deepEqual(
      removals.map((l) => l.trim()),
      ['docker volume rm $ZITA_DB_VOLUME"'],
    );
  });

  it("defines the message helpers before the first use", () => {
    for (const helper of ["banner", "ok", "info", "fail"]) {
      const defined = SETUP.search(new RegExp(`^${helper}\\(\\)`, "m"));
      const used = SETUP.search(
        new RegExp(`(^\\s*|\\|\\| |&& |; )${helper} ["$]`, "m"),
      );
      assert.ok(defined >= 0 && used >= 0, helper);
      assert.ok(defined < used, `${helper} is used before it is defined`);
    }
  });

  it("saves the new key before it starts Zitadel, so a run that fails there can be repeated", () => {
    const saved = SETUP.search(/^\s*printf '\\nZITADEL_MASTERKEY=/m);
    const started = SETUP.search(/^docker compose up -d/m);
    assert.ok(saved >= 0 && started >= 0);
    assert.ok(saved < started);
  });

  it("looks for .env.local in the checkout, not where the caller stands, before deciding", () => {
    const enters = SETUP.search(/^cd "\$OW_DIR"\r?$/m);
    assert.ok(enters >= 0);
    assert.ok(enters < SETUP.indexOf(".env.local"));
  });
});
