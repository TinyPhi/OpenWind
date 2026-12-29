/**
 * The HTTP call bootstrap makes to Zitadel. Node's fetch treats `Host` as a forbidden header, so this uses node:http
 * (node:https for an https URL) to connect to one address (the internal Docker name) while sending the Host header
 * Zitadel's instance is registered for.
 *
 * The request method is a parameter: bootstrap once sent every non-GET request as a POST, so its PUT calls (the
 * introspection secret among them) answered 405 and were swallowed (#1389).
 */
import { request as nodeHttpRequest } from "node:http";
import { request as nodeHttpsRequest } from "node:https";
import { isIP } from "node:net";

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
    const secure = parsed.protocol === "https:";
    if (!secure && parsed.protocol !== "http:") {
      throw new Error(`Unsupported Zitadel URL protocol "${parsed.protocol}"`);
    }
    // URL keeps the brackets of an IPv6 address; a socket address has none.
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
    const bodyBuf = body === undefined ? null : Buffer.from(body);
    const req = (secure ? nodeHttpsRequest : nodeHttpRequest)(
      {
        hostname,
        port: parsed.port ? parseInt(parsed.port) : secure ? 443 : 80,
        ...(secure
          ? {
              // Node would otherwise take the name to check from the Host header, which is not the host connected to.
              // SNI cannot carry an IP address; with an empty name the certificate is checked against `hostname`.
              servername: isIP(hostname) ? "" : hostname,
              // Explicit, so that NODE_TLS_REJECT_UNAUTHORIZED=0 cannot expose the bearer token.
              rejectUnauthorized: true,
            }
          : {}),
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

/**
 * A Zitadel management call that sends the method it is given, a JSON body for anything but GET, and throws with the
 * status and Zitadel's answer on a non-2xx. bootstrap's own `zCall` is this, bound to its address and Host header, so
 * the dropped-method bug (#1389) is caught by a test of the same function bootstrap uses. The token is kept out of every
 * error, even when a proxy's error page echoes the request headers.
 */
export function createZitadelCall(base: string, hostOverride: string) {
  return async function zCall(
    path: string,
    token: string,
    options: { method?: ZitadelHttpMethod; body?: unknown } = {},
  ): Promise<unknown> {
    const method = options.method ?? "GET";
    const result = await zitadelHttp(
      method,
      `${base}${path}`,
      hostOverride,
      {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      method === "GET"
        ? undefined
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : "",
    );
    if (result.status < 200 || result.status >= 300) {
      const text = token
        ? result.text.replaceAll(token, "[redacted]")
        : result.text;
      throw new Error(`${method} ${path} → ${result.status}: ${text}`);
    }
    try {
      return JSON.parse(result.text) as unknown;
    } catch {
      // JSON.parse quotes part of its input in the error, so its message is not passed on.
      throw new Error(
        `${method} ${path} → ${result.status}: the answer is not valid JSON`,
      );
    }
  };
}
