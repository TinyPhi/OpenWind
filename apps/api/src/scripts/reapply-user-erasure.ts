/**
 * One-off backfill for #1715. Dry run by default:
 *
 *   node dist/scripts/reapply-user-erasure.js [--tenant <uuid>] [--apply]
 */
import { parseArgs } from "node:util";
import { z } from "zod";
import { logger } from "@platform/logger";
import { reapplyPastErasures } from "../services/reapply-erasure.js";

const ArgsSchema = z.object({
  apply: z.boolean().default(false),
  tenant: z.string().uuid().optional(),
});

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { apply: { type: "boolean" }, tenant: { type: "string" } },
  });
  const args = ArgsSchema.parse(values);
  const reports = await reapplyPastErasures({
    apply: args.apply,
    ...(args.tenant ? { tenantId: args.tenant } : {}),
  });
  process.stdout.write(
    `${JSON.stringify({ applied: args.apply, tenants: reports }, null, 2)}\n`,
  );
  if (reports.some((r) => r.failed.length > 0)) process.exitCode = 1;
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((err: unknown) => {
    logger.error({ err }, "Re-applying past erasures failed");
    process.exit(1);
  });
