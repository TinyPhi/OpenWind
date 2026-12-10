import net from "node:net";
import { env } from "@platform/config";
import { logger } from "@platform/logger";

export interface AvTarget {
  skipped: boolean;
  host: string;
  port: number;
}

const PING_TIMEOUT_MS = 3000;

/** True when something at host:port answers a clamd PING with PONG within the timeout. */
function clamdAnswers(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let reply = "";
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on("error", () => done(false));
    socket.on("data", (chunk) => {
      reply += chunk.toString();
      if (reply.includes("PONG")) done(true);
    });
    socket.on("close", () => done(reply.includes("PONG")));
    socket.connect(port, host, () => socket.write("zPING\0"));
  });
}

/**
 * Called once at worker start-up. With scanning on and ClamAV not answering, every upload stays `pending`
 * (and the hourly cleanup deletes it after 24 hours), which is easy to miss in a local `.env.local` that
 * predates the `av` profile (#1340). Says so once. It never throws and is not awaited by start-up.
 */
export async function warnIfClamavUnreachable(
  target: AvTarget = {
    skipped: env.SKIP_AV_SCAN,
    host: env.CLAMAV_HOST,
    port: env.CLAMAV_PORT,
  },
  timeoutMs: number = PING_TIMEOUT_MS,
): Promise<void> {
  if (target.skipped) return;
  try {
    if (await clamdAnswers(target.host, target.port, timeoutMs)) return;
  } catch {
    // fall through to the warning
  }
  // The address is not logged: it comes from the environment config, and a logged value read from there is
  // what CodeQL's clear-text-logging rule flags. The operator knows which settings to look at.
  logger.warn(
    {},
    "ClamAV did not answer at start-up (CLAMAV_HOST and CLAMAV_PORT) and SKIP_AV_SCAN is not set: uploads will stay pending (and are deleted after 24 hours) until it does. Start it with `docker compose --profile av up -d`, or set SKIP_AV_SCAN=true for a laptop demo",
  );
}
