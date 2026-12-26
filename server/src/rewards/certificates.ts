/** Certificates carry their own proof: BASE64URL(payload) "." BASE64URL(HMAC-SHA256(payload)). */
import { timingSafeEqual } from "node:crypto";
import { type CertificateFacts, certificatePayload, parseCertificatePayload } from "../../../shared/src/certificate.ts";
import { hmac } from "../auth/crypto.ts";

export function certificateToken(secret: string, facts: CertificateFacts): string {
  const payload = certificatePayload(facts);
  return `${Buffer.from(payload, "utf8").toString("base64url")}.${hmac(secret, payload).toString("base64url")}`;
}

/** The facts of a genuine certificate, or null. The signature is compared in constant time. */
export function verifyCertificate(secret: string, token: string): CertificateFacts | null {
  if (token.length > 640) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) return null;
  const payload = Buffer.from(parts[0]!, "base64url").toString("utf8");
  const provided = Buffer.from(parts[1]!, "base64url");
  const expected = hmac(secret, payload);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
  // Only the one spelling the server issues counts: base64url tolerates stray trailing bits.
  if (Buffer.from(payload, "utf8").toString("base64url") !== parts[0] || provided.toString("base64url") !== parts[1]) return null;
  return parseCertificatePayload(payload);
}
