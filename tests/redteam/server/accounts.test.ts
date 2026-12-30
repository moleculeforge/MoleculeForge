/** Sign-up, codes, passwords, limits, single sign-on, hints and the settings a server starts with. */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, get, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PROVIDERS } from "../../../server/src/auth/oauth.ts";
import { networkOf } from "../../../server/src/api/http.ts";
import { loadConfig } from "../../../server/src/config.ts";
import type { CodexState, Health, Leaderboard, MysteryState, Profile, Session } from "../../../shared/src/api.ts";
import { ALBUMS } from "../../../shared/src/albums.ts";
import { catalog, draw, known } from "../../game/support.ts";
import { PASSWORD, World, proAnswer, testConfig } from "./support.ts";

let world: World;
const addressOf = (handle: string) => `${Buffer.from(handle).toString("hex")}@example.org`;
/** The code in the newest mail to an address, and one that is certainly wrong. */
const codeFor = (email: string) => world.outbox.messages.find((m) => m.to === email)!.text.match(/\b\d{6}\b/)![0];
const other = (code: string) => (code === "000000" ? "000001" : "000000");
beforeAll(async () => {
  world = await World.open();
});
afterAll(() => world.close());

describe("passwords and codes", () => {
  it("does not reveal which addresses have an account", async () => {
    await world.player("Known-One");
    const email = `${Buffer.from("Known-One").toString("hex")}@example.org`;
    const again = await world.visitor().post("/api/auth/signup", { handle: "Another", email, password: PASSWORD, lang: "EN" });
    const fresh = await world.visitor().post("/api/auth/signup", { handle: "Fresh-One", email: "fresh@example.org", password: PASSWORD, lang: "EN" });
    expect(again).toMatchObject({ status: 200, body: fresh.body });
    expect(world.outbox.messages.find((m) => m.to === email)!.text).not.toMatch(/\b\d{6}\b/);
    for (const address of [email, "nobody@example.org"]) expect(await world.visitor().post("/api/auth/forgot-password", { email: address })).toMatchObject({ status: 200, body: { pending: true } });
    const wrong = await world.visitor().post("/api/auth/signin", { identifier: email, password: "wrong" });
    const nobody = await world.visitor().post("/api/auth/signin", { identifier: "nobody@example.org", password: "wrong" });
    expect(wrong).toMatchObject({ status: 401, body: nobody.body });
  });
  it("limits guesses at a one-time code and lets it expire", async () => {
    const v = world.visitor();
    const form = { handle: "Guesser", email: "guess@example.org", password: PASSWORD };
    const verify = async (otp: string) => (await v.post("/api/auth/verify-otp", { email: form.email, otp })).body.error;
    await v.post("/api/auth/signup", form);
    const right = codeFor(form.email);
    for (let i = 0; i < 5; i++) expect(await verify(other(right))).toBe("OTP_INVALID");
    expect(await verify(right)).toBe("OTP_EXPIRED");
    // Another code replaces the first and works for ten minutes, once.
    await v.post("/api/auth/signup", form);
    world.now += 11 * 60_000;
    expect(await verify(codeFor(form.email))).toBe("OTP_EXPIRED");
    await v.post("/api/auth/signup", form);
    expect(await verify(right)).toBe("OTP_INVALID");
    expect(await verify(codeFor(form.email))).toBeUndefined();
    expect(await verify(codeFor(form.email))).toBe("OTP_EXPIRED");
  });
  it("opens the account of whoever typed the code, not of somebody who signed up with the same address", async () => {
    const [owner, stranger] = [world.visitor(), world.visitor()];
    const email = "wanted@example.org";
    await owner.post("/api/auth/signup", { handle: "Real-Owner", email, password: PASSWORD });
    const first = codeFor(email);
    await stranger.post("/api/auth/signup", { handle: "Trap-Setter", email, password: "the stranger's password" });
    const second = codeFor(email);
    // The owner finds both mails and types the newer code; it belongs to the other browser.
    expect((await owner.post("/api/auth/verify-otp", { email, otp: second })).body.error).toBe(first === second ? undefined : "OTP_INVALID");
    expect((await world.visitor().post("/api/auth/verify-otp", { email, otp: second })).body.error).toBe("OTP_EXPIRED");
    expect((await owner.post<Session>("/api/auth/verify-otp", { email, otp: first })).body.profile.handle).toBe("Real-Owner");
    expect((await world.visitor().post("/api/auth/signin", { identifier: email, password: "the stranger's password" })).status).toBe(401);
    expect((await world.visitor().post("/api/auth/signin", { identifier: email, password: PASSWORD })).status).toBe(200);
    // Even with the right code, the stranger's sign-up comes too late.
    expect(await stranger.post("/api/auth/verify-otp", { email, otp: second })).toMatchObject({ status: 409, body: { error: "ACCOUNT_EXISTS" } });
  });
  it("keeps no name for a sign-up that is never confirmed", async () => {
    const [slow, quick] = [world.visitor(), world.visitor()];
    await slow.post("/api/auth/signup", { handle: "Popular", email: "slow@example.org", password: PASSWORD });
    await quick.signUp("Popular");
    expect(await slow.post("/api/auth/verify-otp", { email: "slow@example.org", otp: codeFor("slow@example.org") })).toMatchObject({ status: 409, body: { error: "HANDLE_TAKEN" } });
    expect(await world.app.db.get("SELECT id FROM users WHERE email = $1", ["slow@example.org"])).toBeUndefined();
  });
  it("runs out of guesses alike for an address with an account and one without", async () => {
    await world.player("Has-Account");
    const attempts = async (email: string, handle: string) => {
      const v = world.visitor();
      await v.post("/api/auth/signup", { handle, email, password: PASSWORD });
      const errors = [];
      for (let i = 0; i < 6; i++) errors.push((await v.post("/api/auth/verify-otp", { email, otp: "12345a".replace("a", String(i)) })).body.error);
      return { errors, cookies: v.setCookies.map((c) => c.replace(/=[^;]*/, "")) };
    };
    const [known, unknown] = [await attempts(addressOf("Has-Account"), "Prober-One"), await attempts("unknown@example.org", "Prober-Two")];
    expect(known).toEqual(unknown);
    expect(known.errors).toEqual([...new Array(5).fill("OTP_INVALID"), "OTP_EXPIRED"]);
  });
  it("sends one address only a few mails, whoever asks and whether or not it has an account", async () => {
    await world.player("Mailbox");
    world.now += 24 * 3_600_000;
    for (const [email, tag] of [[addressOf("Mailbox"), "K"], ["empty-box@example.org", "U"]] as const) {
      const before = world.outbox.messages.filter((m) => m.to === email).length;
      const answers = [];
      for (let i = 0; i < 7; i++) answers.push(await world.visitor().post(i % 2 ? "/api/auth/forgot-password" : "/api/auth/signup", { handle: `Flood-${tag}${i}x`, email, password: PASSWORD }));
      expect(answers.map((a) => a.status), email).toEqual([200, 200, 200, 200, 200, 429, 429]);
      expect(answers[6]!.body.error).toBe("MAIL_LIMIT");
      await world.app.idle();
      expect(world.outbox.messages.filter((m) => m.to === email).length - before, email).toBeLessThanOrEqual(5);
    }
  });
  it("answers a forgotten password before it knows whether there is an account", async () => {
    const failing = { kind: "smtp" as const, send: () => Promise.reject(new Error("the mail server is down")) };
    const shop = await World.open({ mailer: failing });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await shop.app.db.run("INSERT INTO users (id, chemist_handle, handle_skeleton, email, email_verified) VALUES ($1, 'Someone', 'someone', 'someone@example.org', TRUE)", [randomUUID()]);
      for (const email of ["someone@example.org", "nobody@example.org"]) expect(await shop.visitor().post("/api/auth/forgot-password", { email })).toMatchObject({ status: 200, body: { pending: true } });
      await shop.app.idle();
      expect(log).toHaveBeenCalledTimes(1);
      // A sign-up says that the mail did not go out: for both alike.
      for (const email of ["someone@example.org", "nobody@example.org"]) expect(await shop.visitor().post("/api/auth/signup", { handle: "Patient-One", email, password: PASSWORD })).toMatchObject({ status: 503, body: { error: "MAIL_FAILED" } });
    } finally {
      log.mockRestore();
      await shop.close();
    }
  });
  it("slows down password guessing for one account, from any address", async () => {
    await world.player("Target");
    for (let i = 0; i < 5; i++) expect((await world.visitor().post("/api/auth/signin", { identifier: "Target", password: `guess ${i}` })).status).toBe(401);
    expect((await world.visitor().post("/api/auth/signin", { identifier: "target", password: PASSWORD })).status).toBe(429);
    world.now += 1001;
    expect((await world.visitor().post("/api/auth/signin", { identifier: "target", password: PASSWORD })).status).toBe(200);
  });
  it("resets a password once and signs every device out", async () => {
    const p = await world.player("Forgetful");
    const email = `${Buffer.from("Forgetful").toString("hex")}@example.org`;
    await p.post("/api/auth/forgot-password", { email });
    await world.app.idle();
    const token = /#play\/reset\/([\w-]+)/.exec(world.outbox.messages.find((m) => m.to === email)!.text)![1]!;
    expect(await world.app.db.get("SELECT nonce_token FROM workspace_challenge_nonces WHERE nonce_token LIKE $1", [`%${token}%`])).toBeUndefined();
    expect((await p.post("/api/auth/reset-password", { token, password: "short" })).body.error).toBe("PASSWORD_WEAK");
    expect((await p.post("/api/auth/reset-password", { token, password: "a brand new password" })).status).toBe(200);
    expect((await p.post("/api/auth/reset-password", { token, password: "a second new password" })).body.error).toBe("RESET_INVALID");
    p.token = null;
    expect((await p.post("/api/auth/refresh")).status).toBe(401);
    expect((await world.visitor().post("/api/auth/signin", { identifier: email, password: PASSWORD })).status).toBe(401);
    expect((await world.visitor().post("/api/auth/signin", { identifier: email, password: "a brand new password" })).status).toBe(200);
  });
  it("signs out, and refuses expired and foreign tokens", async () => {
    const p = await world.player("Leaver");
    const cookie = p.cookies.get("mf_refresh")!;
    await p.post("/api/auth/signout");
    expect(p.cookies.has("mf_refresh")).toBe(false);
    p.cookies.set("mf_refresh", cookie);
    const token = p.token!;
    p.token = null;
    expect((await p.post("/api/auth/refresh")).status).toBe(401);
    p.token = token;
    expect((await p.get("/api/me")).status).toBe(200);
    world.now += 16 * 60_000;
    expect((await p.get("/api/me")).status).toBe(401);
    p.token = `${token.slice(0, -3)}abc`;
    expect((await p.get("/api/me")).status).toBe(401);
    p.token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject("someone").setIssuer("moleculeforge").setAudience("moleculeforge").setIssuedAt().setExpirationTime("1h").sign(Buffer.from("x".repeat(32)));
    expect((await p.get("/api/me")).status).toBe(401);
  });
  it("limits requests from one address and refuses other sites", async () => {
    const v = world.visitor();
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await v.post("/api/auth/signin", { identifier: `user${i}`, password: "x" })).status);
    expect(statuses).toEqual([...new Array(10).fill(401), 429, 429]);
    const evil = await world.visitor().send("POST", "/api/auth/refresh", {}, { origin: "https://evil.example" });
    expect(evil).toMatchObject({ status: 403, body: { error: "ORIGIN" } });
    expect((await world.visitor().send("DELETE", "/api/me")).status).toBe(405);
    expect((await world.visitor().get("/api/nothing")).status).toBe(404);
  });
  it("counts an IPv6 customer as one, whatever address they use", async () => {
    const v = world.visitor();
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      v.address = `2001:db8:77:1:${i.toString(16)}::${(i * 977).toString(16)}`;
      statuses.push((await v.post("/api/auth/signin", { identifier: `six${i}`, password: "x" })).status);
    }
    expect(statuses).toEqual([...new Array(10).fill(401), 429, 429]);
    v.address = "2001:db8:77:2::1";
    expect((await v.post("/api/auth/signin", { identifier: "neighbour", password: "x" })).status).toBe(401);
    const cases: Record<string, string> = {
      "203.0.113.9": "203.0.113.9", "203.0.113.9:52011": "203.0.113.9", "::ffff:203.0.113.9": "203.0.113.9", "::ffff:cb00:7109": "203.0.113.9", "[2001:DB8::1]:443": "2001:db8:0:0::/64",
      "2001:db8:1:2:3:4:5:6": "2001:db8:1:2::/64", "2001:0db8:0001:0002::9": "2001:db8:1:2::/64", "fe80::1%eth0": "fe80:0:0:0::/64", "::1": "0:0:0:0::/64", "64:ff9b::192.0.2.1": "64:ff9b:0:0::/64", "?": "?",
    };
    for (const [address, network] of Object.entries(cases)) expect(networkOf(address), address).toBe(network);
  });
  it("keeps nothing about somebody who only looks, and forgets a guest who builds nothing", async () => {
    const guests = async () => Number((await world.app.db.get("SELECT COUNT(*) AS n FROM workspace_challenge_nonces WHERE game_mode = 'GUEST_SESSION'"))!.n);
    const before = await guests();
    const looker = world.visitor();
    expect((await looker.get<CodexState>("/api/game/codex")).body).toMatchObject({ cards: [], stardust: 0, quests: [] });
    expect((await looker.get("/api/game/daily-mystery")).status).toBe(200);
    expect(looker.cookies.size).toBe(0);
    expect(await guests()).toBe(before);
    const [idle, busy] = [world.visitor(), world.visitor()];
    await idle.nonce();
    await busy.make("water");
    expect(await guests()).toBe(before + 2);
    world.now += 3 * 24 * 3_600_000;
    await world.app.tick();
    expect((await busy.get<CodexState>("/api/game/codex")).body.cards).toHaveLength(1);
    expect(await guests()).toBe(1);
    // Their cookie still opens a new challenge.
    await idle.nonce();
  });
});

describe("profile, hints, albums and the mystery", () => {
  it("changes settings and accepts only what was earned", async () => {
    const p = await world.player("Settings", { lang: "EN" });
    expect((await p.send<Profile>("PATCH", "/api/me", { theme: "cozy-botanical", calcMode: "PRO", lang: "TH" })).body).toMatchObject({ theme: "cozy-botanical", calcMode: "PRO", lang: "TH" });
    expect((await p.send("PATCH", "/api/me", { skin: "AURORA_GEM" })).status).toBe(403);
    expect((await p.send("PATCH", "/api/me", { title: "R11_RIBBON_CALCULATOR" })).status).toBe(403);
    expect((await p.send("PATCH", "/api/me", { handle: "Renamed" })).status).toBe(403);
    const joy = ALBUMS.find((a) => a.code === "MOLECULES_OF_JOY")!;
    let last;
    for (const m of joy.molecules) last = await p.make(m, { gameMode: "ZEN_SANDBOX" });
    expect(last).toMatchObject({ albumsCompleted: ["MOLECULES_OF_JOY"], rankedDelta: 0 });
    await p.renew();
    expect((await p.send<Profile>("PATCH", "/api/me", { skin: "COZY_WOODEN" })).body.skin).toBe("COZY_WOODEN");
    expect((await p.get<CodexState>("/api/game/codex")).body.owned).toContain("SKIN_COZY_WOODEN");
    expect((await p.get<Leaderboard>("/api/leaderboard/current")).body.me).toBeNull();
  });
  it("counts hints and failed drawings itself", async () => {
    const p = await world.player("Hinted");
    const nonce = await p.nonce();
    for (let i = 1; i <= 3; i++) expect((await p.post("/api/game/hint", { challengeNonce: nonce })).body).toEqual({ hintsUsed: i });
    expect((await p.post("/api/game/hint", { challengeNonce: nonce })).body.error).toBe("HINTS_USED_UP");
    world.now += 60_000;
    expect((await p.submit(draw({ atoms: "C H", bonds: "0-1" }), nonce)).body).toMatchObject({ status: "INVALID", invalidRetries: 1 });
    expect((await p.submit("water", nonce)).body).toMatchObject({ score: { precision: 0.97, autonomy: 0.85 } });
  });
  it("shows the next clue early for the price of a hint", async () => {
    const p = await world.player("Clue-Buyer");
    const nonce = await p.nonce("DAILY_MYSTERY");
    const clues = async () => (await p.get<MysteryState>(`/api/game/daily-mystery?nonce=${nonce}`)).body.clues.length;
    expect(await clues()).toBe(1);
    await p.post("/api/game/hint", { challengeNonce: nonce });
    expect(await clues()).toBe(2);
    world.now += 26_000;
    expect(await clues()).toBe(3);
  });
  it("counts first tries once a month for each molecule", async () => {
    const p = await world.player("Calculator");
    await p.make("water", { calc: proAnswer(known("water")) });
    for (let i = 0; i < 3; i++) await p.make("water", { calc: proAnswer(known("water")) });
    await p.make("methane");
    expect((await p.get<Leaderboard>("/api/leaderboard/current")).body.me).toMatchObject({ calcPct: 100, molecules: 2 });
    expect(await world.app.db.get("SELECT total_calc_attempts AS a, first_try_calc_correct AS c FROM season_leaderboard_scores s JOIN users u ON u.id = s.user_id WHERE u.chemist_handle = 'Calculator'")).toEqual({ a: 1, c: 1 });
  });
  it("sends the transcript at fifty molecules", async () => {
    const p = await world.player("Collector");
    const easy = catalog.entries.filter((e) => e.heavy <= 14).slice(0, 50);
    expect(easy).toHaveLength(50);
    for (const [i, e] of easy.entries()) {
      if (i % 12 === 0) await p.renew();
      await p.make(e.key, { gameMode: "ZEN_SANDBOX" });
    }
    await p.renew();
    const { body } = await p.get<{ history: { key: string }[] }>("/api/season/ceremony");
    expect(body.history.map((r) => r.key)).toEqual(["R02_MASTERY_TRANSCRIPT"]);
  });
});

describe("single sign-on", () => {
  let provider: Server;
  let sso: World;
  let claims: Record<string, unknown> = {};
  let exchanged: URLSearchParams | null = null;
  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const apple = await generateKeyPair("ES256", { extractable: true });
    const { exportPKCS8 } = await import("jose");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
    provider = createServer((request, response) => {
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/keys") return void response.end(JSON.stringify({ keys: [jwk] }));
      let text = "";
      request.on("data", (c: Buffer) => (text += c.toString()));
      request.on("end", () => {
        exchanged = new URLSearchParams(text);
        const now = Math.floor(sso.now / 1000);
        void new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuedAt(now).setExpirationTime(now + 600).sign(privateKey).then((id_token) => response.end(JSON.stringify({ id_token })));
      });
    });
    await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
    const at = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    const endpoint = (p: keyof typeof PROVIDERS) => ({ ...PROVIDERS[p], token: `${at}/token`, keys: `${at}/keys` });
    sso = await World.open({
      config: testConfig({ oauth: { google: { clientId: "g-client", clientSecret: "g" }, microsoft: { clientId: "m-client", clientSecret: "m" }, apple: { clientId: "a-client", clientSecret: await exportPKCS8(apple.privateKey), teamId: "TEAM", keyId: "KEY" } } }),
      oauthEndpoints: { google: endpoint("google"), microsoft: endpoint("microsoft"), apple: endpoint("apple") },
    });
  });
  afterAll(async () => {
    await sso.close();
    await new Promise((done) => provider.close(done));
  });

  async function enter(name: "google" | "microsoft" | "apple", identity: Record<string, unknown>, tamper: { state?: string; nonce?: string } = {}) {
    const v = sso.visitor();
    const begin = await v.get(`/api/auth/oauth/${name}`);
    expect(begin.status).toBe(302);
    const url = new URL(begin.headers.get("location")!);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    claims = { iss: name === "microsoft" ? "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0" : `https://${name === "google" ? "accounts.google.com" : "appleid.apple.com"}`, aud: `${name[0]}-client`, nonce: tamper.nonce ?? url.searchParams.get("nonce"), ...identity };
    const state = tamper.state ?? url.searchParams.get("state")!;
    const back = name === "apple"
      ? await v.send("POST", "/api/auth/oauth/apple/callback", `code=abc&state=${state}`, { "content-type": "application/x-www-form-urlencoded", origin: "https://appleid.apple.com" })
      : await v.get(`/api/auth/oauth/${name}/callback?code=abc&state=${state}`);
    expect(back.status).toBe(303);
    return { v, target: back.headers.get("location") };
  }

  it("creates an account, comes back to it, and lets the made-up handle be changed once", async () => {
    const { v, target } = await enter("google", { sub: "g1", email: "g1@example.org", email_verified: true });
    expect(target).toBe("/#play/welcome");
    expect(exchanged!.get("code_verifier")!.length).toBeGreaterThan(42);
    await v.renew();
    const me = (await v.get<Profile>("/api/me")).body;
    expect(me).toMatchObject({ handleTemporary: true });
    expect((await v.send<Profile>("PATCH", "/api/me", { handle: "Googler" })).body).toMatchObject({ handle: "Googler", handleTemporary: false });
    expect((await v.send("PATCH", "/api/me", { handle: "Googler2" })).status).toBe(403);
    const again = await enter("google", { sub: "g1", email: "g1@example.org", email_verified: true });
    await again.v.renew();
    expect((await again.v.get<Profile>("/api/me")).body.handle).toBe("Googler");
  });
  it("joins an existing account only through a confirmed address", async () => {
    const owner = await sso.player("Mail-Owner");
    const email = `${Buffer.from("Mail-Owner").toString("hex")}@example.org`;
    const joined = await enter("google", { sub: "g2", email, email_verified: true });
    await joined.v.renew();
    expect((await joined.v.get<Profile>("/api/me")).body.handle).toBe(owner.handle);
    // Microsoft does not confirm addresses: the same claim there opens a separate account.
    const other = await enter("microsoft", { sub: "m1", email, email_verified: true });
    await other.v.renew();
    expect((await other.v.get<Profile>("/api/me")).body).toMatchObject({ handleTemporary: true });
    // An unconfirmed account set as a trap is replaced, not joined.
    await sso.visitor().post("/api/auth/signup", { handle: "Trapper", email: "victim@example.org", password: PASSWORD });
    const victim = await enter("apple", { sub: "a1", email: "victim@example.org", email_verified: "true" });
    await victim.v.renew();
    expect((await victim.v.get<Profile>("/api/me")).body.handleTemporary).toBe(true);
    expect(exchanged!.get("client_secret")!.split(".")).toHaveLength(3);
    expect((await sso.visitor().post("/api/auth/signin", { identifier: "victim@example.org", password: PASSWORD })).status).toBe(401);
  });
  it("refuses forged states, nonces, issuers and audiences", async () => {
    const good = { sub: "x", email: "x@example.org", email_verified: true };
    expect((await enter("google", good, { state: "made-up" })).target).toBe("/#play/oauth-failed");
    expect((await enter("google", good, { nonce: "other" })).target).toBe("/#play/oauth-failed");
    expect((await enter("google", { ...good, iss: "https://evil.example" })).target).toBe("/#play/oauth-failed");
    expect((await enter("google", { ...good, aud: "someone-else" })).target).toBe("/#play/oauth-failed");
    expect((await enter("microsoft", { ...good, iss: "https://login.microsoftonline.com.evil.example/x/v2.0" })).target).toBe("/#play/oauth-failed");
    // Without the browser's cookie the answer belongs to someone else.
    const v = sso.visitor();
    const url = new URL((await v.get("/api/auth/oauth/google")).headers.get("location")!);
    expect((await sso.visitor().get(`/api/auth/oauth/google/callback?code=abc&state=${url.searchParams.get("state")}`)).headers.get("location")).toBe("/#play/oauth-failed");
    expect((await sso.visitor().get<Health>("/api/health")).body.oauth).toEqual(["google", "apple", "microsoft"]);
    expect((await world.visitor().get("/api/auth/oauth/google")).body.error).toBe("OAUTH_UNAVAILABLE");
  });
});

describe("settings", () => {
  const folder = mkdtempSync(join(tmpdir(), "mf-config-"));
  afterAll(() => rmSync(folder, { recursive: true }));
  it("makes and keeps its own secrets in development", () => {
    const file = join(folder, ".env.local");
    const first = loadConfig({}, file);
    expect(first).toMatchObject({ production: false, host: "127.0.0.1", databaseUrl: undefined });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(first.jwtSecret.length).toBeGreaterThanOrEqual(43);
    expect(new Set([first.jwtSecret, first.certSecret, first.gameSecret]).size).toBe(3);
    expect(loadConfig({}, file)).toEqual(first);
    writeFileSync(file, readFileSync(file, "utf8").split("\n").filter((l) => !l.startsWith("GAME")).join("\n"));
    const third = loadConfig({}, file);
    expect(third.jwtSecret).toBe(first.jwtSecret);
    expect(third.gameSecret).not.toBe(first.gameSecret);
  });
  it("refuses to start in production without secrets or https", () => {
    const file = join(folder, "never.local");
    const keys = { JWT_SECRET: "j".repeat(32), CERT_HMAC_SECRET: "c".repeat(32), GAME_HMAC_SECRET: "g".repeat(32) };
    expect(() => loadConfig({ NODE_ENV: "production", PUBLIC_URL: "https://game.example" }, file)).toThrow(/JWT_SECRET, CERT_HMAC_SECRET, GAME_HMAC_SECRET/);
    expect(() => loadConfig({ NODE_ENV: "production", PUBLIC_URL: "https://game.example", ...keys, JWT_SECRET: "short" }, file)).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ NODE_ENV: "production", ...keys }, file)).toThrow(/https/);
    expect(existsSync(file)).toBe(false);
    expect(loadConfig({ NODE_ENV: "production", PUBLIC_URL: "https://game.example/", ...keys, COOKIE_SECURE: "0" }, file)).toMatchObject({ secureCookies: true, publicUrl: "https://game.example" });
  });
  it("hands the development outbox back newest first, so a second code is the one that is read", async () => {
    const email = "twice@example.org";
    await world.visitor().post("/api/auth/signup", { handle: "TwiceOver", email, password: PASSWORD });
    await world.app.idle();
    const first = codeFor(email);
    await world.visitor().post("/api/auth/signup", { handle: "TwiceOver", email, password: PASSWORD });
    await world.app.idle();
    const second = codeFor(email);
    expect(second, "the newer letter is the one a reader finds first").not.toBe(first);
    const { body } = await world.visitor().get<{ messages: { to: string; at: string }[] }>("/api/dev/outbox");
    const times = body.messages.map((message) => message.at);
    expect([...times].sort().reverse(), "newest first").toEqual(times);
    const mine = body.messages.filter((message) => message.to === email).map((message) => Date.parse(message.at));
    expect(mine[0], "the first letter of an address is its newest").toBe(Math.max(...mine));
  });
  it("has no outbox in production, and says so when mail is missing", async () => {
    const live = await World.open({ config: testConfig({ production: true, publicUrl: "https://game.example" }) });
    expect((await live.visitor().get("/api/dev/outbox")).status).toBe(404);
    await live.close();
    const mute = await World.open({ config: testConfig({ production: true, publicUrl: "https://game.example" }), mailer: null });
    expect((await mute.visitor().get("/api/health")).body).toEqual({ ok: true, email: false, oauth: [] });
    expect(await mute.visitor().post("/api/auth/signup", { handle: "Nobody", email: "a@example.org", password: PASSWORD })).toMatchObject({ status: 503, body: { error: "MAIL_UNAVAILABLE" } });
    expect((await world.visitor().get("/api/dev/outbox")).status).toBe(200);
    await mute.close();
  });
  it("serves the web app with the tag that announces the server, and nothing outside its folder", async () => {
    writeFileSync(join(folder, "index.html"), "<!doctype html><html><head><title>x</title></head><body></body></html>");
    writeFileSync(join(folder, "app.js"), "1");
    const w = await World.open({ config: testConfig({ webRoot: folder }) });
    const page = await w.visitor().get<{ text: string }>("/");
    expect(page.body.text).toContain('<meta name="mf-game-api" content="/api">');
    expect((await w.visitor().get("/app.js")).headers.get("content-type")).toContain("text/javascript");
    for (const path of ["/../package.json", "/%2e%2e/package.json", "/.env.local", "/%2e%2e%2fpackage.json", "/nothing"]) expect((await w.visitor().get(path)).status, path).toBe(404);
    await w.close();
  });
  it("takes neither nonsense nor visitors who leave for faults of its own", async () => {
    const complaint = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const path of ["/%E0%A4%A", "//", "//["]) expect((await world.visitor().get(path)).status, path).toBe(400);
    const half = request(`${world.base}/api/auth/signup`, { method: "POST", headers: { "Content-Length": 500 } });
    const left = once(half, "error");
    half.write('{"handle":');
    const [, response] = (await once(world.app.server, "request")) as [IncomingMessage, ServerResponse];
    half.destroy(new Error("changed their mind"));
    await Promise.all([left, once(response, "close")]);
    expect((await world.visitor().get("/api/health")).status).toBe(200);
    expect(complaint).not.toHaveBeenCalled();
    complaint.mockRestore();
  });
  it("says how long a file is, and lets go of it when the visitor leaves halfway", async () => {
    // Two of the page's own programs fetch the chemistry engine at the same time. Without the length, a private window
    // of Chromium has both share one download, which then breaks off as too large for its cache: no engine.
    const file = join(folder, "engine.wasm");
    writeFileSync(file, "");
    truncateSync(file, 50_000_000);
    const w = await World.open({ config: testConfig({ webRoot: folder }) });
    // Linux says which files a process has open, and it is where the server runs.
    const open = (): string[] => (existsSync("/proc/self/fd") ? readdirSync("/proc/self/fd").map((fd) => `/proc/self/fd/${fd}`).filter((fd) => existsSync(fd)).map((fd) => readlinkSync(fd)) : []);
    for (let visit = 0; visit < 5; visit++) {
      const [response] = (await once(get(`${w.base}/engine.wasm`), "response")) as [IncomingMessage];
      expect(response.headers["content-length"]).toBe("50000000");
      await once(response, "data");
      response.destroy();
    }
    await expect.poll(() => open().filter((path) => path === file)).toEqual([]);
    await w.close();
  });
  it("outlives a file that cannot be read", async () => {
    const complaint = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Linux has one that is there and gives an error when it is read. Elsewhere it is missing.
    const w = await World.open({ config: testConfig({ webRoot: "/proc/self" }) });
    expect([404, "broken off"]).toContain(await fetch(`${w.base}/mem`).then((response) => response.status, () => "broken off"));
    expect((await w.visitor().get("/api/health")).status).toBe(200);
    expect(complaint.mock.calls.flat().every((words) => /mem|EIO/.test(String(words)))).toBe(true);
    complaint.mockRestore();
    await w.close();
  });
});
