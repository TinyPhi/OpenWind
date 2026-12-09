/**
 * The page a signed-out visitor tried to open (e.g. a ticket link from a WhatsApp alert), kept
 * across the Zitadel sign-in round trip so the callback can land them there instead of the
 * dashboard. sessionStorage: it belongs to this tab only and is gone when the tab closes.
 */

const STORAGE_KEY = "openwind.returnPath";

/** Pages that are part of signing in -- returning to them would loop. */
function isSignInPath(path: string): boolean {
  return (
    path === "/login" ||
    path.startsWith("/login?") ||
    path.startsWith("/login/") ||
    path.startsWith("/auth/")
  );
}

/**
 * Only a path on this site: starts with one "/" (not "//host" or "/\host", which browsers
 * treat as another site), no scheme, no control characters, not a sign-in page.
 */
export function isSafeReturnPath(path: string): boolean {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.startsWith("/\\")
  ) {
    return false;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  return !isSignInPath(path);
}

export function saveReturnPath(path: string): void {
  if (!isSafeReturnPath(path)) return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, path);
  } catch {
    // Storage blocked: the visitor lands on the dashboard, as before.
  }
}

/** Reads and forgets the saved page, so it is used for one sign-in only. */
export function takeReturnPath(): string | null {
  try {
    const path = window.sessionStorage.getItem(STORAGE_KEY);
    window.sessionStorage.removeItem(STORAGE_KEY);
    return path !== null && isSafeReturnPath(path) ? path : null;
  } catch {
    return null;
  }
}
