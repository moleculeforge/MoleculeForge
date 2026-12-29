/** Starts the real server on a random port with its own clock, and plays against it over HTTP. */
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { type App, type AppOptions, createApp } from "../../../server/src/app.ts";
import { SqliteDatabase } from "../../../server/src/adapters/db.ts";
import { DevOutbox } from "../../../server/src/adapters/mail.ts";
import type { Config } from "../../../server/src/config.ts";
import type { Session, SynthesisResult, SynthesisScored } from "../../../shared/src/api.ts";
import type { Snapshot } from "../../../shared/src/graph.ts";
import { type GameMode, encodeGraph, identify } from "../../../shared/src/submission.ts";
import { catalog, known } from "../../game/support.ts";

export const testConfig = (extra: Partial<Config> = {}): Config => ({
  production: false, host: "127.0.0.1", port: 0, publicUrl: "http://localhost:8787", trustProxy: true, secureCookies: true, sqlitePath: ":memory:", mailFrom: "test@example.org", oauth: {},
  jwtSecret: randomBytes(32).toString("hex"), certSecret: randomBytes(32).toString("hex"), gameSecret: randomBytes(32).toString("hex"), webRoot: "/nonexistent", ...extra,
});

/** 12 December 2026, noon in Bangkok. */
export const START = Date.UTC(2026, 11, 12, 5);
export interface Reply<T = Record<string, unknown>> {
  readonly status: number;
  readonly body: T;
  readonly headers: Headers;
}

export class World {
  now = START;
  readonly app: App;
  base: string;
  readonly outbox: DevOutbox;
  private addresses = 0;
  private readonly clock: { now: number; live: boolean };
  private constructor(app: App, base: string, outbox: DevOutbox, clock: { now: number; live: boolean }) {
    this.app = app;
    this.base = base;
    this.outbox = outbox;
    this.clock = clock;
    Object.defineProperty(this, "now", { get: () => clock.now, set: (v: number) => (clock.now = v) });
  }
  static async open({ startAt = START, ...options }: Partial<AppOptions> & { config?: Config; startAt?: number } = {}): Promise<World> {
    const clock = { now: startAt, live: false };
    const outbox = new DevOutbox();
    const app = await createApp({ config: testConfig(), clock: () => (clock.live ? Date.now() : clock.now), db: options.db ?? new SqliteDatabase(":memory:"), mailer: outbox, timers: false, ...options });
    await new Promise<void>((done) => app.server.listen(options.config?.port ?? 0, "127.0.0.1", done));
    return new World(app, `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, outbox, clock);
  }
  close(): Promise<void> {
    return this.app.close();
  }
  /** Moves to the port its visitors know. A world still being built answers elsewhere, so that nobody walks into half of it. */
  async moveTo(port: number): Promise<void> {
    const { server } = this.app;
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    this.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  /** From now on the clock on the wall counts. */
  live(): void {
    this.clock.live = true;
  }
  /** Someone at their own network address, with their own cookies. */
  visitor(): Visitor {
    this.addresses++;
    return new Visitor(this, `10.0.${this.addresses >> 8}.${this.addresses & 255}`);
  }
  async player(handle: string, extra: Record<string, unknown> = {}): Promise<Visitor> {
    const v = this.visitor();
    await v.signUp(handle, extra);
    return v;
  }
}

export const PASSWORD = "correct horse battery";

export class Visitor {
  readonly world: World;
  address: string;
  readonly cookies = new Map<string, string>();
  readonly setCookies: string[] = [];
  token: string | null = null;
  handle = "";
  constructor(world: World, address: string) {
    this.world = world;
    this.address = address;
  }
  async send<T = Record<string, unknown>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const response = await fetch(`${this.world.base}${path}`, {
      method, redirect: "manual",
      headers: {
        "x-forwarded-for": this.address, ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.cookies.size > 0 ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}), ...headers,
      },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      this.setCookies.push(line);
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      const [name, value] = [pair!.slice(0, eq), pair!.slice(eq + 1)];
      if (value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: (response.headers.get("content-type")?.includes("json") && text ? JSON.parse(text) : { text }) as T };
  }
  get = <T = Record<string, unknown>>(path: string) => this.send<T>("GET", path);
  post = <T = Record<string, unknown>>(path: string, body: unknown = {}) => this.send<T>("POST", path, body);

  async signUp(handle: string, extra: Record<string, unknown> = {}): Promise<Reply<Session>> {
    this.handle = handle;
    const email = `${Buffer.from(handle).toString("hex")}@example.org`;
    const first = await this.post("/api/auth/signup", { handle, email, password: PASSWORD, ...extra });
    if (first.status !== 200) throw new Error(`sign-up: ${first.status} ${JSON.stringify(first.body)}`);
    const otp = this.world.outbox.messages.find((m) => m.to === email)!.text.match(/\b\d{6}\b/)![0];
    const second = await this.post<Session>("/api/auth/verify-otp", { email, otp, mergeGuest: true });
    if (second.status !== 200) throw new Error(`verify: ${second.status} ${JSON.stringify(second.body)}`);
    this.token = second.body.accessToken;
    return second;
  }
  /** Access tokens last fifteen minutes and tests jump through time. */
  async renew(): Promise<void> {
    this.token = null;
    const r = await this.post<Session>("/api/auth/refresh");
    if (r.status !== 200) throw new Error(`refresh: ${r.status} ${JSON.stringify(r.body)}`);
    this.token = r.body.accessToken;
  }
  async nonce(gameMode: GameMode = "RANKED_ARENA"): Promise<string> {
    const r = await this.post<{ challengeNonce: string }>("/api/game/session-nonce", { gameMode });
    if (r.status !== 200) throw new Error(`nonce: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.challengeNonce;
  }
  submit(molecule: string | Snapshot, challengeNonce: string, options: { gameMode?: GameMode; calc?: object; extra?: object } = {}): Promise<Reply<SynthesisResult & { error?: string }>> {
    const snapshot = typeof molecule === "string" ? known(molecule) : molecule;
    return this.post("/api/game/synthesize", {
      gameMode: options.gameMode ?? "RANKED_ARENA", challengeNonce, ...encodeGraph(snapshot), calculationSubmission: options.calc ?? visualAnswer(snapshot), invalidSubmitRetries: 0, hintsUsed: 0, ...options.extra,
    });
  }
  /** Take a minute over a molecule and submit it. */
  async make(molecule: string | Snapshot, options: { gameMode?: GameMode; calc?: object } = {}): Promise<SynthesisScored> {
    const nonce = await this.nonce(options.gameMode);
    this.world.now += 60_000;
    const r = await this.submit(molecule, nonce, options);
    if (r.status !== 200 || r.body.status !== "SCORED") throw new Error(`synthesize: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
}

export function visualAnswer(snapshot: Snapshot): object {
  const { facts } = identify(snapshot, catalog);
  return {
    mode: "COZY_VISUAL", isPolarAnswer: facts.polar, pullAnswer: facts.pull?.to ?? "=", formalChargeAnswer: facts.charge.value, unsaturationAnswer: facts.unsaturation,
    counts: facts.topic === "ENTHALPY" ? Object.fromEntries(facts.census!.map((b) => [b.key, b.count])) : facts.composition,
  };
}
export function proAnswer(snapshot: Snapshot): object {
  const { facts } = identify(snapshot, catalog);
  return { mode: "PRO_FORMULA", molarMassAnswer: facts.molarMass, isPolarAnswer: facts.polar, formalChargeAnswer: facts.charge.value, unsaturationAnswer: facts.unsaturation, enthalpyAnswer: facts.enthalpy, firstTryAttempt: true };
}
