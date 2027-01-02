import { env } from "@platform/config";
import {
  encryptCredentialOpenBao,
  decryptCredentialOpenBao,
} from "./openbao.js";
import { encryptCredentialLocal, decryptCredentialLocal } from "./local.js";

/** Thrown for every encrypt or decrypt while `SECRETS_PROVIDER=none`. */
export class EncryptionNotConfiguredError extends Error {
  readonly code = "ENCRYPTION_NOT_CONFIGURED";

  constructor() {
    super(
      "Encryption is not configured (SECRETS_PROVIDER=none): credentials cannot be saved or used. Set SECRETS_PROVIDER=openbao to use them.",
    );
    this.name = "EncryptionNotConfiguredError";
  }
}

/** By name and code, not `instanceof`, which fails across two copies of this module. */
export function isEncryptionNotConfiguredError(
  err: unknown,
): err is EncryptionNotConfiguredError {
  return (
    err instanceof Error &&
    err.name === "EncryptionNotConfiguredError" &&
    (err as { code?: unknown }).code === "ENCRYPTION_NOT_CONFIGURED"
  );
}

export function isEncryptionConfigured(): boolean {
  return env.SECRETS_PROVIDER !== "none";
}

/** Thrown at startup when `SECRETS_PROVIDER=none` meets credentials saved earlier. */
export class StoredCredentialsError extends Error {
  constructor() {
    super(
      "SECRETS_PROVIDER=none, but connector or WhatsApp credentials or event subscriptions are saved and nothing could use them. Set SECRETS_PROVIDER back to the provider that encrypted them, or remove them first: see docs/secrets-options.md, 'Moving from openbao to none'.",
    );
    this.name = "StoredCredentialsError";
  }
}

/**
 * Startup check for the API and worker (ADR-023 Amendment 1): with `SECRETS_PROVIDER=none`, throws
 * when any credential is stored. Also throws when that cannot be read, so an unknown answer never
 * counts as "none". Does nothing, and reads nothing, for the other providers.
 */
export async function assertNoStoredCredentials(
  hasStoredCredentials: () => Promise<boolean>,
): Promise<void> {
  if (isEncryptionConfigured()) return;
  if (await hasStoredCredentials()) throw new StoredCredentialsError();
}

/**
 * Encrypt credential using the configured secrets vault provider.
 */
export async function encryptCredential(
  tenantId: string,
  plaintext: string,
): Promise<string> {
  if (!isEncryptionConfigured()) throw new EncryptionNotConfiguredError();
  if (env.SECRETS_PROVIDER === "local") {
    return encryptCredentialLocal(tenantId, plaintext);
  }
  return encryptCredentialOpenBao(tenantId, plaintext);
}

/**
 * Decrypt credential using the configured secrets vault provider.
 */
export async function decryptCredential(
  tenantId: string,
  ciphertext: string,
): Promise<string> {
  if (!isEncryptionConfigured()) throw new EncryptionNotConfiguredError();
  if (ciphertext.startsWith("local:")) {
    // The local provider's key is published in this repo, so `local:` values
    // offer no protection; production never decrypts them (ADR-023 Decision 7).
    // Run packages/db's check-local-ciphertext first: it must report zero rows.
    if (env.NODE_ENV === "production") {
      throw new Error(
        "Refusing to decrypt 'local:' ciphertext in production: the local provider's key is public. Re-enter this credential with the OpenBao provider.",
      );
    }
    return decryptCredentialLocal(tenantId, ciphertext);
  }
  return decryptCredentialOpenBao(tenantId, ciphertext);
}
