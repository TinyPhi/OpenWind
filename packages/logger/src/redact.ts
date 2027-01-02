/**
 * Single source of PII-scrubbing rules, shared by the pino logger and Sentry beforeSend
 * (ADR-015 Decision #2). Every regex is length-bounded so scrubbing is linear on hostile input.
 */

export const REDACTED = "[REDACTED]";

export const REDACT_KEYS: readonly string[] = [
  "password",
  "token",
  "secret",
  "authorization",
  "cookie",
  "email",
  "api_key",
  "apikey",
  "access_token",
  "refresh_token",
  "phone",
  "phone_number",
  "x-api-key",
  "private_key",
  "client_secret",
  "auth_token",
  "x-auth-token",
  "cookies",
  "set-cookie",
  "session",
  "session_id",
  "csrf",
  "csrf_token",
];

// Compared case-, dash- and underscore-insensitively so accessToken, access_token and
// Access-Token are one key.
const normalizeKey = (key: string): string =>
  key.toLowerCase().replace(/[-_]/g, "");

const REDACT_KEY_SET: ReadonlySet<string> = new Set(
  REDACT_KEYS.map(normalizeKey),
);

export function isRedactedKey(key: string): boolean {
  return REDACT_KEY_SET.has(normalizeKey(key));
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** pino `redact` paths for REDACT_KEYS at the top level and one level deep. */
export const PINO_REDACT_PATHS: readonly string[] = REDACT_KEYS.flatMap(
  (key) =>
    IDENT.test(key) ? [key, `*.${key}`] : [`["${key}"]`, `*["${key}"]`],
);

/** Longest string scrubbed in full; the remainder is dropped (fail closed, bounds regex work). */
export const MAX_SCRUB_LENGTH = 16_384;
export const MAX_SCRUB_DEPTH = 64;
const TRUNCATED_SUFFIX = "...[truncated]";

const SECRET_KEYWORDS =
  "(?:set-cookie|cookie|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|client[_-]?secret|private[_-]?key)";

interface TextRule {
  readonly name: string;
  readonly pattern: RegExp;
  readonly replacement: string | ((match: string) => string);
}

// Epoch seconds and milliseconds (2017 on) and YYYYMMDDHHMMSS stamps have as many digits as a phone number, and so can
// the last group of a UUID. They are left alone, since logs are searched by them.
const PHONE =
  /(?<![\w.]|[0-9a-f]{4}-)(?!1[5-9]\d{8}(?:\d{3})?(?!\w)|20\d{12}(?!\w))(?:\+[\d\s().-]{6,18}\d|\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}|\d{10,15})(?!\w)/g;

function maskPhone(match: string): string {
  const hasPlus = match.startsWith("+");
  const digits = match.replace(/\D/g, "");
  if (digits.length < (hasPlus ? 7 : 10) || digits.length > 15) {
    return match;
  }
  return `${hasPlus ? "+" : ""}${"*".repeat(digits.length - 2)}${digits.slice(-2)}`;
}

export const TEXT_RULES: readonly TextRule[] = [
  {
    name: "bearer",
    pattern: /\b(Bearer\s{1,8})[A-Za-z0-9._~+/=-]{1,2048}/gi,
    replacement: `$1${REDACTED}`,
  },
  {
    // Requires a digit or base64 symbol so prose such as "Basic information" is left alone.
    name: "basic",
    pattern:
      /\b(Basic\s{1,8})(?=[A-Za-z0-9+/]{0,2048}[0-9+/=])[A-Za-z0-9+/]{8,2048}={0,2}/gi,
    replacement: `$1${REDACTED}`,
  },
  {
    name: "jwt",
    pattern:
      /\beyJ[A-Za-z0-9_-]{5,2048}\.[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{0,2048}/g,
    replacement: REDACTED,
  },
  {
    name: "email",
    pattern:
      /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}/g,
    replacement: REDACTED,
  },
  {
    name: "key-value-secret",
    pattern: new RegExp(
      `(${SECRET_KEYWORDS}["']?\\s{0,3}[=:]\\s{0,3})("(?:[^"\\\\]|\\\\.){0,1024}"|'(?:[^'\\\\]|\\\\.){0,1024}'|(?:(?:Bearer|Basic|Token|Digest|ApiKey|Bot|Negotiate)\\s{1,8})?[^\\s,;&"']{1,1024})`,
      "gi",
    ),
    replacement: `$1${REDACTED}`,
  },
  {
    // Postgres repeats the value it could not read: invalid input syntax for type uuid: "…".
    name: "postgres-input",
    pattern:
      /\b(invalid input (?:syntax|value) for [^:\n]{1,100}: )"[^\n]{0,1024}"/g,
    replacement: `$1${REDACTED}`,
  },
  // Last, so that a number inside a secret is already gone with the secret.
  { name: "phone", pattern: PHONE, replacement: maskPhone },
];

const QUERY_ERROR = "Failed query: ";
const QUERY_VALUES_REMOVED = "\n[query values removed]";
const STACK_FRAME =
  /^ {4}at .{1,1000}(?::\d+:\d+\)?|\((?:<anonymous>|native|index \d+)\))$/;

/**
 * Drizzle puts the bound values in the error's message: "Failed query: <sql>\nparams: <values>". Keeps the SQL and any
 * stack frames at the very end. Nothing marks where the values stop, so all other text after them goes as well.
 */
export function stripQueryValues(text: string): string {
  const start = text.indexOf(QUERY_ERROR);
  if (start === -1) return text;
  const sql = text.slice(start);
  const params = sql.search(/(?:\n|\\n)params: /);
  if (params === -1) return text;
  const lines = sql.slice(params + 1).split("\n");
  let firstFrame = lines.length;
  while (firstFrame > 1 && STACK_FRAME.test(lines[firstFrame - 1] ?? "")) {
    firstFrame--;
  }
  const frames = lines.slice(firstFrame).map((line) => `\n${line}`);
  return text.slice(0, start + params) + QUERY_VALUES_REMOVED + frames.join("");
}

/** Redacts emails, phone numbers, bearer/JWT tokens, key=value secrets and query values inside free text. */
export function scrubString(input: string): string {
  let text = input;
  let truncated = false;
  if (text.length > MAX_SCRUB_LENGTH) {
    text = text.slice(0, MAX_SCRUB_LENGTH);
    truncated = true;
  }
  text = stripQueryValues(text);
  for (const { pattern, replacement } of TEXT_RULES) {
    text =
      typeof replacement === "string"
        ? text.replace(pattern, replacement)
        : text.replace(pattern, replacement);
  }
  return truncated ? text + TRUNCATED_SUFFIX : text;
}

/**
 * Recursively scrubs a payload in place: redacts values under sensitive keys and runs
 * scrubString over every string value. Circular references are tolerated.
 */
export function scrubPIIInPlace(
  val: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): void {
  if (val === null || typeof val !== "object" || seen.has(val)) {
    return;
  }
  seen.add(val);

  if (Array.isArray(val)) {
    const arr = val as unknown[]; // Array.isArray narrows to any[], not unknown[] — widen element type explicitly
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v === "string") {
        arr[i] = scrubString(v);
      } else if (
        v !== null &&
        typeof v === "object" &&
        depth >= MAX_SCRUB_DEPTH
      ) {
        arr[i] = REDACTED;
      } else {
        scrubPIIInPlace(v, seen, depth + 1);
      }
    }
    return;
  }

  const obj = val as Record<string, unknown>; // typeof narrows to object but not the string-indexed record shape
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (isRedactedKey(key)) {
      obj[key] = REDACTED;
    } else if (typeof value === "string") {
      obj[key] = scrubString(value);
    } else if (
      value !== null &&
      typeof value === "object" &&
      depth >= MAX_SCRUB_DEPTH
    ) {
      obj[key] = REDACTED; // fail closed instead of recursing without bound
    } else {
      scrubPIIInPlace(value, seen, depth + 1);
    }
  }
}
