/** Request and response helpers over node:http: bodies with limits, cookies, JSON and security headers. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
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

/**
 * The network a request is counted for: an IPv4 address, or the /64 that every IPv6 customer gets as a whole and could
 * otherwise use up address by address. Some proxies add the port, which changes with every connection.
 */
export function networkOf(address: string): string {
  const bare = address.replace(/^\[([^\]]*)\](?::\d+)?$/, "$1").replace(/^(\d+(?:\.\d+){3}):\d+$/, "$1").replace(/%.*$/, "").toLowerCase();
  if (!isIPv6(bare)) return bare;
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(bare);
  const pair = (high: string, low: string) => (Number(high) * 256 + Number(low)).toString(16);
  const plain = dotted ? `${dotted[1]}${pair(dotted[2]!, dotted[3]!)}:${pair(dotted[4]!, dotted[5]!)}` : bare;
  const [head = [], tail = []] = plain.split("::").map((part) => (part === "" ? [] : part.split(":")));
  const groups = [...head, ...new Array<string>(8 - head.length - tail.length).fill("0"), ...tail].map((g) => Number.parseInt(g, 16));
  // ::ffff:a.b.c.d is an IPv4 address in IPv6 dress.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return groups.slice(6).flatMap((g) => [g >> 8, g & 255]).join(".");
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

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
