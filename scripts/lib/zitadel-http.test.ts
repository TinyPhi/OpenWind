import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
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
