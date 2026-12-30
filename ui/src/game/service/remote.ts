/**
 * The game on a MoleculeForge server. The access token lives in memory only; a lost one is replaced
 * through the HttpOnly refresh cookie. Refreshing rotates that cookie, and an old one presented again
 * ends every session of the account, so all tabs of a browser take turns.
 */
import {
  API_ERRORS, type ApiErrorCode, type Ceremony, type ChemistTip, type CodexState, type Health, type LabLayout, type LabVisit, type Leaderboard, type MergeResult, type MysteryState,
  type NonceGrant, type OAuthProvider, type Profile, type Session, type SubmissionRequest, type SynthesisResult,
} from "@shared/api.ts";
import type { GameMode } from "@shared/submission.ts";
import { type PlayService, ServiceError } from "./types";

type Method = "GET" | "POST" | "PATCH" | "PUT";
/** Refresh this long before the token really expires. */
const EARLY_MS = 30_000;
/** A connection that died without a word is given up after this long; the browser itself would wait for minutes. */
const PATIENCE_MS = 30_000;

/** An answer that has arrived as a whole. */
interface Answer {
  readonly ok: boolean;
  readonly status: number;
  readonly text: string;
}

export class RemoteGameService implements PlayService {
  readonly online = true;
  private readonly base: string;
  private token: { value: string; expiresAt: number } | null = null;
  private refreshing: Promise<Session | null> | null = null;
  /** Called with the new profile after every sign-in and refresh, and with null when the session is over. */
  onSession: (session: Session | null) => void = () => undefined;

  constructor(base: string) {
    this.base = base.replace(/\/$/, "");
  }

  private async send(method: Method, path: string, body?: unknown, token = this.token): Promise<Answer> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token.value}`;
    const silence = new AbortController();
    const timer = setTimeout(() => silence.abort(), PATIENCE_MS);
    try {
      const response = await fetch(`${this.base}${path}`, { method, headers, credentials: "same-origin", cache: "no-store", signal: silence.signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      // A connection can also die between the head of an answer and its end.
      return { ok: response.ok, status: response.status, text: await response.text() };
    } catch {
      throw new ServiceError("CONNECTION");
    } finally {
      clearTimeout(timer);
    }
  }
  private read<T>({ ok, status, text }: Answer): T {
    let data: unknown = null;
    try {
      data = status === 204 ? {} : JSON.parse(text);
    } catch {
      // A proxy's error page is not JSON; the status below says enough.
    }
    if (ok && data !== null) return data as T;
    const { error, ...details } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
    const known = API_ERRORS.includes(error as ApiErrorCode);
    throw new ServiceError(known ? (error as ApiErrorCode) : status >= 500 || ok ? "INTERNAL" : "BAD_REQUEST", status, details);
  }
  private async call<T>(method: Method, path: string, body?: unknown): Promise<T> {
    if (this.token && this.token.expiresAt - EARLY_MS < Date.now()) await this.refresh();
    const response = await this.send(method, path, body);
    if (response.status === 401 && this.token) {
      if (await this.refresh()) return this.read<T>(await this.send(method, path, body));
      throw new ServiceError("UNAUTHORIZED", 401);
    }
    return this.read<T>(response);
  }

  private accept(session: Session): Session {
    this.token = { value: session.accessToken, expiresAt: Date.now() + session.expiresInSeconds * 1000 };
    this.onSession(session);
    return session;
  }
  private drop(): void {
    this.token = null;
    this.onSession(null);
  }

  /** Pick the session up again from the cookie; null when nobody is signed in. */
  refresh(): Promise<Session | null> {
    this.refreshing ??= this.takeTurn(async () => {
      // Without the old token: the server refuses an expired one before it looks at the cookie.
      const response = await this.send("POST", "/auth/refresh", {}, null);
      if (response.status === 401) {
        this.drop();
        return null;
      }
      return this.accept(this.read<Session>(response));
    }).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  private takeTurn<T>(work: () => Promise<T>): Promise<T> {
    return navigator.locks ? (navigator.locks.request("moleculeforge-session", work) as Promise<T>) : work();
  }

  health(): Promise<Health> {
    return this.call("GET", "/health");
  }

  // ---- accounts --------------------------------------------------------------------------------
  signUp(body: { handle: string; email: string; password: string; school?: string; lang: "TH" | "EN" }): Promise<{ pending: true }> {
    return this.call("POST", "/auth/signup", body);
  }
  async verifyCode(email: string, otp: string): Promise<Session> {
    return this.accept(await this.call<Session>("POST", "/auth/verify-otp", { email, otp, mergeGuest: true }));
  }
  async signIn(identifier: string, password: string): Promise<Session> {
    return this.accept(await this.call<Session>("POST", "/auth/signin", { identifier, password }));
  }
  async signOut(): Promise<void> {
    try {
      await this.call("POST", "/auth/signout", {});
    } finally {
      this.drop();
    }
  }
  forgotPassword(email: string): Promise<unknown> {
    return this.call("POST", "/auth/forgot-password", { email });
  }
  resetPassword(token: string, password: string): Promise<unknown> {
    return this.call("POST", "/auth/reset-password", { token, password });
  }
  mergeGuest(): Promise<MergeResult> {
    return this.call("POST", "/auth/merge-guest", {});
  }
  oauthUrl(provider: OAuthProvider): string {
    return `${this.base}/auth/oauth/${provider}`;
  }
  updateProfile(patch: Partial<Pick<Profile, "handle" | "school" | "lang" | "theme" | "calcMode" | "skin" | "title">>): Promise<Profile> {
    return this.call("PATCH", "/me", patch);
  }

  // ---- playing ---------------------------------------------------------------------------------
  begin(gameMode: GameMode): Promise<NonceGrant> {
    return this.call("POST", "/game/session-nonce", { gameMode });
  }
  async synthesize(request: SubmissionRequest): Promise<SynthesisResult> {
    try {
      return await this.call("POST", "/game/synthesize", request);
    } catch (error) {
      // The server refuses superhuman speed. A fast person only has to wait out the difference.
      const wait = error instanceof ServiceError && error.code === "TOO_FAST" ? Number(error.details.waitMs) : Number.NaN;
      if (!(wait >= 0 && wait <= 12_000)) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait + 120));
      return this.call("POST", "/game/synthesize", request);
    }
  }
  async hint(challengeNonce: string): Promise<number> {
    return (await this.call<{ hintsUsed: number }>("POST", "/game/hint", { challengeNonce })).hintsUsed;
  }
  mystery(challengeNonce: string | null): Promise<MysteryState> {
    return this.call("GET", `/game/daily-mystery${challengeNonce ? `?nonce=${encodeURIComponent(challengeNonce)}` : ""}`);
  }
  codex(): Promise<CodexState> {
    return this.call("GET", "/game/codex");
  }
  async writeTip(hash: string, text: string): Promise<readonly ChemistTip[]> {
    return (await this.call<{ tips: readonly ChemistTip[] }>("POST", `/game/codex/${encodeURIComponent(hash)}/tip`, { text })).tips;
  }

  // ---- the season --------------------------------------------------------------------------------
  leaderboard(): Promise<Leaderboard> {
    return this.call("GET", "/leaderboard/current");
  }
  ceremony(): Promise<Ceremony> {
    return this.call("GET", "/season/ceremony");
  }
  pickChallenge(molecule: string): Promise<unknown> {
    return this.call("POST", "/season/champion-pick", { molecule });
  }

  // ---- labs --------------------------------------------------------------------------------------
  visitLab(handle: string): Promise<LabVisit> {
    return this.call("GET", `/lab/${encodeURIComponent(handle)}`);
  }
  saveLab(handle: string, layout: LabLayout): Promise<LabLayout> {
    return this.call("PUT", `/lab/${encodeURIComponent(handle)}`, layout);
  }
}
