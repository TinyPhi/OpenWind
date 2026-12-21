import { userManager, silentRefresh, waitForAuth } from "../authProvider.js";
import {
  isSessionEndingUnauthorized,
  endSessionAndRedirectToLogin,
  accessDeniedReason,
  redirectToAccessDenied,
} from "./session-expiry.js";
import { addPlatformAdminMfaHeader } from "./platform-admin-mfa-session.js";

export const API_URL = "/api";

function dispatchApiError(type: "server", message: string): void {
  window.dispatchEvent(
    new CustomEvent("api:error", { detail: { type, message } }),
  );
}

/**
 * Fired on every transport-level failure (network error, timeout) — network-status.ts
 * listens for this as one of its probe triggers (it, not this dispatch site, decides
 * whether that manifests as "You're offline" or "Reconnecting…"). Previously nothing
 * was dispatched here at all: only >=500 responses reached dispatchApiError, so a dead
 * network produced silent per-call rejections with no banner. See
 * docs/specs/network-status-awareness.md R4.
 */
function dispatchTransportFailure(): void {
  window.dispatchEvent(new CustomEvent("network:transport-failure"));
}

async function doFetch(
  url: string,
  options: RequestInit,
  token: string | undefined,
): Promise<Response> {
  // Resolve against the current page origin so absolute URLs, protocol-relative
  // URLs, and path traversal are all normalised before the origin comparison.
  const resolved = new URL(url, window.location.origin);
  if (resolved.origin !== window.location.origin) {
    throw new Error(
      "Refusing to send authenticated request to a cross-origin URL",
    );
  }
  const headers = new Headers(options.headers as HeadersInit | undefined);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  addPlatformAdminMfaHeader(resolved, headers);
  if (
    options.method &&
    options.method !== "GET" &&
    !headers.has("Content-Type") &&
    !(options.body instanceof FormData)
  ) {
    // FormData bodies must NOT get an explicit Content-Type — the browser
    // sets multipart/form-data with the correct boundary itself; overriding
    // it here would break multipart parsing on the server.
    headers.set("Content-Type", "application/json");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    // lgtm[js/server-side-request-forgery] origin checked against window.location.origin above; taint through resolved.href is a false positive
    return await fetch(resolved.href, {
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    dispatchTransportFailure();
    const isTimeout = err instanceof DOMException && err.name === "AbortError";
    throw new Error(isTimeout ? "Request timed out after 8s" : "Network error");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `optional: true` marks a request the page can do without (a banner, a hint). A 401 on it neither refreshes the token
 * nor ends the session: the caller gets an ordinary error and shows nothing. Without it, an optional call that the
 * server refuses (for example an admin-only check whose token introspection fails) signed the whole user out (#1391).
 */
export async function fetchWithAuth(
  url: string,
  options: RequestInit = {},
  behavior: { optional?: boolean } = {},
): Promise<unknown> {
  await waitForAuth();
  const user = await userManager.getUser();
  let token = user?.access_token;

  let response = await doFetch(url, options, token);

  // On 401, attempt a silent token refresh and retry once.
  if (response.status === 401 && !behavior.optional) {
    const newToken = await silentRefresh();
    if (newToken) {
      token = newToken;
      response = await doFetch(url, options, token);
    }
  }

  const degradedHeader = response.headers.get("X-Tenant-Degraded");
  if (degradedHeader) {
    window.dispatchEvent(
      new CustomEvent("tenant:degraded", {
        detail: { degraded: degradedHeader },
      }),
    );
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      message?: string;
      error?: string;
      meta?: Record<string, unknown>;
      fields?: Array<{ field: string; code?: string; message: string }>;
    };
    const message =
      body.message ?? body.error ?? `Request failed (${response.status})`;

    if (
      !behavior.optional &&
      isSessionEndingUnauthorized(response.status, body.error)
    ) {
      endSessionAndRedirectToLogin();
      const err = new Error(message) as Error & {
        status: number;
        meta?: Record<string, unknown>;
        isAuthError: boolean;
      };
      err.status = 401;
      // authProvider.ts's onError checks `isAuthError` to trigger auto-logout.
      err.isAuthError = true;
      throw err;
    }
    const denied = accessDeniedReason(response.status, body.error);
    if (denied) redirectToAccessDenied(denied);
    if (response.status >= 500) {
      dispatchApiError("server", message);
    }
    const err = new Error(message) as Error & {
      status: number;
      code?: string | undefined;
      meta?: Record<string, unknown> | undefined;
      fields?:
        | Array<{ field: string; code?: string; message: string }>
        | undefined;
    };
    err.status = response.status;
    // The server's machine-readable error (e.g. MFA_REAUTH_REQUIRED), so callers can branch
    // on it instead of matching message text.
    err.code = body.error;
    err.meta = body.meta;
    // A VALIDATION_ERROR's reasons, one per field (apps/api/src/lib/validator.ts).
    err.fields = body.fields;
    throw err;
  }

  if (
    response.status === 204 ||
    response.headers.get("content-length") === "0"
  ) {
    return null;
  }
  return response.json();
}

export async function fetchRawWithAuth(url: string): Promise<Response> {
  const resolved = new URL(url, window.location.origin);
  if (resolved.origin !== window.location.origin) {
    throw new Error(
      "Refusing to send authenticated request to a cross-origin URL",
    );
  }
  await waitForAuth();
  const user = await userManager.getUser();
  let token = user?.access_token;
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  addPlatformAdminMfaHeader(resolved, headers);
  // lgtm[js/server-side-request-forgery] same false positive as doFetch — origin checked above
  let response = await fetch(resolved.href, { headers });

  // On 401, attempt a silent token refresh and retry once — matches
  // fetchWithAuth's retry behavior, previously missing here.
  if (response.status === 401) {
    const newToken = await silentRefresh();
    if (newToken) {
      token = newToken;
      const retryHeaders = new Headers();
      retryHeaders.set("Authorization", `Bearer ${token}`);
      addPlatformAdminMfaHeader(resolved, retryHeaders);
      // lgtm[js/server-side-request-forgery] same false positive as doFetch — origin checked above
      response = await fetch(resolved.href, { headers: retryHeaders });
    }
  }

  if (response.status === 401 || response.status === 403) {
    // Clone: callers read this same response's body themselves.
    const body = (await response
      .clone()
      .json()
      .catch(() => ({}))) as { error?: string };
    if (isSessionEndingUnauthorized(response.status, body.error)) {
      endSessionAndRedirectToLogin();
    }
    const denied = accessDeniedReason(response.status, body.error);
    if (denied) redirectToAccessDenied(denied);
  }

  return response;
}
