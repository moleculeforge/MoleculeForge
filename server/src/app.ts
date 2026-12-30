/** The game server: eighteen endpoints of the specification, a few helpers, and the web app itself. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { type Counters, MemoryCounters, RedisCounters } from "./adapters/counters.ts";
import { type Database, openDatabase } from "./adapters/db.ts";
import { DevOutbox, type Mailer, createMailer } from "./adapters/mail.ts";
import { MemoryRanking, type RankingIndex, RedisRanking } from "./adapters/ranking.ts";
import { ApiError } from "./api/errors.ts";
import { asRecord, cookies, networkOf, parseJson, readBody, securityHeaders, sendJson, setCookie } from "./api/http.ts";
import { certificatePage, servePage } from "./api/pages.ts";
import { Accounts, OTP_MINUTES } from "./auth/accounts.ts";
import { sign, unsign } from "./auth/crypto.ts";
import { OAuth, PROVIDERS, type ProviderEndpoints } from "./auth/oauth.ts";
import { ACCESS_SECONDS, REFRESH_SECONDS, Sessions, type Tokens } from "./auth/sessions.ts";
import { seedCatalog } from "./catalog.ts";
import { type Clock, iso, systemClock } from "./clock.ts";
import type { Config } from "./config.ts";
import { Collection } from "./game/collection.ts";
import type { Credited } from "./game/credit.ts";
import { type Caller, Play } from "./game/play.ts";
import { Board } from "./leaderboard/board.ts";
import { Seasons } from "./leaderboard/seasons.ts";
import { verifyCertificate } from "./rewards/certificates.ts";
import { type CertificateProof, type Health, type MergeResult, OAUTH_PROVIDERS, type OAuthProvider, type Session } from "../../shared/src/api.ts";

const MINUTE = 60_000;
const TICK_MS = 10_000;
const GUEST_COOKIE = "mf_guest";
const REFRESH_COOKIE = "mf_refresh";
const OAUTH_COOKIE = "mf_oauth";
const SIGNUP_COOKIE = "mf_signup";

interface Context {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly params: Readonly<Record<string, string>>;
  readonly jar: Readonly<Record<string, string>>;
  /** The signed-in user, or null. */
  readonly userId: string | null;
  body(): Promise<Record<string, unknown>>;
}
interface Route {
  readonly method: "GET" | "POST" | "PUT" | "PATCH";
  readonly pattern: RegExp;
  /** Requests a minute from one network. */
  readonly limit: number;
  readonly signedIn?: boolean;
  readonly handle: (context: Context) => Promise<unknown>;
}

export interface AppOptions {
  readonly config: Config;
  readonly clock?: Clock;
  readonly db?: Database;
  readonly ranking?: RankingIndex;
  readonly counters?: Counters;
  readonly mailer?: Mailer | null;
  readonly oauthEndpoints?: Record<OAuthProvider, ProviderEndpoints>;
  /** Timers are off in tests, which call tick() themselves. */
  readonly timers?: boolean;
}
export interface App {
  readonly server: Server;
  readonly db: Database;
  readonly seasons: Seasons;
  readonly mailer: Mailer | null;
  /** What the ten-second timer does: close a finished month and clear away what has expired. */
  tick(): Promise<void>;
  /** Wait for mail that is still on its way out. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

export async function createApp(options: AppOptions): Promise<App> {
  const { config } = options;
  const clock = options.clock ?? systemClock;
  const redis = config.redisUrl && !(options.ranking && options.counters) ? new Redis(config.redisUrl, { maxRetriesPerRequest: 2 }) : null;
  redis?.on("error", (error: Error) => console.error("Redis:", error.message));
  const db = options.db ?? (await openDatabase(config));
  const ranking = options.ranking ?? (redis ? new RedisRanking(redis) : new MemoryRanking());
  const counters = options.counters ?? (redis ? new RedisCounters(redis) : new MemoryCounters(clock));
  const mailer = options.mailer !== undefined ? options.mailer : createMailer(config);
  await seedCatalog(db);

  const sessions = new Sessions(db, clock, config.jwtSecret);
  const accounts = new Accounts({ db, clock, config, mailer, counters, sessions });
  const oauth = new OAuth(db, clock, config, options.oauthEndpoints ?? PROVIDERS);
  const seasons = new Seasons({ db, ranking, clock, certSecret: config.certSecret });
  const play = new Play({ db, clock, seasons, ranking, gameSecret: config.gameSecret });
  const board = new Board({ db, clock, seasons, ranking });
  const collection = new Collection({ db, play, seasons, board });
  await seasons.ensureActiveSeasonCurrent();

  // ---- who is asking ---------------------------------------------------------------------------
  const secure = config.secureCookies;
  const guestIdOf = (jar: Context["jar"]): string | null => (jar[GUEST_COOKIE] ? unsign(config.gameSecret, jar[GUEST_COOKIE]) : null);
  const setGuest = (response: ServerResponse, id: string | null) =>
    setCookie(response, GUEST_COOKIE, id ? sign(config.gameSecret, id) : "", { path: "/api", maxAgeSeconds: id ? 180 * 24 * 3600 : 0, secure });
  /** The signed-in user or the guest behind this request. `create` greets a newcomer with a guest pass. */
  async function caller(c: Context, create: boolean): Promise<Caller | null> {
    if (c.userId) return { kind: "user", id: c.userId };
    const known = guestIdOf(c.jar);
    if (known && (await play.guestIsOpen(known))) return { kind: "guest", id: known };
    if (!create) return null;
    const id = randomUUID();
    await play.startGuest(id);
    setGuest(c.response, id);
    return { kind: "guest", id };
  }
  const player = async (c: Context): Promise<Caller> => {
    const who = await caller(c, false);
    if (!who) throw new ApiError(401, "UNAUTHORIZED");
    return who;
  };
  /** Kept by the browser that signed up: without it, the code from the mail confirms nothing. */
  const signUpCookie = (response: ServerResponse, ticket: string | null) =>
    setCookie(response, SIGNUP_COOKIE, ticket ?? "", { path: "/api/auth", maxAgeSeconds: ticket ? OTP_MINUTES * 60 : 0, secure });
  const refreshCookie = (response: ServerResponse, token: string | null) =>
    setCookie(response, REFRESH_COOKIE, token ?? "", { path: "/api/auth", maxAgeSeconds: token ? REFRESH_SECONDS : 0, secure });
  async function session(response: ServerResponse, tokens: Tokens, merged?: MergeResult): Promise<Session> {
    refreshCookie(response, tokens.refreshToken);
    return { accessToken: tokens.accessToken, expiresInSeconds: ACCESS_SECONDS, profile: await accounts.profile(tokens.userId), ...(merged ? { merged } : {}) };
  }
  const provider = (c: Context): OAuthProvider => {
    const name = OAUTH_PROVIDERS.find((p) => p === c.params.provider);
    if (!name) throw new ApiError(404, "NOT_FOUND");
    return name;
  };
  const wantsMerge = (body: Record<string, unknown>, c: Context) => (body.mergeGuest === true ? guestIdOf(c.jar) : null);

  async function oauthCallback(c: Context, params: URLSearchParams): Promise<void> {
    const name = provider(c);
    setCookie(c.response, OAUTH_COOKIE, "", { path: "/api/auth/oauth", maxAgeSeconds: 0, secure });
    let target = "/#play/welcome";
    try {
      const identity = await oauth.finish(name, { code: params.get("code") ?? undefined, state: params.get("state") ?? undefined }, c.jar[OAUTH_COOKIE]);
      refreshCookie(c.response, (await accounts.oauthSignIn(identity, "TH")).refreshToken);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      target = "/#play/oauth-failed";
    }
    c.response.statusCode = 303;
    c.response.setHeader("Location", target);
    c.response.end();
  }

  // ---- routes ----------------------------------------------------------------------------------
  const accepted = { pending: true };
  const routes: Route[] = [
    { method: "GET", pattern: /^\/api\/health$/, limit: 600, handle: async (): Promise<Health> => ({ ok: true, email: mailer !== null, oauth: OAUTH_PROVIDERS.filter((p) => config.oauth[p]) }) },

    // 01–09: accounts
    {
      method: "POST", pattern: /^\/api\/auth\/signup$/, limit: 10, handle: async (c) => {
        signUpCookie(c.response, await accounts.signUp(await c.body(), c.jar[SIGNUP_COOKIE]));
        return accepted;
      },
    },
    {
      method: "POST", pattern: /^\/api\/auth\/verify-otp$/, limit: 10, handle: async (c) => {
        const body = await c.body();
        const guest = wantsMerge(body, c);
        const { season, value } = await play.inSeason((current) => accounts.verifyOtp(c.jar[SIGNUP_COOKIE], body, async (sql, userId) => (guest ? play.mergeGuest(sql, userId, guest, current) : null)));
        signUpCookie(c.response, null);
        return finishMerge(c, value.tokens, value.extra, season.code);
      },
    },
    { method: "POST", pattern: /^\/api\/auth\/signin$/, limit: 10, handle: async (c) => session(c.response, await accounts.signIn(await c.body())) },
    {
      method: "POST", pattern: /^\/api\/auth\/refresh$/, limit: 20, handle: async (c) => {
        const token = c.jar[REFRESH_COOKIE];
        if (!token) throw new ApiError(401, "UNAUTHORIZED");
        try {
          return await session(c.response, await sessions.rotate(token));
        } catch (error) {
          if (error instanceof ApiError) refreshCookie(c.response, null);
          throw error;
        }
      },
    },
    {
      method: "POST", pattern: /^\/api\/auth\/signout$/, limit: 60, handle: async (c) => {
        if (c.jar[REFRESH_COOKIE]) await sessions.end(c.jar[REFRESH_COOKIE]);
        refreshCookie(c.response, null);
        return { ok: true };
      },
    },
    { method: "POST", pattern: /^\/api\/auth\/forgot-password$/, limit: 5, handle: async (c) => (await accounts.forgotPassword(await c.body()), accepted) },
    { method: "POST", pattern: /^\/api\/auth\/reset-password$/, limit: 5, handle: async (c) => (await accounts.resetPassword(await c.body()), { ok: true }) },
    {
      method: "GET", pattern: /^\/api\/auth\/oauth\/(?<provider>[a-z]+)$/, limit: 15, handle: async (c) => {
        const name = provider(c);
        const { url, browserKey } = await oauth.begin(name);
        // Apple answers with a form posted from its own site, which only SameSite=None cookies accompany.
        setCookie(c.response, OAUTH_COOKIE, browserKey, { path: "/api/auth/oauth", maxAgeSeconds: 600, secure: secure || oauth.usesFormPost(name), sameSite: oauth.usesFormPost(name) ? "None" : "Lax" });
        c.response.statusCode = 302;
        c.response.setHeader("Location", url);
        c.response.end();
      },
    },
    { method: "GET", pattern: /^\/api\/auth\/oauth\/(?<provider>[a-z]+)\/callback$/, limit: 15, handle: (c) => oauthCallback(c, c.url.searchParams) },
    { method: "POST", pattern: /^\/api\/auth\/oauth\/(?<provider>apple)\/callback$/, limit: 15, handle: async (c) => oauthCallback(c, new URLSearchParams(await readBody(c.request))) },
    {
      method: "POST", pattern: /^\/api\/auth\/merge-guest$/, limit: 10, signedIn: true, handle: async (c): Promise<MergeResult> => {
        const guest = guestIdOf(c.jar);
        if (!guest) return { merged: 0, newMolecules: 0, rankedPoints: 0, stardust: 0, alreadyMerged: true };
        const { season, value } = await play.inSeason((current) => db.tx((sql) => play.mergeGuest(sql, c.userId!, guest, current)));
        await play.publishMerge(c.userId!, season.code, value.last);
        board.forget();
        setGuest(c.response, null);
        return value.result;
      },
    },

    // 10–14: the game
    { method: "POST", pattern: /^\/api\/game\/session-nonce$/, limit: 60, handle: async (c) => play.issueNonce((await caller(c, true))!, (await c.body()).gameMode) },
    {
      method: "POST", pattern: /^\/api\/game\/synthesize$/, limit: 30, handle: async (c) => {
        const body = await c.body();
        const result = await play.synthesize(await player(c), body);
        if (result.status === "SCORED" && result.rankedDelta > 0) board.forget();
        return result;
      },
    },
    { method: "POST", pattern: /^\/api\/game\/hint$/, limit: 60, handle: async (c) => play.hint(await player(c), await c.body()) },
    { method: "GET", pattern: /^\/api\/game\/daily-mystery$/, limit: 60, handle: async (c) => play.mystery(await caller(c, false), c.url.searchParams.get("nonce")) },
    { method: "GET", pattern: /^\/api\/game\/codex$/, limit: 60, handle: async (c) => collection.codex(await caller(c, false)) },
    { method: "POST", pattern: /^\/api\/game\/codex\/(?<hash>[^/]{1,300})\/tip$/, limit: 5, signedIn: true, handle: async (c) => collection.writeTip(c.userId!, c.params.hash!, await c.body()) },

    // 15–18: seasons and certificates
    { method: "GET", pattern: /^\/api\/leaderboard\/current$/, limit: 60, handle: (c) => board.current(c.userId) },
    { method: "GET", pattern: /^\/api\/season\/ceremony$/, limit: 30, signedIn: true, handle: (c) => board.ceremony(c.userId!) },
    { method: "POST", pattern: /^\/api\/season\/champion-pick$/, limit: 5, signedIn: true, handle: async (c) => board.championPick(c.userId!, await c.body()) },
    {
      method: "GET", pattern: /^\/api\/certificates\/verify\/(?<token>[^/]{1,700})$/, limit: 60, handle: async (c): Promise<CertificateProof> => {
        const facts = verifyCertificate(config.certSecret, c.params.token!);
        if (!facts) throw new ApiError(404, "CERTIFICATE_INVALID");
        return { valid: true, certId: facts.certId, season: facts.seasonCode, rank: facts.finalRank, handle: facts.chemistHandle, score: facts.totalScore, calcAccuracyPct: facts.calcAccuracyPct, issuedAt: facts.issuedAtIso };
      },
    },

    // Profile and lab
    { method: "GET", pattern: /^\/api\/me$/, limit: 60, signedIn: true, handle: (c) => accounts.profile(c.userId!) },
    { method: "PATCH", pattern: /^\/api\/me$/, limit: 30, signedIn: true, handle: async (c) => {
      const profile = await accounts.updateProfile(c.userId!, await c.body(), (kind, id) => collection.owns(c.userId!, kind, id));
      board.forget();
      return profile;
    } },
    { method: "GET", pattern: /^\/api\/lab\/(?<handle>[^/]{1,120})$/, limit: 60, handle: (c) => collection.visit(c.params.handle!) },
    { method: "PUT", pattern: /^\/api\/lab\/(?<handle>[^/]{1,120})$/, limit: 30, signedIn: true, handle: async (c) => collection.furnish(c.userId!, c.params.handle!, await c.body()) },
  ];
  if (!config.production && mailer instanceof DevOutbox) routes.push({ method: "GET", pattern: /^\/api\/dev\/outbox$/, limit: 600, handle: async () => ({ messages: mailer.messages }) });

  async function finishMerge(c: Context, tokens: Tokens, merge: { result: MergeResult; last: Credited | null } | null, seasonCode: string): Promise<Session> {
    if (merge) {
      await play.publishMerge(tokens.userId, seasonCode, merge.last);
      board.forget();
      setGuest(c.response, null);
    }
    return session(c.response, tokens, merge?.result);
  }

  // ---- one request -----------------------------------------------------------------------------
  const senderOf = (request: IncomingMessage): string => {
    const forwarded = config.trustProxy ? String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)?.trim() : "";
    return networkOf(forwarded || request.socket.remoteAddress || "?");
  };
  const publicOrigin = new URL(config.publicUrl).origin;
  function checkOrigin(request: IncomingMessage, path: string): void {
    if (request.method === "GET") return;
    const { origin } = request.headers;
    // Apple's answer is the one form that may come from elsewhere; its state proves who asked.
    if (origin === undefined || path === "/api/auth/oauth/apple/callback") return;
    if (origin !== publicOrigin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`) throw new ApiError(403, "ORIGIN");
  }

  async function api(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname;
    const candidates = routes.filter((r) => r.pattern.test(path));
    if (candidates.length === 0) throw new ApiError(404, "NOT_FOUND");
    const index = routes.findIndex((r) => r.method === request.method && r.pattern.test(path));
    if (index < 0) throw new ApiError(405, "METHOD_NOT_ALLOWED");
    const route = routes[index]!;
    checkOrigin(request, path);
    if ((await counters.hit(`rate:${index}:${senderOf(request)}`, MINUTE)) > route.limit) throw new ApiError(429, "RATE_LIMITED", { retryAfter: 60 });
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
    const userId = bearer ? await sessions.verify(bearer) : null;
    // An expired pass is refused rather than treated as a guest, so the game renews it and tries again.
    if ((bearer && !userId) || (route.signedIn && !userId)) throw new ApiError(401, "UNAUTHORIZED");
    const params = Object.fromEntries(Object.entries(route.pattern.exec(path)!.groups ?? {}).map(([k, v]) => [k, decode(v)]));
    const value = await route.handle({
      request, response, url, params, userId, jar: cookies(request),
      body: async () => asRecord(parseJson(await readBody(request))),
    });
    if (!response.writableEnded) sendJson(response, 200, value);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    securityHeaders(response, config.production);
    try {
      const url = URL.parse(request.url ?? "/", "http://server");
      if (!url) throw new ApiError(400, "BAD_REQUEST");
      if (url.pathname.startsWith("/api/")) return await api(request, response, url);
      if (request.method !== "GET" && request.method !== "HEAD") throw new ApiError(405, "METHOD_NOT_ALLOWED");
      const certificate = /^\/verify\/([^/]{1,700})$/.exec(url.pathname);
      if (certificate) return certificatePage(response, verifyCertificate(config.certSecret, decode(certificate[1]!)));
      servePage(response, config.webRoot, decode(url.pathname));
    } catch (error) {
      // Whoever leaves while still sending gets no answer, and that is no fault of the server's.
      if (response.headersSent || (request.destroyed && !request.complete)) return void response.destroy();
      if (error instanceof ApiError) {
        if (error.status === 429) response.setHeader("Retry-After", "60");
        return sendJson(response, error.status, { error: error.code, ...error.details });
      }
      console.error(`${request.method} ${request.url?.split("?")[0]}`, error);
      sendJson(response, 500, { error: "INTERNAL" });
    }
  }

  // ---- housekeeping ----------------------------------------------------------------------------
  let lastSweep = 0;
  async function tick(): Promise<void> {
    await seasons.ensureActiveSeasonCurrent();
    const now = clock();
    // Without Redis, scores written by another server on the same database appear at the next tick.
    if (db.dialect === "postgres" && !redis) await seasons.reindex();
    if (now - lastSweep < 3_600_000) return;
    lastSweep = now;
    await db.run(
      "DELETE FROM workspace_challenge_nonces WHERE expires_at < $1 AND NOT EXISTS (SELECT 1 FROM user_syntheses_audit_log a WHERE a.challenge_nonce = workspace_challenge_nonces.nonce_token)", [iso(now - 24 * 3_600_000)]);
    await db.run("DELETE FROM auth_refresh_tokens WHERE expires_at < $1", [iso(now)]);
    // A guest who has built nothing leaves nothing behind.
    await db.run(
      `DELETE FROM workspace_challenge_nonces WHERE game_mode = 'GUEST_SESSION' AND consumed_at IS NULL AND server_issued_at < $1
       AND NOT EXISTS (SELECT 1 FROM workspace_challenge_nonces r WHERE r.user_or_guest_id = workspace_challenge_nonces.user_or_guest_id AND r.game_mode <> 'GUEST_SESSION')`, [iso(now - 2 * 24 * 3_600_000)]);
  }

  const server = createServer((request, response) => void handle(request, response));
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  const timer = options.timers === false ? null : setInterval(() => void tick().catch((error: unknown) => console.error("tick failed:", error)), TICK_MS);
  timer?.unref();

  return {
    server, db, seasons, mailer, tick, idle: () => accounts.idle(),
    close: async () => {
      if (timer) clearInterval(timer);
      if (server.listening) {
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
      }
      await accounts.idle();
      await ranking.close();
      if (redis && redis.status !== "end") redis.disconnect();
      await db.close();
    },
  };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) throw new ApiError(400, "BAD_REQUEST");
    throw error;
  }
}
