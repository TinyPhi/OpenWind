import { randomUUID } from "node:crypto";
import { Queue } from "@platform/telemetry";
import Redis from "ioredis";
import { env } from "@platform/config";

const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

export interface EventSubscriptionQueueJobData {
  tenantId: string;
  deliveryRowId: string;
  subscriptionId: string;
  deliveryId: string;
}

export const eventSubscriptionQueue = new Queue<EventSubscriptionQueueJobData>(
  "event-subscription",
  {
    connection,
    defaultJobOptions: {
      attempts: 12,
      backoff: { type: "exponential", delay: 45_000 },
      removeOnComplete: true,
      removeOnFail: { age: 604_800 },
    },
  },
);

export async function enqueueEventSubscriptionDelivery(
  data: EventSubscriptionQueueJobData,
  opts?: { requeue?: boolean },
): Promise<void> {
  await eventSubscriptionQueue.add("event-subscription", data, {
    jobId: opts?.requeue
      ? `${data.deliveryRowId}-${randomUUID()}`
      : data.deliveryRowId,
    removeOnComplete: true,
  });
}
