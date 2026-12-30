/** T21/T24: the two services behind the game — this device's own referee, and the one on a server. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalog, structureOf } from "@/game/lib/chem";
import { createService, LocalGameService, RemoteGameService, ServiceError } from "@/game/service";
import { localMystery } from "@/game/service/local";
import { forgetProgress, loadProgress } from "@/game/service/progress";
import type { Session, SubmissionRequest } from "@shared/api.ts";
import { analyze } from "@shared/canonical.ts";
import { type CalcAnswer, calcFacts } from "@shared/calculations.ts";
import type { Snapshot } from "@shared/graph.ts";
import { CLUE_TIMES } from "@shared/mystery.ts";
import { encodeGraph, type GameMode } from "@shared/submission.ts";

const DAY = 24 * 3_600_000;
let now = Date.UTC(2026, 4, 12, 3, 0, 0);
const clock = () => now;

/** The right answer to the molecule's own topic, as the studio's puzzle sends it. */
function rightAnswer(key: string): CalcAnswer {
  const entry = catalog.get(key)!;
  const facts = calcFacts(analyze(structureOf(key)!), { dipole: entry.dipole ?? 0, measured: entry.measured ?? null });
  switch (facts.topic) {
    case "MOLAR_MASS": return { mode: "COZY_VISUAL", counts: facts.composition };
    case "ENTHALPY": return { mode: "COZY_VISUAL", counts: Object.fromEntries((facts.census ?? []).map((b) => [b.key, b.count])) };
    case "FORMAL_CHARGE": return { mode: "COZY_VISUAL", formalChargeAnswer: facts.charge.value };
    case "UNSATURATION": return { mode: "COZY_VISUAL", unsaturationAnswer: facts.unsaturation ?? 0 };
    case "POLARITY": return { mode: "COZY_VISUAL", isPolarAnswer: facts.polar, pullAnswer: facts.pull?.to ?? "=" };
  }
}

const submission = (key: string, nonce: string, over: Partial<SubmissionRequest> = {}): SubmissionRequest => ({
  challengeNonce: nonce,
  ...encodeGraph(structureOf(key)!),
  gameMode: "ZEN_SANDBOX",
  hintsUsed: 0,
  invalidSubmitRetries: 0,
  calculationSubmission: rightAnswer(key),
  ...over,
});
const drawn = (snapshot: Snapshot): Pick<SubmissionRequest, "atoms" | "bonds"> => encodeGraph(snapshot);

beforeEach(() => {
  localStorage.clear();
  forgetProgress();
  now = Date.UTC(2026, 4, 12, 3, 0, 0);
});

describe("the referee on this device", () => {
  const begin = async (service: LocalGameService, mode: GameMode = "ZEN_SANDBOX") => (await service.begin(mode)).challengeNonce;

  it("scores a molecule, writes it into the Codex and keeps the better of two tries", async () => {
    const service = new LocalGameService(clock);
    const first = await service.synthesize(submission("water", await begin(service)));
    expect(first.status).toBe("SCORED");
    if (first.status !== "SCORED") return;
    expect(first.key).toBe("water");
    expect(first.firstDiscovery).toBe(true);
    expect(first.score.final).toBeGreaterThan(0);
    const second = await service.synthesize(submission("water", await begin(service), { hintsUsed: 3 }));
    expect(second.status).toBe("SCORED");
    if (second.status !== "SCORED") return;
    expect(second.score.final).toBeLessThan(first.score.final);
    const codex = await service.codex();
    expect(codex.cards).toHaveLength(1);
    expect(codex.cards[0]!.best).toBe(first.score.final);
    expect(codex.cards[0]!.timesBuilt).toBe(2);
  });

  it("gives no rank, no medal and no certificate", async () => {
    const service = new LocalGameService(clock);
    const result = await service.synthesize(submission("water", await begin(service, "RANKED_ARENA"), { gameMode: "RANKED_ARENA" }));
    expect(result.status === "SCORED" && result.rank).toBeNull();
    expect(service.online).toBe(false);
    expect("leaderboard" in service).toBe(false);
    expect("ceremony" in service).toBe(false);
  });

  it("uses each nonce once, and forgets it after a day", async () => {
    const service = new LocalGameService(clock);
    const nonce = await begin(service);
    await service.synthesize(submission("water", nonce));
    await expect(service.synthesize(submission("water", nonce))).rejects.toMatchObject({ code: "NONCE_USED" });
    await expect(service.synthesize(submission("water", "loc_nothing"))).rejects.toMatchObject({ code: "NONCE_UNKNOWN" });
    const stale = await begin(service);
    now += DAY + 1;
    await expect(service.synthesize(submission("methane", stale))).rejects.toMatchObject({ code: "NONCE_EXPIRED" });
  });

  it("allows three hints, and no more", async () => {
    const service = new LocalGameService(clock);
    const nonce = await begin(service);
    expect([await service.hint(nonce), await service.hint(nonce), await service.hint(nonce)]).toEqual([1, 2, 3]);
    await expect(service.hint(nonce)).rejects.toMatchObject({ code: "HINTS_USED_UP" });
  });

  it("reveals the mystery's clues as the minutes pass, and takes only the molecule of the day", async () => {
    const service = new LocalGameService(clock);
    const nonce = await begin(service, "DAILY_MYSTERY");
    const start = await service.mystery(nonce);
    expect(start.clues).toHaveLength(1);
    expect(start.totalClues).toBe(CLUE_TIMES.length);
    expect(start.nextClueIn).toBeGreaterThan(0);
    now += CLUE_TIMES[1]! * 1000 + 1000;
    expect((await service.mystery(nonce)).clues.length).toBeGreaterThanOrEqual(2);
    const wrong = catalog.entries.find((e) => e.key !== localMystery(start.day).key && structureOf(e.key))!;
    expect((await service.synthesize(submission(wrong.key, nonce, { gameMode: "DAILY_MYSTERY" }))).status).toBe("MYSTERY_MISS");
    const right = await service.synthesize(submission(localMystery(start.day).key, nonce, { gameMode: "DAILY_MYSTERY" }));
    expect(right.status).toBe("SCORED");
    expect((await service.mystery(null)).solved).toBe(true);
    await expect(service.synthesize(submission(localMystery(start.day).key, await begin(service, "DAILY_MYSTERY"), { gameMode: "DAILY_MYSTERY" }))).rejects.toMatchObject({ code: "MYSTERY_SOLVED" });
  });

  it("closes the month and keeps what the player owns", async () => {
    const service = new LocalGameService(clock);
    await service.synthesize(submission("water", await begin(service, "RANKED_ARENA"), { gameMode: "RANKED_ARENA" }));
    const before = service.progress();
    expect(before.season.code).toBe("2026-05");
    now = Date.UTC(2026, 5, 2, 3, 0, 0);
    const after = service.progress();
    expect(after.season.code).toBe("2026-06");
    expect(after.season.best).toEqual({});
    expect(after.closed[0]).toMatchObject({ code: "2026-05", molecules: 1 });
    expect(after.stardust).toBe(before.stardust);
    expect(Object.keys(after.cards)).toEqual(Object.keys(before.cards));
    expect(loadProgress().season.code).toBe("2026-06");
  });

  it("adds to what the game in another tab has collected in the meantime", async () => {
    // Each tab loads the program for itself; the storage is the same.
    const tab = async () => {
      vi.resetModules();
      return new (await import("@/game/service/local")).LocalGameService(clock);
    };
    const [one, other] = [await tab(), await tab()];
    const build = async (service: LocalGameService, key: string) => service.synthesize(submission(key, await begin(service, "RANKED_ARENA"), { gameMode: "RANKED_ARENA" }));
    await build(one, "water");
    await build(other, "ethanol");
    const third = await build(one, "caffeine");
    expect(third).toMatchObject({ status: "SCORED", firstDiscovery: true });
    for (const service of [one, other]) expect((await service.codex()).cards.map((c) => c.key).sort()).toEqual(["caffeine", "ethanol", "water"]);
  });

  it("goes on from memory where nothing can be stored", async () => {
    const service = new LocalGameService(clock);
    const build = async (key: string) => service.synthesize(submission(key, await begin(service)));
    await build("water");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    try {
      await build("ethanol");
      await build("caffeine");
      expect((await service.codex()).cards.map((c) => c.key).sort()).toEqual(["caffeine", "ethanol", "water"]);
    } finally {
      full.mockRestore();
    }
  });

  it("refuses a drawing that is not a molecule, and counts the tries", async () => {
    const service = new LocalGameService(clock);
    const nonce = await begin(service);
    const lonely = { atoms: [{ z: 6, charge: 0, pos: [0, 0, 0] as [number, number, number] }, { z: 8, charge: 0, pos: [5, 0, 0] as [number, number, number] }], bonds: [] };
    const first = await service.synthesize({ ...submission("water", nonce), ...drawn(lonely) });
    expect(first.status).toBe("INVALID");
    expect(first.status === "INVALID" && first.invalidRetries).toBe(1);
    const second = await service.synthesize({ ...submission("water", nonce), ...drawn(lonely) });
    expect(second.status === "INVALID" && second.invalidRetries).toBe(2);
  });
});

describe("the service on a server", () => {
  const session: Session = { accessToken: "a.b.c", expiresInSeconds: 900, profile: { handle: "Pipette_Pal", school: null, lang: "EN", theme: "quantum-midnight", calcMode: "COZY_VISUAL", skin: null, title: null, createdAt: "2026-05-01T00:00:00.000Z" } as Session["profile"] };
  let calls: { url: string; init: RequestInit }[] = [];
  const answers: (() => Response)[] = [];
  const reply = (body: unknown, status = 200) => () => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  beforeEach(() => {
    calls = [];
    answers.length = 0;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = answers.shift();
      if (!next) throw new Error(`no answer prepared for ${url}`);
      return Promise.resolve(next());
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const auth = (i: number) => (calls[i]!.init.headers as Record<string, string>).Authorization;

  it("asks for a new token without the old one, so an expired one cannot refuse the cookie", async () => {
    const service = new RemoteGameService("/api");
    answers.push(reply(session), reply(session));
    await service.signIn("pal@example.org", "a-long-enough-password");
    expect(auth(0)).toBeUndefined();
    await service.refresh();
    expect(calls[1]!.url).toBe("/api/auth/refresh");
    expect(auth(1)).toBeUndefined();
  });

  it("refreshes once however many calls find the token expired", async () => {
    const service = new RemoteGameService("/api");
    answers.push(reply(session));
    await service.signIn("pal@example.org", "a-long-enough-password");
    answers.push(reply(session), reply({ cards: [] }), reply({ cards: [] }), reply({ cards: [] }));
    vi.setSystemTime(Date.now() + 890_000);
    await Promise.all([service.codex(), service.codex(), service.codex()]);
    vi.useRealTimers();
    expect(calls.filter((c) => c.url.endsWith("/auth/refresh"))).toHaveLength(1);
  });

  it("takes a new token after a 401 and sends the call again", async () => {
    const service = new RemoteGameService("/api");
    answers.push(reply(session));
    await service.signIn("pal@example.org", "a-long-enough-password");
    answers.push(reply({ error: "UNAUTHORIZED" }, 401), reply({ ...session, accessToken: "d.e.f" }), reply({ cards: [], albums: [] }));
    await service.codex();
    expect(calls.map((c) => c.url)).toEqual(["/api/auth/signin", "/api/game/codex", "/api/auth/refresh", "/api/game/codex"]);
    expect(auth(3)).toBe("Bearer d.e.f");
  });

  it("ends the session when the cookie is gone too", async () => {
    const service = new RemoteGameService("/api");
    const seen: (Session | null)[] = [];
    service.onSession = (s) => seen.push(s);
    answers.push(reply(session));
    await service.signIn("pal@example.org", "a-long-enough-password");
    answers.push(reply({ error: "UNAUTHORIZED" }, 401), reply({ error: "UNAUTHORIZED" }, 401));
    await expect(service.codex()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(seen.at(-1)).toBeNull();
  });

  it("names what went wrong: the server's own code, a proxy's page, and no connection at all", async () => {
    const service = new RemoteGameService("/api");
    answers.push(reply({ error: "TOO_FAST", retryAfterMs: 2000 }, 429));
    await expect(service.begin("RANKED_ARENA")).rejects.toMatchObject({ code: "TOO_FAST", status: 429, details: { retryAfterMs: 2000 } });
    answers.push(() => new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } }));
    await expect(service.health()).rejects.toMatchObject({ code: "INTERNAL", status: 502 });
    answers.push(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(service.health()).rejects.toMatchObject({ code: "CONNECTION" });
    // The line breaks in the middle of the answer: that is no fault of the server either.
    answers.push(() => new Response(new ReadableStream({ start: (body) => { body.enqueue(new TextEncoder().encode('{"ok":')); body.error(new TypeError("network error")); } })));
    await expect(service.health()).rejects.toMatchObject({ code: "CONNECTION" });
    expect(new ServiceError("CONNECTION").code).toBe("CONNECTION");
  });

  it.each([
    ["without a word", (signal: AbortSignal) => new Promise((_answer, end) => signal.addEventListener("abort", () => end(signal.reason)))],
    ["after the head of its answer", (signal: AbortSignal) => Promise.resolve(new Response(new ReadableStream({ start: (body) => signal.addEventListener("abort", () => body.error(signal.reason)) })))],
  ])("gives up on a connection that died %s", async (_when, dead) => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => dead(signal!));
      let ended: unknown = null;
      const asked = new RemoteGameService("/api").health().catch((error: unknown) => (ended = error));
      await vi.advanceTimersByTimeAsync(25_000);
      expect(ended, "a slow server is waited for").toBeNull();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(ended).toMatchObject({ code: "CONNECTION" });
      await asked;
    } finally {
      vi.useRealTimers();
    }
  });

  it("is chosen only when the page says where the API is", () => {
    const offline = document.implementation.createHTMLDocument("offline");
    expect(createService(offline).online).toBe(false);
    const served = document.implementation.createHTMLDocument("served");
    const meta = served.createElement("meta");
    meta.name = "mf-game-api";
    meta.content = "/api";
    served.head.append(meta);
    expect(createService(served).online).toBe(true);
    expect(calls).toHaveLength(0);
  });
});
