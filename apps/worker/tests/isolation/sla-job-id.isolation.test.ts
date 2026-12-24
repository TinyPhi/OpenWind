/**
 * #1485 (PR #1486 review G-2): the SLA job id against a real BullMQ queue.
 *
 * The scheduler's unit test replaces the queue, which is why it once asserted the id `sla:<id>`
 * that BullMQ refuses ("Custom Id cannot contain :"). This test adds jobs to a real queue on a
 * throwaway name, with the options the scheduler passes, so a later change to BullMQ's rules for a
 * job id fails here and not in production.
 *
 * Real Redis and real BullMQ; no mocks.
 *
 * It sits in tests/isolation/ because that is the folder CI runs against a real Redis, not because
 * it checks tenant isolation: it checks BullMQ's rule for a job id. Do not move it into the unit
 * suite, where the queue would have to be replaced again.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Queue } from "bullmq";
import Redis from "ioredis";
import { env } from "@platform/config";
import { slaJobId, type SlaJobData } from "../../src/sla-scheduler.js";

const QUEUE = `sla-job-id-test-${Date.now()}`;

let connection: Redis;
let queue: Queue;

function breachData(outboxEventId: string): SlaJobData {
  return {
    outboxEventId,
    tenantId: "t-1",
    instanceId: "i-1",
    workflowId: "w-1",
    stateName: "it_review",
    slaHours: 48,
    fireAt: new Date().toISOString(),
  };
}

beforeAll(() => {
  connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  queue = new Queue(QUEUE, { connection });
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
});

describe("SLA job id on a real queue", () => {
  it("accepts the id for a job that fires later and keeps the id", async () => {
    const id = slaJobId("outbox-later");
    await queue.add("sla.breach", breachData("outbox-later"), {
      jobId: id,
      delay: 60_000,
    });

    const job = await queue.getJob(id);
    expect(job?.id).toBe(id);
    expect(await job?.getState()).toBe("delayed");
  });

  it("accepts the id for a past-due job queued with no delay", async () => {
    const id = slaJobId("outbox-overdue");
    await queue.add("sla.breach", breachData("outbox-overdue"), {
      jobId: id,
      delay: 0,
    });

    const job = await queue.getJob(id);
    expect(job?.id).toBe(id);
    expect(await job?.getState()).toBe("waiting");
  });

  it("queues the same outbox row once", async () => {
    const id = slaJobId("outbox-twice");
    await queue.add("sla.breach", breachData("outbox-twice"), {
      jobId: id,
      delay: 60_000,
    });
    await queue.add("sla.breach", breachData("outbox-twice"), {
      jobId: id,
      delay: 60_000,
    });

    const delayed = await queue.getDelayed();
    expect(delayed.filter((j) => j.id === id)).toHaveLength(1);
  });

  it("refuses the old id with a colon, which is the bug this guards against", async () => {
    await expect(
      queue.add("sla.breach", breachData("outbox-old"), {
        jobId: "sla:outbox-old",
        delay: 0,
      }),
    ).rejects.toThrow(/cannot contain :/i);
  });
});
