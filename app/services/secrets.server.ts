import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

const version = "v1";
const ivBytes = 12;
const tagBytes = 16;

function encryptionKey() {
  const encoded = process.env.OPERATIONS_ENCRYPTION_KEY?.trim() ?? "";
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) {
    throw new Error("OPERATIONS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return key;
}

// The HMAC uses an HKDF subkey so the AES-GCM key is never used directly as an HMAC key.
function referenceKey() {
  return Buffer.from(hkdfSync("sha256", encryptionKey(), Buffer.alloc(0), "operations-protected-reference-v1", 32));
}

export function protectedReference(value: string, context: string): string {
  return createHmac("sha256", referenceKey())
    .update(JSON.stringify(["lookup-v1", context, value]))
    .digest("hex");
}

export function sealSecret(value: string, context: string): string {
  if (!value || !context) throw new Error("A secret value and binding context are required.");
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [version, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function openSecret(value: string, context: string): string {
  const [format, ivText, tagText, encryptedText, extra] = value.split(".");
  if (format !== version || !ivText || !tagText || !encryptedText || extra !== undefined || !context) {
    throw new Error("Invalid encrypted secret.");
  }
  const iv = Buffer.from(ivText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  if (iv.length !== ivBytes || tag.length !== tagBytes) throw new Error("Invalid encrypted secret.");

  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(encryptedText, "base64url")), decipher.final()]).toString("utf8");
}
