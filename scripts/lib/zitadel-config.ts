/**
 * What bootstrap changes on an existing Zitadel project and OIDC app (#1389, review of #1390).
 *
 * Both updates used to be a blind overwrite that never ran (the request went out as a POST and answered 405). Once the
 * method was honoured they would have replaced the live settings on every re-run: dropping a redirect address added in
 * the console, or switching off a project check an operator turned on. These planners read what is there and return
 * only the change bootstrap needs, or null when nothing needs to change.
 */

export type JsonObject = Record<string, unknown>;

/** The fields Zitadel's "update OIDC app configuration" call accepts; anything else is not sent back. */
const OIDC_UPDATABLE_FIELDS = [
  "redirectUris",
  "responseTypes",
  "grantTypes",
  "appType",
  "authMethodType",
  "postLogoutRedirectUris",
  "devMode",
  "accessTokenType",
  "accessTokenRoleAssertion",
  "idTokenRoleAssertion",
  "idTokenUserinfoAssertion",
  "clockSkew",
  "additionalOrigins",
  "skipNativeAppSuccessPage",
  "backChannelLogoutUri",
  "loginVersion",
] as const;

/** Lists bootstrap adds to but never removes from: an address added in the console must survive a re-run. */
const UNION_FIELDS: ReadonlySet<string> = new Set([
  "redirectUris",
  "postLogoutRedirectUris",
]);

/**
 * Zitadel leaves a field out of its JSON when it holds the default (the first enum value, false). Without this, a
 * desired `appType: "OIDC_APP_TYPE_WEB"` would look like a change on every run.
 */
const VALUE_WHEN_ABSENT: Readonly<Record<string, unknown>> = {
  appType: "OIDC_APP_TYPE_WEB",
  authMethodType: "OIDC_AUTH_METHOD_TYPE_BASIC",
  accessTokenType: "OIDC_TOKEN_TYPE_BEARER",
  devMode: false,
  accessTokenRoleAssertion: false,
  idTokenRoleAssertion: false,
  idTokenUserinfoAssertion: false,
  skipNativeAppSuccessPage: false,
};

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface OidcAppUpdate {
  /** The full configuration to send: what the app has, with bootstrap's changes applied. */
  body: JsonObject;
  /** One line per change, for the log. */
  changes: string[];
}

/**
 * The update to send for an existing OIDC app, or null if it already has what bootstrap wants.
 * - Redirect lists: the union of what the app has and what bootstrap wants (existing entries first).
 * - Every other field bootstrap sets: bootstrap's value wins.
 * - A field bootstrap does not set (devMode, additional origins, ...): left as the app has it.
 */
export function planOidcAppUpdate(
  existing: JsonObject,
  desired: JsonObject,
): OidcAppUpdate | null {
  const body: JsonObject = {};
  for (const field of OIDC_UPDATABLE_FIELDS) {
    if (field in existing) body[field] = existing[field];
  }
  const changes: string[] = [];

  for (const field of OIDC_UPDATABLE_FIELDS) {
    if (!(field in desired)) continue;
    const want = desired[field];
    const have = existing[field] ?? VALUE_WHEN_ABSENT[field];
    if (UNION_FIELDS.has(field) && Array.isArray(want)) {
      const current = Array.isArray(have) ? (have as unknown[]) : [];
      const added = (want as unknown[]).filter((v) => !current.includes(v));
      if (added.length > 0) {
        body[field] = [...current, ...added];
        changes.push(`${field}: added ${added.join(", ")}`);
      }
    } else if (!sameValue(have, want)) {
      body[field] = want;
      changes.push(
        `${field}: ${JSON.stringify(have ?? null)} -> ${JSON.stringify(want)}`,
      );
    }
  }

  return changes.length > 0 ? { body, changes } : null;
}

export interface ProjectUpdate {
  body: JsonObject;
  changes: string[];
}

/**
 * The update to send for an existing project, or null. Bootstrap needs one thing: roles in the token
 * (`projectRoleAssertion`). Every other setting the project has (role check, grant check, private labelling) is sent back
 * unchanged, so a check an operator turned on stays on.
 */
export function planProjectUpdate(
  existing: JsonObject,
  name: string,
): ProjectUpdate | null {
  if (existing["projectRoleAssertion"] === true) return null;
  return {
    body: {
      name: typeof existing["name"] === "string" ? existing["name"] : name,
      projectRoleAssertion: true,
      projectRoleCheck: existing["projectRoleCheck"] === true,
      hasProjectCheck: existing["hasProjectCheck"] === true,
      ...(typeof existing["privateLabelingSetting"] === "string"
        ? { privateLabelingSetting: existing["privateLabelingSetting"] }
        : {}),
    },
    changes: ["projectRoleAssertion: false -> true"],
  };
}

/** Zitadel answers 400 "no changes" when an update would change nothing; that is success for bootstrap. */
export function isNoChangeError(error: unknown): boolean {
  return /no changes|not changed|NotChanged/i.test(String(error));
}

/** Runs an update. False when Zitadel says there was nothing to change; any other error is thrown. */
export async function updateIfChanged(
  update: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await update();
    return true;
  } catch (error) {
    if (isNoChangeError(error)) return false;
    throw error;
  }
}
