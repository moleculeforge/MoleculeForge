/** Fifteen-minute access tokens and rotating refresh tokens. A refresh token that is used twice ends its whole family. */
import { randomUUID } from "node:crypto";
import { SignJWT, errors, jwtVerify } from "jose";
import type { Database, Sql } from "../adapters/db.ts";
import type { Clock } from "../clock.ts";
import { iso } from "../clock.ts";
import { ApiError } from "../api/errors.ts";
import { randomToken, sha256 } from "./crypto.ts";

export const ACCESS_SECONDS = 15 * 60;
export const REFRESH_SECONDS = 30 * 24 * 3600;
const ISSUER = "moleculeforge";

export interface Tokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly userId: string;
}

export class Sessions {
  private readonly db: Database;
  private readonly clock: Clock;
  private readonly key: Uint8Array;
  constructor(db: Database, clock: Clock, secret: string) {
    this.db = db;
    this.clock = clock;
    this.key = new TextEncoder().encode(secret);
  }

  private access(userId: string): Promise<string> {
    const now = Math.floor(this.clock() / 1000);
    return new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuer(ISSUER).setAudience(ISSUER)
      .setIssuedAt(now).setExpirationTime(now + ACCESS_SECONDS).sign(this.key);
  }
  /** The user an access token belongs to, or null. */
  async verify(accessToken: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(accessToken, this.key, { issuer: ISSUER, audience: ISSUER, algorithms: ["HS256"], currentDate: new Date(this.clock()) });
      return payload.sub ?? null;
    } catch (error) {
      if (error instanceof errors.JOSEError) return null;
      throw error;
    }
  }

  private async issue(sql: Sql, userId: string, family: string): Promise<Tokens> {
    const refreshToken = randomToken();
    const now = this.clock();
    await sql.run(
      "INSERT INTO auth_refresh_tokens (id, user_id, token_family_id, token_sha256, is_revoked, expires_at, created_at) VALUES ($1, $2, $3, $4, FALSE, $5, $6)",
      [randomUUID(), userId, family, sha256(refreshToken), iso(now + REFRESH_SECONDS * 1000), iso(now)],
    );
    return { accessToken: await this.access(userId), refreshToken, userId };
  }
  start(sql: Sql, userId: string): Promise<Tokens> {
    return this.issue(sql, userId, randomUUID());
  }

  async rotate(refreshToken: string): Promise<Tokens> {
    const outcome = await this.db.tx(async (sql) => {
      const row = await sql.get("SELECT id, user_id, token_family_id, is_revoked, expires_at FROM auth_refresh_tokens WHERE token_sha256 = $1 FOR UPDATE", [sha256(refreshToken)]);
      if (!row) return "UNAUTHORIZED" as const;
      if (row.is_revoked) {
        // Someone holds a copy of a token that was already exchanged: nobody in this family stays signed in.
        await sql.run("UPDATE auth_refresh_tokens SET is_revoked = TRUE WHERE token_family_id = $1", [row.token_family_id!]);
        return "TOKEN_REUSED" as const;
      }
      if (Date.parse(String(row.expires_at)) <= this.clock()) return "UNAUTHORIZED" as const;
      await sql.run("UPDATE auth_refresh_tokens SET is_revoked = TRUE WHERE id = $1", [row.id!]);
      return this.issue(sql, String(row.user_id), String(row.token_family_id));
    });
    if (typeof outcome === "string") throw new ApiError(401, outcome);
    return outcome;
  }
  async end(refreshToken: string): Promise<void> {
    const row = await this.db.get("SELECT token_family_id FROM auth_refresh_tokens WHERE token_sha256 = $1", [sha256(refreshToken)]);
    if (row) await this.db.run("UPDATE auth_refresh_tokens SET is_revoked = TRUE WHERE token_family_id = $1", [row.token_family_id!]);
  }
  async endAll(sql: Sql, userId: string): Promise<void> {
    await sql.run("UPDATE auth_refresh_tokens SET is_revoked = TRUE WHERE user_id = $1", [userId]);
  }
}
