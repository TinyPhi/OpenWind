import { z } from "zod";

// api_keys.id is a uuid column: a malformed id would fail the cast in Postgres (22P02) and surface as a 500.
export const ApiKeyIdParamSchema = z.object({ id: z.guid() });
