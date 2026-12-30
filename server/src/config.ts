/** Settings from the environment. With none at all the server runs on SQLite with secrets it makes itself. */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, appendFileSync, chmodSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OAUTH_PROVIDERS, type OAuthProvider } from "../../shared/src/api.ts";

export interface OAuthClient {
  readonly clientId: string;
  /** Google and Microsoft: the client secret. Apple: the private key (PEM) that signs one. */
  readonly clientSecret: string;
  readonly teamId?: string;
  readonly keyId?: string;
}
export interface Config {
  readonly production: boolean;
  readonly host: string;
  readonly port: number;
  /** Where players reach the server, without a trailing slash. */
  readonly publicUrl: string;
  readonly trustProxy: boolean;
  readonly secureCookies: boolean;
  readonly databaseUrl?: string;
  readonly sqlitePath: string;
  readonly redisUrl?: string;
  readonly smtpUrl?: string;
  readonly resendApiKey?: string;
  readonly mailFrom: string;
  readonly oauth: Partial<Record<OAuthProvider, OAuthClient>>;
  readonly jwtSecret: string;
  readonly certSecret: string;
  readonly gameSecret: string;
  readonly webRoot: string;
}

const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const SECRETS = ["JWT_SECRET", "CERT_HMAC_SECRET", "GAME_HMAC_SECRET"] as const;

function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return Object.fromEntries(readFileSync(path, "utf8").split("\n").flatMap((line) => {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*"?([^"\n]*)"?\s*$/.exec(line);
    return match ? [[match[1]!, match[2]!]] : [];
  }));
}

/** Secrets come from the environment. In development, missing ones are made once and kept in .env.local, which git ignores. */
function secrets(env: NodeJS.ProcessEnv, production: boolean, file: string): Record<(typeof SECRETS)[number], string> {
  const missing = SECRETS.filter((name) => !env[name]);
  if (production) {
    const weak = SECRETS.filter((name) => (env[name] ?? "").length < 32);
    if (weak.length > 0) throw new Error(`In production these variables must be set, with at least 32 characters each: ${weak.join(", ")}`);
  }
  const saved = missing.length > 0 ? readEnvFile(file) : {};
  const made = missing.filter((name) => !saved[name]);
  if (made.length > 0) {
    for (const name of made) saved[name] = randomBytes(32).toString("base64url");
    appendFileSync(file, `${existsSync(file) ? "" : "# Development secrets made by the MoleculeForge game server. Never commit this file.\n"}${made.map((n) => `${n}=${saved[n]}\n`).join("")}`);
    chmodSync(file, 0o600);
  }
  const value = (name: (typeof SECRETS)[number]) => env[name] || saved[name]!;
  return { JWT_SECRET: value("JWT_SECRET"), CERT_HMAC_SECRET: value("CERT_HMAC_SECRET"), GAME_HMAC_SECRET: value("GAME_HMAC_SECRET") };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, envFile = `${REPOSITORY}.env.local`): Config {
  const production = env.NODE_ENV === "production";
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("PORT must be a number from 0 to 65535");
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, "");
  if (production && !publicUrl.startsWith("https://")) throw new Error("In production PUBLIC_URL must be the https:// address players use");
  const keys = secrets(env, production, envFile);
  const oauth: Partial<Record<OAuthProvider, OAuthClient>> = {};
  for (const provider of OAUTH_PROVIDERS) {
    const prefix = `OAUTH_${provider.toUpperCase()}`;
    const [clientId, clientSecret] = [env[`${prefix}_CLIENT_ID`], env[`${prefix}_CLIENT_SECRET`]?.replace(/\\n/g, "\n")];
    if (!clientId || !clientSecret) continue;
    const [teamId, keyId] = [env[`${prefix}_TEAM_ID`], env[`${prefix}_KEY_ID`]];
    if (provider === "apple" && !(teamId && keyId)) throw new Error("Sign in with Apple also needs OAUTH_APPLE_TEAM_ID and OAUTH_APPLE_KEY_ID");
    oauth[provider] = { clientId, clientSecret, teamId, keyId };
  }
  return {
    production, port, publicUrl, oauth,
    host: env.HOST || (production ? "0.0.0.0" : "127.0.0.1"),
    trustProxy: env.TRUST_PROXY === "1",
    secureCookies: production || env.COOKIE_SECURE !== "0",
    databaseUrl: env.DATABASE_URL || undefined,
    sqlitePath: env.SQLITE_PATH || `${REPOSITORY}server/.data/game.sqlite`,
    redisUrl: env.REDIS_URL || undefined,
    smtpUrl: env.SMTP_URL || undefined,
    resendApiKey: env.RESEND_API_KEY || undefined,
    mailFrom: env.MAIL_FROM || "MoleculeForge <no-reply@localhost>",
    jwtSecret: keys.JWT_SECRET, certSecret: keys.CERT_HMAC_SECRET, gameSecret: keys.GAME_HMAC_SECRET,
    webRoot: env.WEB_ROOT || `${REPOSITORY}ui/dist-lite`,
  };
}
