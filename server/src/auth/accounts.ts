/** Sign-up, one-time codes, sign-in, password reset and the profile. */
import { randomInt, randomUUID } from "node:crypto";
import type { Counters } from "../adapters/counters.ts";
import type { Database, Row, Sql } from "../adapters/db.ts";
import type { Mailer } from "../adapters/mail.ts";
import { ApiError } from "../api/errors.ts";
import { type Clock, iso } from "../clock.ts";
import type { Config } from "../config.ts";
import { type Language, text } from "../texts.ts";
import { GAME_THEMES, type Profile } from "../../../shared/src/api.ts";
import { type HandleResult, MAX_SCHOOL, checkHandle, cleanEmail, cleanText, passwordOk } from "../../../shared/src/identity.ts";
import { ATOM_SKINS, type AvatarFrame, type AtomSkin, REWARD_KEYS, type RewardKey } from "../../../shared/src/rewards.ts";
import { hmac, randomToken, sameBytes, sha256 } from "./crypto.ts";
import { checkPassword, hashPassword } from "./passwords.ts";
import type { Sessions, Tokens } from "./sessions.ts";

const OTP_MINUTES = 10;
const OTP_ATTEMPTS = 5;
const RESET_MINUTES = 15;
/** After this many failures an account's sign-in slows down: 1, 2, 4 … up to 15 minutes. */
const FREE_FAILURES = 5;

export const TEMPORARY_HANDLE = /^Chemist-[a-z2-9]{6}$/;
const temporaryHandle = () => `Chemist-${Array.from({ length: 6 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[randomInt(31)]!).join("")}`;

const HANDLE_ERRORS = { LENGTH: "HANDLE_LENGTH", SCRIPT: "HANDLE_SCRIPT", RESERVED: "HANDLE_RESERVED" } as const;
function handleOrThrow(raw: unknown): Extract<HandleResult, { ok: true }> {
  const result = checkHandle(raw);
  if (!result.ok) throw new ApiError(400, HANDLE_ERRORS[result.problem]);
  return result;
}
const language = (raw: unknown): Language => (raw === "EN" ? "EN" : "TH");

export interface OAuthIdentity {
  readonly provider: string;
  readonly subject: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
}

export class Accounts {
  private readonly db: Database;
  private readonly clock: Clock;
  private readonly config: Config;
  private readonly mailer: Mailer | null;
  private readonly counters: Counters;
  private readonly sessions: Sessions;
  constructor(parts: { db: Database; clock: Clock; config: Config; mailer: Mailer | null; counters: Counters; sessions: Sessions }) {
    this.db = parts.db;
    this.clock = parts.clock;
    this.config = parts.config;
    this.mailer = parts.mailer;
    this.counters = parts.counters;
    this.sessions = parts.sessions;
  }

  private mail(): Mailer {
    if (!this.mailer) throw new ApiError(503, "MAIL_UNAVAILABLE");
    return this.mailer;
  }
  private otpHash(userId: string, code: string): string {
    return hmac(this.config.gameSecret, `otp|${userId}|${code}`).toString("hex");
  }

  /** Replace a user's one-time code and mail the new one. */
  private async sendOtp(user: { id: string; handle: string; email: string; lang: Language }): Promise<void> {
    const mailer = this.mail();
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    const now = this.clock();
    await this.db.tx(async (sql) => {
      await sql.run("DELETE FROM workspace_challenge_nonces WHERE user_or_guest_id = $1 AND game_mode = 'AUTH_OTP'", [user.id]);
      await sql.run(
        "INSERT INTO workspace_challenge_nonces (nonce_token, user_or_guest_id, game_mode, server_issued_at, expires_at, payload_json) VALUES ($1, $2, 'AUTH_OTP', $3, $4, $5)",
        [`otp_${randomToken(18)}`, user.id, iso(now), iso(now + OTP_MINUTES * 60_000), JSON.stringify({ hash: this.otpHash(user.id, code) })],
      );
    });
    await mailer.send({ to: user.email, subject: text(user.lang, "mail", "otpSubject", { code }), text: text(user.lang, "mail", "otpBody", { code, handle: user.handle }) });
  }

  /** Always answers the same for a known and an unknown address; the mail tells them apart. */
  async signUp(body: Record<string, unknown>): Promise<void> {
    const mailer = this.mail();
    const { handle, skeleton } = handleOrThrow(body.handle);
    const email = cleanEmail(body.email);
    if (!email) throw new ApiError(400, "EMAIL_INVALID");
    if (!passwordOk(body.password)) throw new ApiError(400, "PASSWORD_WEAK");
    const school = body.school === undefined || body.school === null || body.school === "" ? null : cleanText(body.school, MAX_SCHOOL);
    if (body.school && !school) throw new ApiError(400, "SCHOOL_INVALID");
    const lang = language(body.lang);
    const passwordHash = await hashPassword(body.password);
    const user = { id: randomUUID(), handle, email, lang };
    const existing = await this.db.tx(async (sql) => {
      // An address or handle that was never confirmed does not block its real owner.
      const staleBefore = iso(this.clock() - 24 * 3_600_000);
      await sql.run("DELETE FROM users WHERE email_verified = FALSE AND oauth_subject IS NULL AND (email = $1 OR (handle_skeleton = $2 AND created_at < $3))", [email, skeleton, staleBefore]);
      if (await sql.get("SELECT id FROM users WHERE handle_skeleton = $1", [skeleton])) throw new ApiError(409, "HANDLE_TAKEN");
      const owner = await sql.get("SELECT chemist_handle, preferred_lang FROM users WHERE email = $1", [email]);
      if (owner) return owner;
      await sql.run(
        "INSERT INTO users (id, chemist_handle, handle_skeleton, email, password_hash, school_tag, preferred_lang, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [user.id, handle, skeleton, email, passwordHash, school, lang, iso(this.clock())],
      );
      return null;
    }).catch((error: unknown) => {
      if (isUniqueViolation(error)) throw new ApiError(409, "HANDLE_TAKEN");
      throw error;
    });
    if (existing) {
      const to = language(existing.preferred_lang);
      await mailer.send({ to: email, subject: text(to, "mail", "existsSubject"), text: text(to, "mail", "existsBody", { handle: String(existing.chemist_handle) }) });
    } else await this.sendOtp(user);
  }

  /** Confirm an address. `also` runs in the same transaction, so a guest's progress arrives with the account or not at all. */
  async verifyOtp<T>(body: Record<string, unknown>, also: (sql: Sql, userId: string) => Promise<T>): Promise<{ tokens: Tokens; extra: T }> {
    const email = cleanEmail(body.email);
    const code = typeof body.otp === "string" ? body.otp.trim() : "";
    if (!email || !/^\d{6}$/.test(code)) throw new ApiError(400, "OTP_INVALID");
    const outcome = await this.db.tx(async (sql) => {
      const user = await sql.get("SELECT id FROM users WHERE email = $1 AND email_verified = FALSE FOR UPDATE", [email]);
      const row = user && (await sql.get("SELECT nonce_token, expires_at, calc_attempts, payload_json FROM workspace_challenge_nonces WHERE user_or_guest_id = $1 AND game_mode = 'AUTH_OTP' AND consumed_at IS NULL", [user.id!]));
      if (!user || !row) return "OTP_INVALID" as const;
      if (Date.parse(String(row.expires_at)) <= this.clock() || Number(row.calc_attempts) >= OTP_ATTEMPTS) return "OTP_EXPIRED" as const;
      const { hash } = JSON.parse(String(row.payload_json)) as { hash: string };
      if (!sameBytes(Buffer.from(this.otpHash(String(user.id), code), "hex"), Buffer.from(hash, "hex"))) {
        await sql.run("UPDATE workspace_challenge_nonces SET calc_attempts = calc_attempts + 1 WHERE nonce_token = $1", [row.nonce_token!]);
        return "OTP_INVALID" as const;
      }
      await sql.run("DELETE FROM workspace_challenge_nonces WHERE nonce_token = $1", [row.nonce_token!]);
      await sql.run("UPDATE users SET email_verified = TRUE WHERE id = $1", [user.id!]);
      const extra = await also(sql, String(user.id));
      return { tokens: await this.sessions.start(sql, String(user.id)), extra };
    });
    if (typeof outcome === "string") throw new ApiError(400, outcome);
    return outcome;
  }

  async signIn(body: Record<string, unknown>): Promise<Tokens> {
    const name = typeof body.identifier === "string" ? body.identifier : "";
    const password = typeof body.password === "string" && body.password.length <= 256 ? body.password : "";
    const email = cleanEmail(name);
    const handle = checkHandle(name);
    const key = `signin:${email ?? (handle.ok ? handle.skeleton : "?")}`;
    const failures = await this.counters.peek(key);
    const waitUntil = await this.counters.peek(`${key}:wait`);
    if (failures >= FREE_FAILURES && waitUntil > 0) throw new ApiError(429, "RATE_LIMITED");
    const user = email
      ? await this.db.get("SELECT * FROM users WHERE email = $1", [email])
      : handle.ok ? await this.db.get("SELECT * FROM users WHERE handle_skeleton = $1", [handle.skeleton]) : undefined;
    if (!(await checkPassword((user?.password_hash as string | null | undefined) ?? null, password))) {
      const count = await this.counters.hit(key, 3_600_000);
      if (count >= FREE_FAILURES) await this.counters.hit(`${key}:wait`, Math.min(900_000, 1000 * 2 ** (count - FREE_FAILURES)));
      throw new ApiError(401, "CREDENTIALS");
    }
    await this.counters.clear(key);
    if (!user!.email_verified) {
      await this.sendOtp({ id: String(user!.id), handle: String(user!.chemist_handle), email: String(user!.email), lang: language(user!.preferred_lang) });
      throw new ApiError(403, "EMAIL_UNVERIFIED");
    }
    return this.db.tx((sql) => this.sessions.start(sql, String(user!.id)));
  }

  async forgotPassword(body: Record<string, unknown>): Promise<void> {
    const mailer = this.mail();
    const email = cleanEmail(body.email);
    if (!email) throw new ApiError(400, "EMAIL_INVALID");
    const user = await this.db.get("SELECT id, chemist_handle, preferred_lang FROM users WHERE email = $1 AND email_verified = TRUE", [email]);
    if (!user) return;
    const token = randomToken();
    const now = this.clock();
    await this.db.tx(async (sql) => {
      await sql.run("DELETE FROM workspace_challenge_nonces WHERE user_or_guest_id = $1 AND game_mode = 'AUTH_RESET'", [user.id!]);
      await sql.run(
        "INSERT INTO workspace_challenge_nonces (nonce_token, user_or_guest_id, game_mode, server_issued_at, expires_at) VALUES ($1, $2, 'AUTH_RESET', $3, $4)",
        [`rst_${sha256(token)}`, user.id!, iso(now), iso(now + RESET_MINUTES * 60_000)],
      );
    });
    const lang = language(user.preferred_lang);
    await mailer.send({
      to: email, subject: text(lang, "mail", "resetSubject"),
      // The token travels in the fragment, which browsers send to nobody.
      text: text(lang, "mail", "resetBody", { handle: String(user.chemist_handle), link: `${this.config.publicUrl}/#play/reset/${token}` }),
    });
  }

  async resetPassword(body: Record<string, unknown>): Promise<void> {
    if (typeof body.token !== "string" || body.token.length > 100) throw new ApiError(400, "RESET_INVALID");
    if (!passwordOk(body.password)) throw new ApiError(400, "PASSWORD_WEAK");
    const passwordHash = await hashPassword(body.password);
    const name = `rst_${sha256(body.token)}`;
    const now = iso(this.clock());
    await this.db.tx(async (sql) => {
      const used = await sql.run("UPDATE workspace_challenge_nonces SET consumed_at = $1 WHERE nonce_token = $2 AND game_mode = 'AUTH_RESET' AND consumed_at IS NULL AND expires_at > $1", [now, name]);
      if (used !== 1) throw new ApiError(400, "RESET_INVALID");
      const row = await sql.get("SELECT user_or_guest_id FROM workspace_challenge_nonces WHERE nonce_token = $1", [name]);
      const userId = String(row!.user_or_guest_id);
      await sql.run("UPDATE users SET password_hash = $1 WHERE id = $2", [passwordHash, userId]);
      await this.sessions.endAll(sql, userId);
    });
  }

  /** The account behind a Google, Apple or Microsoft sign-in, made on the first visit. */
  async oauthSignIn(identity: OAuthIdentity, lang: Language): Promise<Tokens> {
    const now = iso(this.clock());
    return this.db.tx(async (sql) => {
      const known = await sql.get("SELECT id FROM users WHERE oauth_provider = $1 AND oauth_subject = $2", [identity.provider, identity.subject]);
      if (known) return this.sessions.start(sql, String(known.id));
      const verified = identity.emailVerified ? identity.email : null;
      if (verified) {
        // An unconfirmed account on this address may be someone else's trap; it is removed, not joined.
        await sql.run("DELETE FROM users WHERE email = $1 AND email_verified = FALSE", [verified]);
        const owner = await sql.get("SELECT id, oauth_subject FROM users WHERE email = $1 FOR UPDATE", [verified]);
        if (owner) {
          if (owner.oauth_subject === null) await sql.run("UPDATE users SET oauth_provider = $1, oauth_subject = $2 WHERE id = $3", [identity.provider, identity.subject, owner.id!]);
          return this.sessions.start(sql, String(owner.id));
        }
      }
      const id = randomUUID();
      const { handle, skeleton } = handleOrThrow(temporaryHandle());
      await sql.run(
        "INSERT INTO users (id, chemist_handle, handle_skeleton, email, email_verified, oauth_provider, oauth_subject, preferred_lang, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        // Without a confirmed address the account gets a placeholder that can receive no mail.
        [id, handle, skeleton, verified ?? `${sha256(`${identity.provider}|${identity.subject}`).slice(0, 32)}@oauth.invalid`, verified !== null, identity.provider, identity.subject, lang, now],
      );
      return this.sessions.start(sql, id);
    });
  }

  async profile(userId: string, sql: Sql = this.db): Promise<Profile> {
    const user = await sql.get("SELECT * FROM users WHERE id = $1", [userId]);
    if (!user) throw new ApiError(401, "UNAUTHORIZED");
    return toProfile(user);
  }

  /** Change settings. `owns` says whether a player has earned an atom skin or a title. */
  async updateProfile(userId: string, body: Record<string, unknown>, owns: (kind: "skin" | "title", id: string) => Promise<boolean>): Promise<Profile> {
    const set: Record<string, string | null> = {};
    if (body.lang === "TH" || body.lang === "EN") set.preferred_lang = body.lang;
    if (GAME_THEMES.includes(body.theme as never)) set.preferred_theme = String(body.theme);
    if (body.calcMode === "VISUAL" || body.calcMode === "PRO") set.preferred_calc_mode = body.calcMode;
    if (body.skin !== undefined) {
      if (!ATOM_SKINS.includes(body.skin as never) || (body.skin !== "DEFAULT_CPK" && !(await owns("skin", String(body.skin))))) throw new ApiError(403, "NOT_OWNED");
      set.equipped_atom_skin = String(body.skin);
    }
    if (body.title !== undefined) {
      if (body.title !== null && (!REWARD_KEYS.includes(body.title as never) || !(await owns("title", String(body.title))))) throw new ApiError(403, "NOT_OWNED");
      set.equipped_title = body.title as string | null;
    }
    if (body.school !== undefined) {
      const school = body.school === null || body.school === "" ? null : cleanText(body.school, MAX_SCHOOL);
      if (body.school && !school) throw new ApiError(400, "SCHOOL_INVALID");
      set.school_tag = school;
    }
    if (body.handle !== undefined) {
      const { handle, skeleton } = handleOrThrow(body.handle);
      const current = await this.db.get("SELECT chemist_handle FROM users WHERE id = $1", [userId]);
      if (!TEMPORARY_HANDLE.test(String(current?.chemist_handle))) throw new ApiError(403, "FORBIDDEN");
      set.chemist_handle = handle;
      set.handle_skeleton = skeleton;
    }
    const names = Object.keys(set);
    if (names.length > 0) {
      await this.db.run(`UPDATE users SET ${names.map((n, i) => `${n} = $${i + 2}`).join(", ")} WHERE id = $1`, [userId, ...names.map((n) => set[n]!)]).catch((error: unknown) => {
        if (isUniqueViolation(error)) throw new ApiError(409, "HANDLE_TAKEN");
        throw error;
      });
    }
    return this.profile(userId);
  }
}

/** Unique constraints: SQLSTATE 23505 in PostgreSQL, an extended code and message in SQLite. */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error && ((error as { code?: unknown }).code === "23505" || /UNIQUE constraint failed/.test(error.message));

export function toProfile(user: Row): Profile {
  return {
    handle: String(user.chemist_handle),
    handleTemporary: TEMPORARY_HANDLE.test(String(user.chemist_handle)),
    school: user.school_tag as string | null,
    lang: language(user.preferred_lang),
    theme: GAME_THEMES.find((t) => t === user.preferred_theme) ?? "quantum-midnight",
    calcMode: user.preferred_calc_mode === "PRO" ? "PRO" : "VISUAL",
    frame: String(user.equipped_frame) as AvatarFrame,
    skin: String(user.equipped_atom_skin) as AtomSkin,
    title: user.equipped_title as RewardKey | null,
    stardust: Number(user.cozy_stardust),
    laureateMonths: Number(user.laureate_top10_count),
    createdAt: String(user.created_at),
  };
}
