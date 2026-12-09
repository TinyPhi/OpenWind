/**
 * The fields of a schedule rule the create route validates apart from its template and the ids it
 * resolves, shared so the demo-pack apply in apps/worker (which cannot import apps/api) writes rules
 * under the same bounds and defaults (#1300). The cron floor and the cross-tenant references are the
 * functions beside it in this package: assertMinFireInterval and validateScheduleRuleRefs.
 */
import { z } from "zod";

export const ScheduleRuleFieldsSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  cronExpr: z.string().min(1),
  timezone: z.string().min(1).default("UTC"),
  catchUp: z.boolean().default(false),
});
