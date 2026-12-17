/**
 * Identity cleanup after a tenant purge (#1265).
 *
 *   pnpm identity:outstanding
 *   pnpm identity:delete-org --tenant <uuid> --org <zitadel org id> --operator <e-mail or handle>
 *
 * `--org` is the confirmation: type the organisation id the list shows for that tenant. `--operator`
 * names who is doing it, for the audit row (required). The command deletes the organisation in
 * Zitadel, which is irreversible, and runs only for a purged tenant. If the audit row cannot be
 * written after the organisation is gone, it says so and exits 1 so it can be recorded by hand.
 * Needs the same Zitadel provisioning credential the sandbox delete uses.
 *
 * The work is in run.ts, which returns the exit code; this file only passes it to process.exit.
 */
import { runIdentityCli } from "./run.js";

// The command's normal output goes to stdout; the lint rule reserves console for warn and error.
runIdentityCli(process.argv.slice(2), {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => console.error(line),
})
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
