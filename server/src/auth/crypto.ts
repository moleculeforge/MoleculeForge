/** Random tokens, keyed hashes and constant-time comparison. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");
export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
export const hmac = (secret: string, value: string): Buffer => createHmac("sha256", secret).update(value).digest();

/** Compare two byte strings without revealing where they differ. */
export function sameBytes(provided: Buffer, expected: Buffer): boolean {
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/** `value.signature`, for cookies that must come back unchanged. */
export const sign = (secret: string, value: string): string => `${value}.${hmac(secret, value).toString("base64url")}`;
export function unsign(secret: string, signed: string): string | null {
  const dot = signed.lastIndexOf(".");
  if (dot < 1) return null;
  const value = signed.slice(0, dot);
  return sameBytes(Buffer.from(signed.slice(dot + 1), "base64url"), hmac(secret, value)) ? value : null;
}
