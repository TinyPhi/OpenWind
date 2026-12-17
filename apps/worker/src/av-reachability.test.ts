import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warn = vi.fn();
vi.mock("@platform/logger", () => ({
  logger: { warn: (...args: unknown[]) => warn(...args), info: vi.fn() },
}));
vi.mock("@platform/config", () => ({
  env: { SKIP_AV_SCAN: false, CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: 3310 },
}));

const { warnIfClamavUnreachable } = await import("./av-reachability.js");

const servers: net.Server[] = [];

function listen(handler: (socket: net.Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer(handler);
    servers.push(server);
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as net.AddressInfo).port),
    );
  });
}

async function closedPort(): Promise<number> {
  const port = await listen(() => undefined);
  const server = servers.pop() as net.Server;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

beforeEach(() => warn.mockClear());
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise((resolve) => {
          s.close(resolve);
        }),
    ),
  );
});

describe("warnIfClamavUnreachable (#1340)", () => {
  it("says nothing when ClamAV answers PONG", async () => {
    const port = await listen((socket) => {
      socket.on("data", (d) => {
        if (d.toString().startsWith("zPING")) socket.end("PONG\0");
      });
    });
    await warnIfClamavUnreachable(
      { skipped: false, host: "127.0.0.1", port },
      1000,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once, naming the settings and logging no address, when nothing is listening", async () => {
    const port = await closedPort();
    await warnIfClamavUnreachable(
      { skipped: false, host: "127.0.0.1", port },
      1000,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toEqual({});
    expect(String(warn.mock.calls[0]?.[1])).toContain("CLAMAV_HOST");
    expect(String(warn.mock.calls[0]?.[1])).not.toContain(String(port));
    const message = String(warn.mock.calls[0]?.[1]);
    expect(message).toContain("fail their scan");
    expect(message).toContain("uploaded again");
    // What an upload really does with ClamAV down: not pending, not deleted after a day.
    expect(message).not.toMatch(/stay pending|deleted after/);
  });

  it("warns when something listens but does not answer within the timeout", async () => {
    // Accepts and reads, never answers. resume() so the server side sees the client hang up and the
    // server can close when the test ends.
    const port = await listen((socket) => {
      socket.resume();
    });
    await warnIfClamavUnreachable(
      { skipped: false, host: "127.0.0.1", port },
      150,
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("warns when the answer is not PONG", async () => {
    const port = await listen((socket) => {
      socket.on("data", () => socket.end("WHAT\0"));
    });
    await warnIfClamavUnreachable(
      { skipped: false, host: "127.0.0.1", port },
      1000,
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("does not check at all when scanning is skipped", async () => {
    const port = await closedPort();
    await warnIfClamavUnreachable(
      { skipped: true, host: "127.0.0.1", port },
      1000,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads host, port and the setting from the config by default", async () => {
    // Point the mocked config at a port nothing listens on, so a developer running the av profile (ClamAV
    // on 3310) gets the same result.
    const { env } = await import("@platform/config");
    env.CLAMAV_PORT = await closedPort();
    await warnIfClamavUnreachable(undefined, 300);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toEqual({});
  });
});
