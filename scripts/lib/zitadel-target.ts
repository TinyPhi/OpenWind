/**
 * Which Zitadel bootstrap configures: the local one it starts itself (default), or an external one that already runs,
 * such as Zitadel Cloud (#1764). Pure, so a wrong setting is refused before anything is started or changed.
 */

export type ZitadelDeployment = "local" | "external";

export interface ZitadelTarget {
  deployment: ZitadelDeployment;
  /** Where bootstrap sends its API calls. */
  apiBase: string;
  /** The host Zitadel's instance is registered for; differs from apiBase inside Docker. */
  hostHeader: string;
  /** The address a browser uses, which is also the token issuer. */
  browserUrl: string;
  healthUrl: string;
  /** Demo users share a password that is in the public repository. */
  demoUsers: boolean;
}

export class ZitadelTargetError extends Error {
  override readonly name = "ZitadelTargetError";
}

type Settings = Readonly<Record<string, string | undefined>>;

function setting(env: Settings, key: string): string | undefined {
  return env[key]?.trim() || undefined;
}

function externalOrigin(raw: string | undefined): URL {
  // The value is not repeated in the message: a URL can carry credentials.
  const problem = new ZitadelTargetError(
    "ZITADEL_DEPLOYMENT=external needs ZITADEL_URL set to the address of your Zitadel, like https://login.example.com (https, no path).",
  );
  if (!raw || !URL.canParse(raw)) throw problem;
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw problem;
  }
  return url;
}

export function resolveZitadelTarget(
  env: Settings,
  inDocker: boolean,
): ZitadelTarget {
  const deployment = setting(env, "ZITADEL_DEPLOYMENT") ?? "local";
  if (deployment !== "local" && deployment !== "external") {
    throw new ZitadelTargetError(
      'ZITADEL_DEPLOYMENT must be "local" (setup starts Zitadel) or "external" (Zitadel already runs at ZITADEL_URL).',
    );
  }
  const demo = setting(env, "BOOTSTRAP_DEMO_USERS");
  if (demo !== undefined && demo !== "true" && demo !== "false") {
    throw new ZitadelTargetError(
      'BOOTSTRAP_DEMO_USERS must be "true" or "false".',
    );
  }

  if (deployment === "external") {
    const url = externalOrigin(setting(env, "ZITADEL_URL"));
    return {
      deployment,
      apiBase: url.origin,
      hostHeader: url.host,
      browserUrl: url.origin,
      healthUrl: `${url.origin}/.well-known/openid-configuration`,
      demoUsers: demo === "true",
    };
  }

  const domain = env["ZITADEL_EXTERNAL_DOMAIN"] ?? "localhost";
  const port = env["ZITADEL_HOST_PORT"] ?? "8080";
  // Inside Docker, connect by service name and send the domain as the Host header: that reaches the right instance
  // without going out through the public address.
  const internal = inDocker
    ? "http://zitadel:8080"
    : `http://localhost:${port}`;
  // Behind an https reverse proxy there is no port in the public address.
  const browserUrl =
    domain === "localhost"
      ? `http://localhost:${port}`
      : env["ZITADEL_EXTERNALSECURE"] === "true"
        ? `https://${domain}`
        : `http://${domain}:${port}`;
  return {
    deployment,
    apiBase: env["ZITADEL_BOOTSTRAP_URL"] ?? internal,
    hostHeader: domain,
    browserUrl,
    healthUrl: `${internal}/healthz`,
    demoUsers:
      demo === undefined ? env["NODE_ENV"] !== "production" : demo === "true",
  };
}

/** Checked before any credential is sent: the server at ZITADEL_URL must say that it is that issuer. */
export function assertIssuer(discovery: unknown, expected: string): void {
  const issuer =
    typeof discovery === "object" && discovery !== null && "issuer" in discovery
      ? discovery.issuer
      : undefined;
  if (typeof issuer !== "string" || issuer.replace(/\/$/, "") !== expected) {
    throw new ZitadelTargetError(
      `The server at ZITADEL_URL does not name ${expected} as its issuer. Set ZITADEL_URL to the address your Zitadel was set up with.`,
    );
  }
}

function isLocalhost(url: string): boolean {
  return URL.canParse(url) && new URL(url).hostname === "localhost";
}

/**
 * The addresses Zitadel may send a person back to. On an external instance with a real app address, localhost is left
 * out: anything listening on a person's own machine could otherwise receive a sign-in.
 */
export function signInUris(
  deployment: ZitadelDeployment,
  appUrl: string | undefined,
): { redirectUris: string[]; postLogoutRedirectUris: string[] } {
  if (deployment === "external" && appUrl && !isLocalhost(appUrl)) {
    const app = appUrl.replace(/\/+$/, "");
    return {
      redirectUris: [`${app}/auth/callback`],
      postLogoutRedirectUris: [app, `${app}/login`],
    };
  }
  const extra = appUrl ? [appUrl] : [];
  return {
    redirectUris: [
      "http://localhost:3001/auth/callback",
      "http://localhost:3000/auth/callback",
      ...extra.map((o) => `${o}/auth/callback`),
    ],
    postLogoutRedirectUris: [
      "http://localhost:3001",
      "http://localhost:3001/login",
      "http://localhost:3000",
      ...extra,
      ...extra.map((o) => `${o}/login`),
    ],
  };
}
