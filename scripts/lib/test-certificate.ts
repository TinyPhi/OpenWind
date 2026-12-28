/** A self-signed certificate for a TLS server in a test, made in memory so that no key is ever committed. */
import { generateKeyPairSync, sign, X509Certificate } from "node:crypto";

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const len = body.length;
  const head =
    len < 0x80
      ? [tag, len]
      : len < 0x100
        ? [tag, 0x81, len]
        : [tag, 0x82, len >> 8, len & 0xff];
  return Buffer.concat([Buffer.from(head), body]);
}

/**
 * A self-signed certificate made in memory for each run, so no key or PEM is ever committed. Node can read X.509 but
 * not write it, hence the few lines of DER.
 */
export function throwawayCert(san: { dns: string } | { ip: string }): {
  key: string | Buffer;
  cert: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const hex = (h: string) => Buffer.from(h, "hex");
  const utcTime = (ms: number) =>
    der(
      0x17,
      Buffer.from(
        `${new Date(ms).toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`,
      ),
    );
  const ecdsaSha256 = der(0x30, hex("06082a8648ce3d040302"));
  const name = der(
    0x30,
    der(0x31, der(0x30, hex("0603550403"), der(0x0c, Buffer.from("test")))),
  );
  const altName =
    "dns" in san
      ? der(0x82, Buffer.from(san.dns))
      : der(0x87, Buffer.from(san.ip.split(".").map(Number)));
  const hour = 3_600_000;
  const tbs = der(
    0x30,
    der(0xa0, hex("020102")),
    hex("020101"),
    ecdsaSha256,
    name,
    der(0x30, utcTime(Date.now() - hour), utcTime(Date.now() + hour)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(
      0xa3,
      der(0x30, der(0x30, hex("0603551d11"), der(0x04, der(0x30, altName)))),
    ),
  );
  const signature = der(
    0x03,
    Buffer.from([0]),
    sign("sha256", tbs, privateKey),
  );
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: new X509Certificate(
      der(0x30, tbs, ecdsaSha256, signature),
    ).toString(),
  };
}
