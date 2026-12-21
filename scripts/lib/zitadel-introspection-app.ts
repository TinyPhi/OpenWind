/**
 * The credentials the API uses to ask Zitadel whether a token is still active (#1391).
 *
 * Zitadel v4 refuses a machine user's client secret on /oauth/v2/introspect (`unauthorized_client`), although the same
 * secret works for a token request. An API application with basic auth is accepted, so bootstrap keeps one in the
 * OpenWind project and stores its client id and secret in ZITADEL_INTROSPECTION_CLIENT_ID / _SECRET, the variables the
 * API already reads. The machine user that earlier versions created is no longer used.
 */
import { hasRealSecret, planIntrospectionSecret } from "./bootstrap-secrets.js";

export const INTROSPECTION_APP_NAME = "openwind-introspection";

/** One Zitadel management call; the two scripts that use this have their own HTTP helpers. */
export type ZitadelCall = (
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: unknown,
) => Promise<unknown>;

export type IntrospectionCredentials =
  | {
      action: "created" | "regenerated";
      clientId: string;
      clientSecret: string;
    }
  /** Nothing to write: the stored pair is the app's, or (production) bootstrap cannot see it. */
  | { action: "kept" | "left" };

interface ApiAppRow {
  id: string;
  name: string;
  apiConfig?: { clientId?: string };
}

/**
 * Make sure the introspection application exists and say what to store.
 *
 * - No application yet: create it. This is also the upgrade path for a stack (or production) that still holds the
 *   machine user's pair: the new pair is returned and written like any other produced secret.
 * - The application exists and the stored secret belongs to it (same client id): keep it.
 * - The application exists and the stored client id is another one (the old machine user's), or nothing is stored:
 *   generate a new secret. Zitadel only shows a secret at creation or when it is generated again.
 * - `rotate` generates a new secret regardless.
 * - In production a stored secret is not visible to bootstrap, so an existing application is left alone unless `rotate`.
 */
export async function ensureIntrospectionApp(
  call: ZitadelCall,
  projectId: string,
  stored: {
    clientId: string | undefined;
    secret: string | undefined;
    rotate: boolean;
    production: boolean;
  },
): Promise<IntrospectionCredentials> {
  const search = (await call(
    "POST",
    `/management/v1/projects/${projectId}/apps/_search`,
    {
      queries: [
        {
          nameQuery: {
            name: INTROSPECTION_APP_NAME,
            method: "TEXT_QUERY_METHOD_EQUALS",
          },
        },
      ],
    },
  )) as { result?: ApiAppRow[] };
  const app = search.result?.find((a) => a.name === INTROSPECTION_APP_NAME);

  if (!app) {
    const created = (await call(
      "POST",
      `/management/v1/projects/${projectId}/apps/api`,
      {
        name: INTROSPECTION_APP_NAME,
        authMethodType: "API_AUTH_METHOD_TYPE_BASIC",
      },
    )) as { clientId: string; clientSecret: string };
    return {
      action: "created",
      clientId: created.clientId,
      clientSecret: created.clientSecret,
    };
  }

  const appClientId = app.apiConfig?.clientId;
  const belongsToApp =
    appClientId !== undefined && stored.clientId === appClientId;
  const plan = planIntrospectionSecret({
    rotateRequested: stored.rotate,
    serviceAccountCreated: false,
    existingSecret:
      belongsToApp && hasRealSecret(stored.secret) ? stored.secret : undefined,
    production: stored.production,
  });
  if (plan.action === "keep") return { action: "kept" };
  if (plan.action === "leave") return { action: "left" };

  if (!appClientId) {
    throw new Error(
      `the application "${INTROSPECTION_APP_NAME}" has no client id in Zitadel's answer`,
    );
  }
  const generated = (await call(
    "POST",
    `/management/v1/projects/${projectId}/apps/${app.id}/api_config/_generate_client_secret`,
    {},
  )) as { clientSecret: string };
  return {
    action: "regenerated",
    clientId: appClientId,
    clientSecret: generated.clientSecret,
  };
}
