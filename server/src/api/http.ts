/** Request and response helpers over node:http: bodies with limits, cookies, JSON and security headers. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { ApiError } from "./errors.ts";

/** A molecule of 400 atoms needs about 60 KB; anything much larger is refused before it is parsed. */
export const MAX_BODY = 192 * 1024;

export async function readBody(request: IncomingMessage): Promise<string> {
  const tooLarge = () => {
    // Let the rest arrive unread, so the client sees the answer instead of a broken connection.
    request.resume();
    return new ApiError(400, "GRAPH", { reason: "the request is too large" });
  };
  if (Number(request.headers["content-length"] ?? 0) > MAX_BODY) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw tooLarge();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) throw new ApiError(400, "BAD_REQUEST");
    throw error;
  }
}
export const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ApiError(400, "BAD_REQUEST");
  return value as Record<string, unknown>;
};

export function cookies(request: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}
export interface CookieOptions {
  readonly maxAgeSeconds: number;
  readonly path: string;
  readonly secure: boolean;
  readonly sameSite?: "Strict" | "Lax" | "None";
}
export function setCookie(response: ServerResponse, name: string, value: string, options: CookieOptions): void {
  response.appendHeader("Set-Cookie", [`${name}=${value}`, `Path=${options.path}`, `Max-Age=${options.maxAgeSeconds}`, "HttpOnly", `SameSite=${options.sameSite ?? "Strict"}`, ...(options.secure ? ["Secure"] : [])].join("; "));
}

export function securityHeaders(response: ServerResponse, secure: boolean): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (secure) response.setHeader("Strict-Transport-Security", "max-age=31536000");
}
export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(body === undefined ? "" : JSON.stringify(body));
}
