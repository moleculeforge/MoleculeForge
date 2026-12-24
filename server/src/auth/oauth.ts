/** Sign in with Google, Apple or Microsoft: OAuth 2 authorization code with PKCE, and a checked ID token. */
import { createHash } from "node:crypto";
import { SignJWT, createRemoteJWKSet, importPKCS8, jwtVerify } from "jose";
import type { Database } from "../adapters/db.ts";
import { ApiError } from "../api/errors.ts";
import { type Clock, iso } from "../clock.ts";
import type { Config, OAuthClient } from "../config.ts";
import type { OAuthProvider } from "../../../shared/src/api.ts";
import { cleanEmail } from "../../../shared/src/identity.ts";
import { randomToken, sha256 } from "./crypto.ts";
import type { OAuthIdentity } from "./accounts.ts";

export interface ProviderEndpoints {
  readonly authorize: string;
  readonly token: string;
  readonly keys: string;
  /** The exact issuer, or a test for issuers that contain a tenant. */
  readonly issuer: string | RegExp;
  readonly scope: string;
  /** Apple posts the answer from its own site. */
  readonly formPost: boolean;
}
export const PROVIDERS: Record<OAuthProvider, ProviderEndpoints> = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", keys: "https://www.googleapis.com/oauth2/v3/certs",
    issuer: "https://accounts.google.com", scope: "openid email", formPost: false,
  },
  apple: {
    authorize: "https://appleid.apple.com/auth/authorize", token: "https://appleid.apple.com/auth/token", keys: "https://appleid.apple.com/auth/keys",
    issuer: "https://appleid.apple.com", scope: "email", formPost: true,
  },
  microsoft: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    keys: "https://login.microsoftonline.com/common/discovery/v2.0/keys", issuer: /^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]{36}\/v2\.0$/, scope: "openid email", formPost: false,
  },
};
const STATE_MINUTES = 10;

export class OAuth {
  private readonly db: Database;
  private readonly clock: Clock;
  private readonly config: Config;
  private readonly endpoints: Record<OAuthProvider, ProviderEndpoints>;
  private readonly keySets = new Map<OAuthProvider, ReturnType<typeof createRemoteJWKSet>>();
  constructor(db: Database, clock: Clock, config: Config, endpoints: Record<OAuthProvider, ProviderEndpoints> = PROVIDERS) {
    this.db = db;
    this.clock = clock;
    this.config = config;
    this.endpoints = endpoints;
  }
  private client(provider: OAuthProvider): OAuthClient {
    const client = this.config.oauth[provider];
    if (!client) throw new ApiError(404, "OAUTH_UNAVAILABLE");
    return client;
  }
  private callback(provider: OAuthProvider): string {
    return `${this.config.publicUrl}/api/auth/oauth/${provider}/callback`;
  }
  usesFormPost(provider: OAuthProvider): boolean {
    return this.endpoints[provider].formPost;
  }

  /** Where to send the browser, and the value its cookie must bring back. */
  async begin(provider: OAuthProvider): Promise<{ url: string; browserKey: string }> {
    const client = this.client(provider);
    const endpoint = this.endpoints[provider];
    const [state, verifier, nonce, browserKey] = [randomToken(), randomToken(48), randomToken(), randomToken()];
    const now = this.clock();
    await this.db.run(
      "INSERT INTO workspace_challenge_nonces (nonce_token, user_or_guest_id, game_mode, server_issued_at, expires_at, payload_json) VALUES ($1, $2, 'AUTH_OAUTH', $3, $4, $5)",
      [`oas_${sha256(state)}`, sha256(browserKey), iso(now), iso(now + STATE_MINUTES * 60_000), JSON.stringify({ provider, verifier, nonce })],
    );
    const query = new URLSearchParams({
      client_id: client.clientId, redirect_uri: this.callback(provider), response_type: "code", scope: endpoint.scope, state, nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      ...(endpoint.formPost ? { response_mode: "form_post" } : {}),
    });
    return { url: `${endpoint.authorize}?${query}`, browserKey };
  }

  async finish(provider: OAuthProvider, params: { code?: string; state?: string }, browserKey: string | undefined): Promise<OAuthIdentity> {
    const client = this.client(provider);
    const endpoint = this.endpoints[provider];
    if (!params.code || !params.state || !browserKey) throw new ApiError(400, "OAUTH_FAILED");
    const name = `oas_${sha256(params.state)}`;
    const now = iso(this.clock());
    const used = await this.db.run("UPDATE workspace_challenge_nonces SET consumed_at = $1 WHERE nonce_token = $2 AND user_or_guest_id = $3 AND consumed_at IS NULL AND expires_at > $1", [now, name, sha256(browserKey)]);
    if (used !== 1) throw new ApiError(400, "OAUTH_FAILED");
    const row = await this.db.get("SELECT payload_json FROM workspace_challenge_nonces WHERE nonce_token = $1", [name]);
    const saved = JSON.parse(String(row!.payload_json)) as { provider: string; verifier: string; nonce: string };
    if (saved.provider !== provider) throw new ApiError(400, "OAUTH_FAILED");
    const response = await fetch(endpoint.token, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code: params.code, redirect_uri: this.callback(provider), code_verifier: saved.verifier,
        client_id: client.clientId, client_secret: provider === "apple" ? await this.appleSecret(client) : client.clientSecret,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as { id_token?: unknown };
    if (!response.ok || typeof body.id_token !== "string") throw new ApiError(400, "OAUTH_FAILED");
    let keys = this.keySets.get(provider);
    if (!keys) this.keySets.set(provider, (keys = createRemoteJWKSet(new URL(endpoint.keys))));
    const { payload } = await jwtVerify(body.id_token, keys, { audience: client.clientId, algorithms: ["RS256", "ES256"], currentDate: new Date(this.clock()), clockTolerance: 60 }).catch(() => {
      throw new ApiError(400, "OAUTH_FAILED");
    });
    const issuerOk = typeof endpoint.issuer === "string" ? payload.iss === endpoint.issuer : endpoint.issuer.test(payload.iss ?? "");
    if (!issuerOk || payload.nonce !== saved.nonce || !payload.sub) throw new ApiError(400, "OAUTH_FAILED");
    return {
      provider, subject: payload.sub, email: cleanEmail(payload.email),
      // Microsoft lets organisations put any address in "email"; only a verified claim counts.
      emailVerified: provider !== "microsoft" && (payload.email_verified === true || payload.email_verified === "true"),
    };
  }

  /** Apple's client secret is a short-lived JWT signed with the developer's key. */
  private async appleSecret(client: OAuthClient): Promise<string> {
    const now = Math.floor(this.clock() / 1000);
    return new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: client.keyId! }).setIssuer(client.teamId!).setSubject(client.clientId)
      .setAudience("https://appleid.apple.com").setIssuedAt(now).setExpirationTime(now + 300).sign(await importPKCS8(client.clientSecret, "ES256"));
  }
}
