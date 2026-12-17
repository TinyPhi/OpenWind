/**
 * One Queue instance per process for enqueuing — the worker holds the Worker
 * (apps/worker/src/sandbox-provisioning-worker.ts), matching the same split as
 * apps/api/src/lib/tenant-lifecycle.ts's tenantPurgeQueue.
 */
import { Queue } from "@platform/telemetry";
import { connection } from "./redis.js";

export interface SandboxProvisioningJobPayload {
  orgName: string;
  trialDays: number;
  /** false starts the sandbox without the core modules (#1365); the worker's copy of this type documents it. */
  installCoreModules: boolean;
  /** The demo pack to apply once the sandbox exists (ADR-022 Amendment 1, #1261): an id from the host's packs, or absent. */
  pack?: string;
  requestedBy: string;
}

export const sandboxProvisioningQueue =
  new Queue<SandboxProvisioningJobPayload>("sandbox-provisioning", {
    connection,
    defaultJobOptions: { attempts: 1 },
  });
