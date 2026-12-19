/**
 * The HTTP call bootstrap makes to Zitadel. Node's fetch treats `Host` as a forbidden header, so this uses node:http to
 * connect to one address (the internal Docker name) while sending the Host header Zitadel's instance is registered for.
 *
 * The request method is a parameter: bootstrap once sent every non-GET request as a POST, so its PUT calls (the
 * introspection secret among them) answered 405 and were swallowed (#1389).
 */
import { request as nodeHttpRequest } from "node:http";

export type ZitadelHttpMethod = "GET" | "POST" | "PUT" | "DELETE";

export function zitadelHttp(
  method: ZitadelHttpMethod,
  url: string,
  hostOverride: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const bodyBuf = body === undefined ? null : Buffer.from(body);
    const req = nodeHttpRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port ? parseInt(parsed.port) : 80,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          ...headers,
          Host: hostOverride,
          ...(bodyBuf ? { "Content-Length": bodyBuf.length.toString() } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => {
          data += chunk.toString();
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: data }),
        );
      },
    );
    req.setTimeout(15_000, () => {
      req.destroy(new Error("Zitadel API request timed out"));
    });
    req.on("error", reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}
