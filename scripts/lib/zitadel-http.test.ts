import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  createServer,
  globalAgent as httpAgent,
  type Agent,
  type RequestListener,
  type Server,
} from "node:http";
import {
  createServer as createTlsServer,
  globalAgent as httpsAgent,
} from "node:https";
import { createRequire } from "node:module";
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Server as NetServer,
} from "node:net";
import {
  after,
  afterEach,
  before,
  describe,
  it,
  type TestContext,
} from "node:test";
import type { TLSSocket } from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, promisify } from "node:util";
import { throwawayCert } from "./test-certificate.js";
import { createZitadelCall, zitadelHttp } from "./zitadel-http.js";

interface Seen {
  method: string | undefined;
  url: string | undefined;
  host: string | undefined;
  auth: string | undefined;
  body: string;
}

let server: Server;
let base = "";
let last: Seen | null = null;

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      last = {
        method: req.method,
        url: req.url,
        host: req.headers.host,
        auth: req.headers.authorization,
        body,
      };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

describe("zitadelHttp (#1389)", () => {
  it("sends a PUT as a PUT, with its body", async () => {
    const res = await zitadelHttp(
      "PUT",
      `${base}/management/v1/users/1/secret`,
      "localhost",
      { Authorization: "Bearer t" },
      "{}",
    );
    assert.equal(res.status, 200);
    assert.equal(last?.method, "PUT");
    assert.equal(last?.url, "/management/v1/users/1/secret");
    assert.equal(last?.body, "{}");
  });

  it("sends a POST as a POST and a GET as a GET with no body", async () => {
    await zitadelHttp("POST", `${base}/a`, "localhost", {}, '{"x":1}');
    assert.equal(last?.method, "POST");
    assert.equal(last?.body, '{"x":1}');

    await zitadelHttp("GET", `${base}/b?q=1`, "localhost", {});
    assert.equal(last?.method, "GET");
    assert.equal(last?.url, "/b?q=1");
    assert.equal(last?.body, "");
  });

  it("sends the Host header it was given, not the address it connected to", async () => {
    await zitadelHttp("GET", `${base}/c`, "localhost", {
      Authorization: "Bearer t",
    });
    assert.equal(last?.host, "localhost");
    assert.equal(last?.auth, "Bearer t");
  });

  it("returns a non-2xx status to the caller instead of throwing", async () => {
    const closed = createServer((_req, res) => {
      res.statusCode = 405;
      res.end('{"code":12}');
    });
    await new Promise<void>((resolve) =>
      closed.listen(0, "127.0.0.1", resolve),
    );
    const port = (closed.address() as AddressInfo).port;
    const res = await zitadelHttp(
      "PUT",
      `http://127.0.0.1:${port}/x`,
      "localhost",
      {},
      "{}",
    );
    closed.close();
    assert.equal(res.status, 405);
    assert.equal(res.text, '{"code":12}');
  });
});

describe("createZitadelCall (#1390)", () => {
  it("sends the method it is given with a JSON body and the bearer token", async () => {
    const zCall = createZitadelCall(base, "localhost");
    const res = await zCall("/management/v1/users/1/secret", "tok", {
      method: "PUT",
      body: { a: 1 },
    });
    assert.deepEqual(res, { ok: true });
    assert.equal(last?.method, "PUT");
    assert.equal(last?.auth, "Bearer tok");
    assert.equal(last?.body, '{"a":1}');
  });

  it("defaults to GET with no body", async () => {
    await createZitadelCall(base, "localhost")("/x", "tok");
    assert.equal(last?.method, "GET");
    assert.equal(last?.body, "");
  });

  it("throws with the status and Zitadel's answer on a non-2xx", async () => {
    const closed = createServer((_req, res) => {
      res.statusCode = 405;
      res.end('{"code":12}');
    });
    await new Promise<void>((resolve) =>
      closed.listen(0, "127.0.0.1", resolve),
    );
    const port = (closed.address() as AddressInfo).port;
    await assert.rejects(
      createZitadelCall(`http://127.0.0.1:${port}`, "localhost")("/y", "t", {
        method: "PUT",
      }),
      /PUT \/y .* 405: \{"code":12\}/,
    );
    closed.close();
  });
});

async function listen(srv: NetServer): Promise<number> {
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return (srv.address() as AddressInfo).port;
}

describe("zitadelHttp over https (#1764)", () => {
  const open: NetServer[] = [];

  afterEach(() => {
    // The trust set by startTls lives only on this test process's agent.
    delete httpsAgent.options.ca;
    httpsAgent.destroy();
    for (const srv of open.splice(0)) srv.close();
  });

  async function startTls(
    san: { dns: string } | { ip: string },
    { trusted }: { trusted: boolean },
  ) {
    const seen: {
      host: string | undefined;
      auth: string | undefined;
      sni: string | false | null | undefined;
    }[] = [];
    const onRequest: RequestListener = (req, res) => {
      seen.push({
        host: req.headers.host,
        auth: req.headers.authorization,
        sni: (req.socket as TLSSocket & { servername?: string | false })
          .servername,
      });
      res.end('{"ok":true}');
    };
    const pair = throwawayCert(san);
    const srv = createTlsServer(pair, onRequest);
    open.push(srv);
    if (trusted) httpsAgent.options.ca = pair.cert;
    return { port: await listen(srv), seen };
  }

  /** Records the port the agent was asked for and connects to `port` instead: tests cannot bind 80 or 443. */
  function redirectPort(t: TestContext, agent: Agent, port: number) {
    const asked: unknown[] = [];
    const original = agent.createConnection.bind(agent);
    t.mock.method(
      agent,
      "createConnection",
      (...[options, callback]: Parameters<Agent["createConnection"]>) => {
        asked.push(options.port);
        return original({ ...options, port }, callback);
      },
    );
    return asked;
  }

  it("calls an https URL over TLS, checked against the address and not the Host override", async () => {
    const { port, seen } = await startTls(
      { ip: "127.0.0.1" },
      { trusted: true },
    );
    const token = randomUUID();
    const res = await createZitadelCall(
      `https://127.0.0.1:${port}`,
      "id.example.test",
    )("/x", token);
    assert.deepEqual(res, { ok: true });
    assert.equal(seen[0]?.host, "id.example.test");
    assert.equal(seen[0]?.auth, `Bearer ${token}`);
  });

  it("sends the connected hostname as SNI, not the Host override", async () => {
    const { port, seen } = await startTls(
      { dns: "localhost" },
      { trusted: true },
    );
    await zitadelHttp(
      "GET",
      `https://localhost:${port}/x`,
      "id.example.test",
      {},
    );
    assert.equal(seen[0]?.sni, "localhost");
    assert.equal(seen[0]?.host, "id.example.test");
  });

  it("rejects a trusted certificate that only names the Host override", async () => {
    const { port, seen } = await startTls(
      { dns: "id.example.test" },
      { trusted: true },
    );
    await assert.rejects(
      zitadelHttp("GET", `https://127.0.0.1:${port}/x`, "id.example.test", {}),
      { code: "ERR_TLS_CERT_ALTNAME_INVALID" },
    );
    assert.equal(seen.length, 0);
  });

  it("rejects a self-signed server", async () => {
    const { port, seen } = await startTls(
      { ip: "127.0.0.1" },
      { trusted: false },
    );
    await assert.rejects(
      zitadelHttp("GET", `https://127.0.0.1:${port}/x`, "localhost", {}),
      { code: "DEPTH_ZERO_SELF_SIGNED_CERT" },
    );
    assert.equal(seen.length, 0);
  });

  it("rejects a self-signed server even when NODE_TLS_REJECT_UNAUTHORIZED is 0", async () => {
    const { port, seen } = await startTls(
      { ip: "127.0.0.1" },
      { trusted: false },
    );
    // In a process of its own, so that the other tests here never run with the setting.
    const code = `
      const { zitadelHttp } = require(process.argv[1]);
      zitadelHttp("GET", process.argv[2], "localhost", {}).then(
        () => console.log("connected"),
        (e) => console.log(e.code),
      );`;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href,
        "--input-type=commonjs",
        "-e",
        code,
        fileURLToPath(new URL("./zitadel-http.ts", import.meta.url)),
        `https://127.0.0.1:${port}/x`,
      ],
      { env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: "0" } },
    );
    assert.equal(stdout.trim(), "DEPTH_ZERO_SELF_SIGNED_CERT");
    assert.equal(seen.length, 0);
  });

  it("never puts the bearer token on the wire in clear text for an https URL", async () => {
    let received = "";
    const plain = createTcpServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", (c: Buffer) => {
        received += c.toString("latin1");
        socket.destroy();
      });
    });
    open.push(plain);
    const port = await listen(plain);
    const token = randomUUID();
    await assert.rejects(
      createZitadelCall(`https://127.0.0.1:${port}`, "localhost")("/x", token),
    );
    assert.notEqual(received, "");
    assert.ok(!received.includes(token));
  });

  it("uses port 443 for https and port 80 for http when the URL has none", async (t) => {
    const { port } = await startTls({ ip: "127.0.0.1" }, { trusted: true });
    const httpsPorts = redirectPort(t, httpsAgent, port);
    const httpPorts = redirectPort(t, httpAgent, Number(new URL(base).port));

    await zitadelHttp("GET", "http://127.0.0.1/x", "localhost", {});
    assert.equal(last?.host, "localhost");
    assert.deepEqual(httpPorts, [80]);

    await zitadelHttp("GET", "https://127.0.0.1/x", "localhost", {});
    assert.deepEqual(httpsPorts, [443]);
    assert.deepEqual(httpPorts, [80]);
  });

  it("refuses a protocol other than http and https", async () => {
    await assert.rejects(
      zitadelHttp("GET", base.replace("http:", "ftp:"), "localhost", {}),
      /Unsupported Zitadel URL protocol "ftp:"/,
    );
  });
});

describe("createZitadelCall errors never contain the token (#1764)", () => {
  async function failure(
    t: TestContext,
    token: string,
    respond: RequestListener,
  ): Promise<string> {
    const srv = createServer(respond);
    const port = await listen(srv);
    t.after(() => srv.close());
    const err: unknown = await createZitadelCall(
      `http://127.0.0.1:${port}`,
      "localhost",
    )("/x", token).then(
      () => assert.fail("expected the call to fail"),
      (e: unknown) => e,
    );
    return inspect(err, { depth: null, showHidden: true });
  }

  it("removes the token when an error answer echoes the request headers", async (t) => {
    const token = randomUUID();
    const text = await failure(t, token, (req, res) => {
      res.statusCode = 502;
      res.end(`bad gateway: ${req.headers.authorization}`);
    });
    assert.match(text, /GET \/x .* 502: bad gateway: Bearer \[redacted\]/);
    assert.ok(!text.includes(token));
  });

  it("does not quote a 2xx answer that is not JSON", async (t) => {
    // Short, so that JSON.parse would quote it whole.
    const token = `t-${randomUUID().slice(0, 8)}`;
    const text = await failure(t, token, (req, res) => {
      res.end(req.headers.authorization?.slice("Bearer ".length));
    });
    assert.match(text, /GET \/x .* 200: the answer is not valid JSON/);
    assert.ok(!text.includes(token));
  });

  it("does not quote a token that is not a legal header value", async (t) => {
    const token = `${randomUUID()}\n`;
    const text = await failure(t, token, (_req, res) => res.end("{}"));
    assert.ok(!text.includes(token.trim()));
  });
});
