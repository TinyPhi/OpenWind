/**
 * Vitest globalSetup for apps/api and apps/worker (#1466): a check at the start of the run that the
 * test Redis accepts a connection, so a wrong port or a stopped Redis gives one message instead of an
 * ioredis error in every test. Skipped when the run's file filters select no file under tests/, so a
 * run filtered to unit tests (CI's architecture guards) needs no Redis.
 */
import {
  checkTestRedisReachable,
  fileFilters,
  needsTestRedis,
  testRedisUrl,
} from "./test-redis.js";

/** The parts of vitest's TestProject used here (vitest is not a dependency of scripts/). */
interface Project {
  config: { root: string };
  globTestFiles(filters?: string[]): Promise<{ testFiles: string[] }>;
  // Internal in vitest 4: the file filters of this run, set before globalSetup runs. If a vitest
  // upgrade removes it, every file counts as selected, so the check runs rather than being skipped.
  vitest: { filenamePattern?: string[] };
}

export default async function setup(project: Project): Promise<void> {
  const url = testRedisUrl();
  const { testFiles } = await project.globTestFiles(
    fileFilters(project.vitest.filenamePattern),
  );
  if (!needsTestRedis(project.config.root, testFiles)) return;
  await checkTestRedisReachable(url);
}
