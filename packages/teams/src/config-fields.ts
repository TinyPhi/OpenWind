/**
 * The bounds the admin routes enforce on a team, a service and an on-call window's label, shared so
 * the demo-pack apply in apps/worker (which cannot import apps/api) writes rows under the same
 * rules. Trim runs before min so "   " is refused (#1300).
 */
import { z } from "zod";

export const CONFIG_NAME_MAX_LENGTH = 200;
export const CONFIG_DESCRIPTION_MAX_LENGTH = 2000;

export const ConfigNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(CONFIG_NAME_MAX_LENGTH);

export const ConfigDescriptionSchema = z
  .string()
  .trim()
  .max(CONFIG_DESCRIPTION_MAX_LENGTH);

export const TeamFieldsSchema = z.object({
  name: ConfigNameSchema,
  description: ConfigDescriptionSchema.optional(),
});

export const ServiceFieldsSchema = TeamFieldsSchema.extend({
  teamId: z.guid().optional(),
});

/** An on-call window's label is bounded like a name. */
export const OnCallLabelSchema = ConfigNameSchema;
