import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockEnv: Record<string, string | undefined> = {};

vi.mock("@platform/config", () => ({ env: mockEnv }));
vi.mock("@platform/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const {
  EncryptionNotConfiguredError,
  decryptCredential,
  encryptCredential,
  isEncryptionConfigured,
} = await import("./transit.js");
const { encryptCredentialLocal } = await import("./local.js");

beforeEach(() => {
  for (const k of Object.keys(mockEnv)) delete mockEnv[k];
});

describe("decryptCredential — local: ciphertext", () => {
  it("decrypts local: ciphertext outside production", async () => {
    mockEnv["NODE_ENV"] = "development";
    const ciphertext = await encryptCredentialLocal("tenant-a", "s3cret");

    await expect(decryptCredential("tenant-a", ciphertext)).resolves.toBe(
      "s3cret",
    );
  });

  it("refuses local: ciphertext in production", async () => {
    mockEnv["NODE_ENV"] = "production";
    const ciphertext = await encryptCredentialLocal("tenant-a", "s3cret");

    await expect(decryptCredential("tenant-a", ciphertext)).rejects.toThrow(
      "Refusing to decrypt 'local:' ciphertext in production",
    );
  });
});

describe("SECRETS_PROVIDER=none", () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    mockEnv["SECRETS_PROVIDER"] = "none";
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuses to encrypt, without repeating the value or calling OpenBao", async () => {
    const err: unknown = await encryptCredential("tenant-a", "s3cret").catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(EncryptionNotConfiguredError);
    expect(err).toMatchObject({
      name: "EncryptionNotConfiguredError",
      code: "ENCRYPTION_NOT_CONFIGURED",
    });
    expect(String(err)).not.toContain("s3cret");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(["production", "development"])(
    "refuses to decrypt OpenBao and local values saved earlier, in %s",
    async (nodeEnv) => {
      mockEnv["NODE_ENV"] = nodeEnv;
      const local = await encryptCredentialLocal("tenant-a", "s3cret");

      for (const ciphertext of ["vault:v1:abc", local]) {
        await expect(
          decryptCredential("tenant-a", ciphertext),
        ).rejects.toBeInstanceOf(EncryptionNotConfiguredError);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("is the only provider that reports encryption as not configured", () => {
    expect(isEncryptionConfigured()).toBe(false);
    for (const provider of ["openbao", "local"]) {
      mockEnv["SECRETS_PROVIDER"] = provider;
      expect(isEncryptionConfigured()).toBe(true);
    }
  });
});
