import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const tokenShape = /^[A-Za-z0-9_-]{43}$/;

/** A 32-byte random token as 43 base64url characters. Only its hash is stored. */
export const generateToken = () => randomBytes(32).toString("base64url");
export const isTokenShape = (value: string) => tokenShape.test(value);
export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** Constant-time comparison of a presented token against a stored SHA-256 hex digest. */
export function verifyToken(token: string, storedHash: string) {
  if (!isTokenShape(token) || !/^[0-9a-f]{64}$/.test(storedHash)) return false;
  return timingSafeEqual(Buffer.from(hashToken(token), "hex"), Buffer.from(storedHash, "hex"));
}
