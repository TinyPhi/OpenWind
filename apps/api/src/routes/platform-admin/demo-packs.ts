import { requirePlatformAdmin } from "@platform/auth";
import { listDemoPacks } from "../../lib/demo-packs.js";
import { platformAdminFactory } from "./factory.js";

/**
 * ADR-022 Amendment 1 (#1261): the demo packs installed on this host, for the pack picker in the create-sandbox
 * dialog. Names, versions and the modules a pack needs, read from each pack's manifest; nothing else of a pack
 * (its data, its personas, its demo script) leaves the host through this route. An empty list is a host with no
 * packs mounted, which is how a production deployment looks.
 */
export const demoPacksHandler = platformAdminFactory.createHandlers(
  requirePlatformAdmin(),
  async (c) => c.json({ data: await listDemoPacks() }),
);
