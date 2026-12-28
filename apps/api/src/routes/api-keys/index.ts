import { Hono } from "hono";
import type { AuthContext } from "@platform/auth";
import { createApiKeyHandler } from "./create.js";
import { listApiKeysHandler } from "./list.js";
import { deleteApiKeyHandler } from "./delete.js";
import { updateApiKeyHandler } from "./update.js";
import { rotateApiKeyHandler } from "./rotate.js";
import { emergencyRotateApiKeyHandler } from "./emergency-rotate.js";
import {
  listRegisteredServicesHandler,
  updateRegisteredServiceHandler,
  transferRegisteredServiceSlugHandler,
  releaseRegisteredServiceSlugHandler,
} from "./registered-services.js";

const router = new Hono<{ Variables: { auth: AuthContext } }>();

router.get("/services", ...listRegisteredServicesHandler);
router.patch("/services/:id", ...updateRegisteredServiceHandler);
router.post(
  "/services/:id/transfer-slug",
  ...transferRegisteredServiceSlugHandler,
);
router.post(
  "/services/:id/release-slug",
  ...releaseRegisteredServiceSlugHandler,
);
router.post("/", ...createApiKeyHandler);
router.get("/", ...listApiKeysHandler);
router.patch("/:id", ...updateApiKeyHandler);
router.delete("/:id", ...deleteApiKeyHandler);
router.post("/:id/rotate", ...rotateApiKeyHandler);
router.post("/:id/emergency-rotate", ...emergencyRotateApiKeyHandler);

export { router as apiKeysRouter };
