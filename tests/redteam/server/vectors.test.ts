/** Red team, server side. The remaining vectors (V18–V20, V26, V27 and the screens of V32) run in the browser suites. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze } from "../../../shared/src/canonical.ts";
import type { CodexState, Leaderboard, MysteryState, Session, Ceremony } from "../../../shared/src/api.ts";
import type { Snapshot, Vec3 } from "../../../shared/src/graph.ts";
import { flipDoubleBond } from "../../../shared/src/physics.ts";
import { mysteryPool } from "../../../shared/src/mystery.ts";
import { dayCodeAt, seasonBounds } from "../../../shared/src/seasons.ts";
import { encodeGraph, parseSubmission } from "../../../shared/src/submission.ts";
import { build, catalog, draw, known, mirror } from "../../game/support.ts";
import { PASSWORD, START, World, proAnswer, visualAnswer } from "./support.ts";

let world: World;
beforeAll(async () => {
  world = await World.open();
});
afterAll(() => world.close());
const board = async () => (await world.visitor().get<Leaderboard>("/api/leaderboard/current")).body;
/** Submit a drawing after a believable time and return the answer. */
async function tryOut(snapshot: Snapshot, calc?: object) {
  const v = world.visitor();
  const nonce = await v.nonce();
  world.now += 60_000;
  return v.submit(snapshot, nonce, { calc: calc ?? { mode: "SKIPPED" } });
}

describe("scores and clocks", () => {
  it("V01 ignores a score sent by the client", async () => {
    const p = await world.player("Injector");
    const nonce = await p.nonce();
    world.now += 60_000;
    const r = await p.submit("water", nonce, { extra: { score: 1000, earnedScore: 1000, rankedDelta: 9999, S_final: 1000, elapsedMs: 1 } });
    expect(r.body).toMatchObject({ status: "SCORED", score: { base: 30, final: 30 }, rankedDelta: 30, seasonScore: 30 });
  });
  it("V02 refuses a 60-atom molecule 40 ms after the challenge began", async () => {
    const p = await world.player("Speedy");
    const nonce = await p.nonce();
    world.now += 40;
    const chain = build({ atoms: "C ".repeat(60), bonds: Array.from({ length: 59 }, (_v, i) => `${i}-${i + 1}`).join(" ") });
    const r = await p.submit(chain, nonce, { extra: { clientElapsedMs: 600_000, serverIssuedAt: "2020-01-01T00:00:00Z" } });
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ error: "TOO_FAST", waitMs: 60 * 320 - 40 });
    expect((await p.submit("water", nonce)).status).toBe(422);
  });
  it("V03 credits 25 simultaneous syntheses of ATP once", async () => {
    const p = await world.player("Burst");
    const nonces = await Promise.all(Array.from({ length: 25 }, () => p.nonce()));
    world.now += 60_000;
    const replies = await Promise.all(nonces.map((n) => p.submit("atp", n)));
    expect(replies.map((r) => r.status)).toEqual(new Array(25).fill(200));
    const scored = replies.map((r) => (r.body.status === "SCORED" ? r.body : null)!);
    expect(scored.map((s) => s.rankedDelta).filter((d) => d > 0)).toEqual([876]);
    expect(scored.every((s) => s.score.final === 876 && s.seasonScore === 876)).toBe(true);
    expect(scored.filter((s) => s.firstDiscovery)).toHaveLength(1);
    const { me } = (await p.get<Leaderboard>("/api/leaderboard/current")).body;
    expect(me).toMatchObject({ score: 876, molecules: 1 });
    // One nonce used 25 times at once.
    const once = await p.nonce();
    world.now += 60_000;
    p.address = "10.9.9.9";
    const same = await Promise.all(Array.from({ length: 25 }, () => p.submit("water", once)));
    expect(same.filter((r) => r.status === 200)).toHaveLength(1);
    expect(same.filter((r) => r.status === 409 && r.body.error === "NONCE_USED")).toHaveLength(24);
  });
  it("V04 keeps a fifty-carbon chain under 350 points", async () => {
    const r = await tryOut(build({ atoms: "C ".repeat(50), bonds: Array.from({ length: 49 }, (_v, i) => `${i}-${i + 1}`).join(" ") }));
    expect(r.body).toMatchObject({ status: "SCORED", formula: "C50H102", key: null });
    expect(r.body.status === "SCORED" && r.body.score.base).toBeLessThan(350);
  });
});

describe("chemistry over the wire", () => {
  const codes = async (s: Snapshot) => {
    const r = await tryOut(s);
    return r.body.status === "INVALID" ? r.body.issues.map((i) => i.code) : r.body.status;
  };
  const accepted = async (s: Snapshot, key: string | null) => expect((await tryOut(s)).body).toMatchObject({ status: "SCORED", key });

  it("V05 blocks a cloud of 45 separate atoms", async () => {
    expect(await codes(draw({ atoms: "He ".repeat(45), at: Array.from({ length: 45 }, (_v, i) => [3 * (i % 7), 3 * Math.floor(i / 7), 0] as Vec3) }))).toEqual(["DISCONNECTED"]);
    expect((await codes(draw({ atoms: "C ".repeat(45), at: Array.from({ length: 45 }, (_v, i) => [3 * (i % 7), 3 * Math.floor(i / 7), 0] as Vec3) })))[0]).toBe("DISCONNECTED");
  });
  it("V06 accepts sodium chloride and sodium bicarbonate as one formula unit", async () => {
    await accepted(draw({ atoms: "Na+ Cl-", at: [[0, 0, 0], [2.8, 0, 0]] }), "sodium-chloride");
    await accepted(known("sodium-bicarbonate"), "sodium-bicarbonate");
  });
  it("V07 refuses five-bonded carbon and neutral three-bonded oxygen", async () => {
    expect(await codes(draw({ atoms: "C H H H H H", bonds: "0-1 0-2 0-3 0-4 0-5" }))).toContain("OCTET_EXCEEDED");
    expect(await codes(draw({ atoms: "O H H H", bonds: "0-1 0-2 0-3" }))).toContain("OCTET_EXCEEDED");
  });
  it("V08 accepts sulfuric acid, phosphoric acid, ATP and SF₆", async () => {
    for (const key of ["sulfuric-acid", "phosphoric-acid", "atp", "sulfur-hexafluoride"]) await accepted(known(key), key);
  });
  it("V09 flags the methyl radical", async () => {
    expect(await codes(draw({ atoms: "C H H H", bonds: "0-1 0-2 0-3" }))).toContain("RADICAL");
  });
  it("V10 gives both Kekulé forms of benzene one identity", async () => {
    const hashes = await Promise.all(["0=1 1-2 2=3 3-4 4=5 5-0", "0-1 1=2 2-3 3=4 4-5 5=0"].map(async (bonds) => {
      const r = await tryOut(build({ atoms: "C C C C C C", bonds }));
      return r.body.status === "SCORED" ? r.body.hash : r.body;
    }));
    expect(hashes).toEqual([catalog.get("benzene")!.hash, catalog.get("benzene")!.hash]);
    expect(hashes[0]).toMatch(/^WL1:/);
  });
  it("V11 finds L-alanine from its neutral form and its zwitterion", async () => {
    const at: Vec3[] = known("alanine").atoms.map((a) => a.pos);
    expect(at.length).toBe(13);
    await accepted(known("alanine"), "alanine");
    const zwitterion = build({ atoms: "N+ C C C O O-", bonds: "0-1 1-2 1-3 3=4 3-5" });
    const [label] = [...analyze(zwitterion).stereo.centers.values()];
    await accepted(label === "S" ? zwitterion : mirror(zwitterion), "alanine");
  });
  it("V12 finds CO₂ and CCl₄ non-polar", async () => {
    for (const key of ["carbon-dioxide", "carbon-tetrachloride"]) {
      const calc = proAnswer(known(key)) as Record<string, unknown>;
      expect(calc.isPolarAnswer).toBe(false);
      expect((await tryOut(known(key), calc)).body).toMatchObject({ status: "SCORED", firstTryPro: true });
      expect((await tryOut(known(key), { ...calc, isPolarAnswer: true })).body).toMatchObject({ status: "CALC_RETRY", mistakes: ["isPolarAnswer"] });
    }
  });
  it("V13 tells ethanol from dimethyl ether", async () => {
    const [ethanol, ether] = [build({ atoms: "C C O", bonds: "0-1 1-2" }), build({ atoms: "C O C", bonds: "0-1 1-2" })];
    await accepted(ethanol, "ethanol");
    await accepted(ether, "dimethyl-ether");
    expect(catalog.get("ethanol")!.dipole).not.toBe(catalog.get("dimethyl-ether")!.dipole);
    expect(catalog.get("ethanol")!.factEn).not.toBe(catalog.get("dimethyl-ether")!.factEn);
  });
  it("V14 distinguishes (S)-ibuprofen from its mirror image", async () => {
    expect([...analyze(known("ibuprofen")).stereo.centers.values()]).toEqual(["S"]);
    expect([...analyze(mirror(known("ibuprofen"))).stereo.centers.values()]).toEqual(["R"]);
    await accepted(known("ibuprofen"), "ibuprofen");
    expect((await tryOut(mirror(known("ibuprofen")))).body).toMatchObject({ status: "SCORED", key: null, nearKey: "ibuprofen" });
  });
  it("V15 distinguishes trans- from cis-cinnamaldehyde", async () => {
    const trans = known("cinnamaldehyde");
    const [bond] = [...analyze(trans).stereo.doubles.keys()];
    const cis = flipDoubleBond(trans, bond!);
    expect([[...analyze(trans).stereo.doubles.values()], [...analyze(cis).stereo.doubles.values()]]).toEqual([["E"], ["Z"]]);
    await accepted(trans, "cinnamaldehyde");
    expect((await tryOut(cis)).body).toMatchObject({ key: null, nearKey: "cinnamaldehyde" });
  });
  it("V16 survives atoms on one spot", async () => {
    const s = draw({ atoms: "O H H", bonds: "0-1 0-2", at: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] });
    const r = await tryOut(s);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("SCORED");
    expect(JSON.stringify(r.body)).not.toMatch(/NaN|null,null/);
    const relaxed = build({ atoms: "C C O", bonds: "0-1 1-2", at: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] });
    for (const a of relaxed.atoms) for (const v of a.pos) expect(Number.isFinite(v)).toBe(true);
  });
});

describe("requests that should fail", () => {
  it("V21 the daily mystery never names its molecule", async () => {
    const p = await world.player("Detective");
    const nonce = await p.nonce("DAILY_MYSTERY");
    const responses: string[] = [];
    for (let s = 0; s <= 200; s += 40) {
      responses.push(JSON.stringify((await p.get(`/api/game/daily-mystery?nonce=${nonce}`)).body), JSON.stringify((await world.visitor().get("/api/game/daily-mystery")).body));
      world.now += 40_000;
    }
    const last = JSON.parse(responses.at(-2)!) as MysteryState;
    expect(last.clues).toHaveLength(6);
    // Only the target fits all clues; the answer itself must not be in any response.
    const target = mysteryPool(catalog).find((e) => e.factEn === last.clues[0]!.textEn)!;
    for (const text of responses) for (const secret of [target.hash, target.inchikey, `"${target.key}"`, `"${target.en}"`, `"${target.th}"`, target.iupac.length > 6 ? target.iupac : target.hash]) expect(text).not.toContain(secret);
    const wrong = await p.submit(target.key === "ethanol" ? "acetone" : "ethanol", nonce, { gameMode: "DAILY_MYSTERY" });
    expect(wrong.body).toEqual({ status: "MYSTERY_MISS" });
    expect((await p.submit(target.key, nonce, { gameMode: "DAILY_MYSTERY" })).body).toMatchObject({ status: "SCORED", key: target.key });
    const again = await p.nonce("DAILY_MYSTERY");
    world.now += 60_000;
    expect(await p.submit(target.key, again, { gameMode: "DAILY_MYSTERY" })).toMatchObject({ status: 409, body: { error: "MYSTERY_SOLVED" } });
    expect((await p.get<MysteryState>("/api/game/daily-mystery")).body).toMatchObject({ solved: true, day: dayCodeAt(world.now) });
  });
  it("V22 a challenge can be used once, by its owner, in its mode, for a day", async () => {
    const [p, thief] = [await world.player("Owner"), await world.player("Thief")];
    const nonce = await p.nonce();
    world.now += 60_000;
    expect(await thief.submit("water", nonce)).toMatchObject({ status: 403 });
    expect(await p.submit("water", nonce, { gameMode: "STORY_CLINIC" })).toMatchObject({ status: 400, body: { error: "NONCE_MODE" } });
    expect((await p.submit("water", nonce)).status).toBe(200);
    expect(await p.submit("water", nonce)).toMatchObject({ status: 409, body: { error: "NONCE_USED" } });
    expect(await p.submit("water", "nce_made_up_by_someone")).toMatchObject({ status: 400, body: { error: "NONCE_UNKNOWN" } });
    const old = await p.nonce();
    world.now += 25 * 3_600_000;
    await p.renew();
    expect(await p.submit("water", old)).toMatchObject({ status: 410 });
  });
  it("V24 refuses oversized and dangling graphs at once", async () => {
    const p = await world.player("Flooder");
    const nonce = await p.nonce();
    world.now += 3_600_000;
    await p.renew();
    const atoms = Array.from({ length: 10_000 }, (_v, i) => ({ id: `a${i}`, atomicNumber: 6, formalCharge: 0, position3D: { x: i, y: 0, z: 0 } }));
    const big = await p.post("/api/game/synthesize", { gameMode: "RANKED_ARENA", challengeNonce: nonce, atoms, bonds: [] });
    expect(big).toMatchObject({ status: 400, body: { error: "GRAPH" } });
    const raw = { gameMode: "RANKED_ARENA", challengeNonce: nonce, atoms, bonds: [] };
    parseSubmission(raw);
    const started = performance.now();
    for (let i = 0; i < 100; i++) expect(parseSubmission(raw).ok).toBe(false);
    expect((performance.now() - started) / 100).toBeLessThan(1);
    const dangling = await p.post("/api/game/synthesize", { gameMode: "RANKED_ARENA", challengeNonce: nonce, atoms: atoms.slice(0, 2), bonds: [{ id: "b", sourceAtomId: "a0", targetAtomId: "a77", order: 1 }] });
    expect(dangling).toMatchObject({ status: 400, body: { error: "GRAPH" } });
    expect((await p.send("POST", "/api/game/synthesize", "{broken")).status).toBe(400);
    expect((await p.send("POST", "/api/game/synthesize", "[]")).status).toBe(400);
  });
  it("V25 treats broken numbers as no answer", async () => {
    const p = await world.player("Nanny");
    const nonce = await p.nonce();
    world.now += 60_000;
    const { atoms, bonds } = encodeGraph(known("water"));
    for (const value of ["1e999", "-1e999", '"NaN"', "null", "-18.015", '{"$gt":0}']) {
      const text = `{"gameMode":"RANKED_ARENA","challengeNonce":"${nonce}","atoms":${JSON.stringify(atoms)},"bonds":${JSON.stringify(bonds)},"invalidSubmitRetries":${value},"hintsUsed":${value},"calculationSubmission":{"mode":"PRO_FORMULA","molarMassAnswer":${value},"isPolarAnswer":true}}`;
      expect(await p.send("POST", "/api/game/synthesize", text)).toMatchObject({ status: 200, body: { status: "CALC_RETRY", mistakes: ["molarMassAnswer"] } });
    }
    expect((await p.submit("water", nonce, { calc: proAnswer(known("water")), extra: { invalidSubmitRetries: -5, hintsUsed: "x" } })).body).toMatchObject({ status: "SCORED", firstTryPro: false, score: { precision: 1, autonomy: 1, calculation: 0.94 } });
    // A new challenge does not turn the next attempt into a first one.
    const next = await p.nonce();
    world.now += 60_000;
    expect((await p.submit("water", next, { calc: proAnswer(known("water")) })).body).toMatchObject({ firstTryPro: false });
  });
});

describe("accounts", () => {
  it("V28 moves a guest's progress into an account exactly once", async () => {
    const guest = world.visitor();
    await guest.make("water");
    await guest.make("benzene", { calc: proAnswer(known("benzene")) });
    await guest.make("water", { gameMode: "STORY_CLINIC" });
    await guest.make("ethanol", { gameMode: "ZEN_SANDBOX" });
    const before = (await guest.get<CodexState>("/api/game/codex")).body;
    expect(before.cards).toHaveLength(3);
    const guestCookie = guest.cookies.get("mf_guest")!;
    const { body } = await guest.signUp("Newcomer");
    const benzene = Math.round(catalog.get("benzene")!.score * 1.08);
    expect(body.merged).toEqual({ merged: 4, newMolecules: 3, rankedPoints: 30 + benzene, stardust: body.merged!.stardust, alreadyMerged: false });
    expect(body.profile.stardust).toBe(body.merged!.stardust);
    // The page is reloaded and the merge sent again, several times at once and with the old cookie.
    guest.cookies.set("mf_guest", guestCookie);
    const again = await Promise.all(Array.from({ length: 5 }, () => guest.post("/api/auth/merge-guest")));
    for (const r of again) expect(r.body).toMatchObject({ merged: 0, rankedPoints: 0 });
    const after = (await guest.get<CodexState>("/api/game/codex")).body;
    expect(after.cards.map((c) => [c.key, c.timesBuilt]).sort()).toEqual([["benzene", 1], ["ethanol", 1], ["water", 2]]);
    expect(after.quests).toEqual(["seedling"]);
    expect(after.stardust).toBe(body.merged!.stardust);
    expect((await guest.get<Leaderboard>("/api/leaderboard/current")).body.me).toMatchObject({ score: 30 + benzene, molecules: 2 });
    // The old guest pass is spent: nothing more can be collected with it.
    const ghost = world.visitor();
    ghost.cookies.set("mf_guest", guestCookie);
    await ghost.nonce();
    expect(ghost.cookies.get("mf_guest")).not.toBe(guestCookie);
  });
  it("V28 rolls everything back when the merge fails half-way", async () => {
    const guest = world.visitor();
    await guest.make("methane");
    const count = async (table: string) => Number((await world.app.db.get(`SELECT COUNT(*) AS n FROM ${table}`))!.n);
    const audit = await count("user_syntheses_audit_log");
    await expect(world.app.db.tx(async (sql) => {
      await sql.run("UPDATE workspace_challenge_nonces SET consumed_at = $1 WHERE game_mode = 'GUEST_SESSION'", [new Date(world.now).toISOString()]);
      throw new Error("power cut");
    })).rejects.toThrow("power cut");
    expect(await count("user_syntheses_audit_log")).toBe(audit);
    expect((await guest.signUp("Survivor")).body.merged).toMatchObject({ merged: 1, alreadyMerged: false });
  });
  it("V29 refuses lookalike handles", async () => {
    const v = world.visitor();
    const attempt = async (handle: string, email = "x1@example.org") => {
      v.address = `10.8.0.${Math.floor(Math.random() * 250)}`;
      return (await v.post("/api/auth/signup", { handle, email, password: PASSWORD })).body.error;
    };
    expect(await attempt("\u0410dmin")).toBe("HANDLE_SCRIPT");
    expect(await attempt("Ａｄｍｉｎ")).toBe("HANDLE_RESERVED");
    expect(await attempt("adm1n")).toBe("HANDLE_RESERVED");
    await world.player("Lavoisier");
    for (const lookalike of ["Lavoisier", "LAVOISIER", "Lavo1sier", "Lav0isier", "La.voisier"]) expect(await attempt(lookalike), lookalike).toBe("HANDLE_TAKEN");
    expect(await attempt("\u039Bavoisier")).toBe("HANDLE_SCRIPT");
  });
  it("V30 ends the whole family when a refresh token is replayed", async () => {
    const p = await world.player("Rotator");
    const cookie = p.setCookies.find((c) => c.startsWith("mf_refresh="))!;
    for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/api/auth"]) expect(cookie).toContain(flag);
    const stolen = p.cookies.get("mf_refresh")!;
    await p.renew();
    const current = p.cookies.get("mf_refresh")!;
    expect(current).not.toBe(stolen);
    const thief = world.visitor();
    thief.cookies.set("mf_refresh", stolen);
    expect(await thief.post("/api/auth/refresh")).toMatchObject({ status: 401, body: { error: "TOKEN_REUSED" } });
    p.token = null;
    p.cookies.set("mf_refresh", current);
    expect((await p.post("/api/auth/refresh")).status).toBe(401);
    // Other devices, which are other families, stay signed in.
    const phone = world.visitor();
    expect((await phone.post<Session>("/api/auth/signin", { identifier: "Rotator", password: PASSWORD })).status).toBe(200);
    expect((await phone.post("/api/auth/refresh")).status).toBe(200);
  });
  it("V32 keeps markup out of handles, schools and tips", async () => {
    const v = world.visitor();
    const xss = "<img src=x onerror=alert(1)>";
    expect((await v.post("/api/auth/signup", { handle: xss, email: "a@example.org", password: PASSWORD })).status).toBe(400);
    expect((await v.post("/api/auth/signup", { handle: "Tagged", school: xss, email: "a@example.org", password: PASSWORD })).body.error).toBe("SCHOOL_INVALID");
    const p = await world.player("Cleaner", { school: "<b>Benchama</b> School" });
    expect((await p.get("/api/me")).body.school).toBe("Benchama School");
    expect((await p.send("PATCH", "/api/me", { school: `X${xss}Y` })).body.school).toBe("X Y");
    expect((await p.get("/api/leaderboard/current")).headers.get("x-content-type-options")).toBe("nosniff");
  });
  it("V33 lets nobody touch another player's lab or the champion's choice", async () => {
    const [owner, stranger] = [await world.player("Homeowner"), await world.player("Stranger")];
    await owner.make("water");
    const layout = { items: [{ item: "TERRARIUM", molecule: "water", x: 1, z: 1, turn: 0 }, { item: "DECOR_OAK_DESK", x: 0, z: 0, turn: 90 }], outfit: "OUTFIT_SCARF" };
    expect((await owner.send("PUT", "/api/lab/Homeowner", layout)).status).toBe(200);
    expect(await stranger.send("PUT", "/api/lab/Homeowner", { items: [], outfit: null })).toMatchObject({ status: 403, body: { error: "FORBIDDEN" } });
    expect((await world.visitor().send("PUT", "/api/lab/Homeowner", layout)).status).toBe(401);
    expect((await stranger.get("/api/lab/Homeowner")).body.layout).toEqual(layout);
    expect(await stranger.post("/api/season/champion-pick", { molecule: "water" })).toMatchObject({ status: 403, body: { error: "NOT_CHAMPION" } });
    expect(await stranger.post(`/api/game/codex/${encodeURIComponent(catalog.get("atp")!.hash)}/tip`, { text: "hello" })).toMatchObject({ status: 403, body: { error: "NOT_TOP_THREE" } });
    expect((await stranger.send("PUT", "/api/lab/Stranger", layout)).body.error).toBe("NOT_UNLOCKED");
    expect((await stranger.send("PUT", "/api/lab/Stranger", { items: [{ item: "DECOR_NEBULA_WINDOW", x: 0, z: 0, turn: 0 }] })).body.error).toBe("NOT_OWNED");
    for (const items of [[{ item: "constructor", x: 0, z: 0, turn: 0 }], [{ item: "DECOR_OAK_DESK", x: 1e9, z: 0, turn: 0 }], new Array(41).fill(layout.items[1]), "x"]) expect((await stranger.send("PUT", "/api/lab/Stranger", { items })).status).toBe(400);
  });
});

describe("the month ends", () => {
  it("V35 closes the season once, however many wake the server, and V31 its certificates cannot be forged", async () => {
    const w = await World.open();
    try {
      const names = ["Aom", "Beam", "Chai", "Dao", "Ekk", "Fah", "Gift", "Hong", "Ing", "Jom", "Kaew", "Lek"];
      const molecules = ["paclitaxel", "atp", "heme-b", "nadh", "erythromycin", "coenzyme-a", "sucrose", "caffeine", "vanillin", "aspirin", "menthol", "benzene"];
      const players = [];
      for (const [i, name] of names.entries()) {
        const p = await w.player(name);
        await p.make(molecules[i]!);
        players.push(p);
      }
      const { endsAt } = seasonBounds("2026-12");
      const before = (await players[0]!.get<Leaderboard>("/api/leaderboard/current")).body;
      expect(before.season.code).toBe("2026-12");
      const ranking = before.top.map((r) => r.handle);
      expect(ranking).toHaveLength(12);
      const scores = before.top.map((r) => r.score);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));

      w.now = endsAt - 1;
      expect((await w.visitor().get<Leaderboard>("/api/leaderboard/current")).body.season.code).toBe("2026-12");
      // Nobody is awake at midnight. Seconds later ten requests arrive together.
      w.now = endsAt + 5_000;
      const woken = await Promise.all(Array.from({ length: 10 }, () => w.visitor().get<Leaderboard>("/api/leaderboard/current")));
      for (const r of woken) expect(r.body).toMatchObject({ season: { code: "2027-01" }, top: [], me: null });
      const rows = async (sql: string) => w.app.db.all(sql);
      expect(await rows("SELECT season_code, status FROM monthly_seasons ORDER BY season_code")).toEqual([{ season_code: "2026-12", status: "CLOSED" }, { season_code: "2027-01", status: "ACTIVE" }]);
      const medals = await rows("SELECT u.chemist_handle, r.final_global_rank, r.medal_code FROM user_season_rewards r JOIN users u ON u.id = r.user_id WHERE r.reward_key = 'R01_QR_CERTIFICATE' ORDER BY r.final_global_rank");
      expect(medals.map((m) => m.chemist_handle)).toEqual(ranking.slice(0, 10));
      expect(medals.map((m) => m.medal_code)).toEqual(["SOVEREIGN_PLATINUM_GOLD_1", "QUANTUM_SILVER_LAUREATE_2", "COVALENT_BRONZE_LAUREATE_3", "ELITE_TITANIUM_MASTER_4_5", "ELITE_TITANIUM_MASTER_4_5", ...new Array(5).fill("VANGUARD_TOP10_HONOR_6_10")]);
      expect(woken[0]!.body.museum.map((m) => m.handle)).toEqual(ranking.slice(0, 10));
      expect(woken[0]!.body.museum[0]!.molecule).toBe(molecules[names.indexOf(ranking[0]!)]);

      const champion = players[names.indexOf(ranking[0]!)]!;
      await champion.renew();
      const ceremony = (await champion.get<Ceremony>("/api/season/ceremony")).body;
      expect(ceremony.rewards.map((r) => r.key)).toEqual(expect.arrayContaining(["R01_QR_CERTIFICATE", "R03_LOBBY_MUSEUM_SPOT", "R04_ORBITAL_AVATAR_FRAME", "R08_CHAMPION_CHALLENGE_PICK", "R09_CODEX_PRO_TIP_NOTE", "R10_SKILL_DIVISION_TROPHY", "R12_RIBBON_PIONEER", "R13_RIBBON_RISING_ROOKIE"]));
      expect(ceremony.championCanPick).toBe(true);
      expect((await champion.get<CodexState>("/api/game/codex")).body.cards).toHaveLength(1);
      expect((await champion.get("/api/me")).body).toMatchObject({ frame: "ORBITAL_GOLD", laureateMonths: 1 });

      // The champion chooses once; the choice pays a bonus.
      expect((await champion.post("/api/season/champion-pick", { molecule: "vanillin" })).body).toMatchObject({ season: { featuredKey: "vanillin", featuredBy: ranking[0] } });
      expect((await champion.post("/api/season/champion-pick", { molecule: "water" })).body.error).toBe("PICK_TAKEN");
      const vanillin = await champion.make("vanillin");
      expect(vanillin).toMatchObject({ featured: true, rankedDelta: catalog.get("vanillin")!.score, seasonScore: catalog.get("vanillin")!.score, rank: 1 });
      const own = molecules[names.indexOf(ranking[0]!)]!;
      const tip = (text: string) => champion.post<{ tips?: unknown; error?: string }>(`/api/game/codex/${encodeURIComponent(catalog.get(own)!.hash)}/tip`, { text });
      expect((await tip("<img src=x onerror=alert(1)>")).body.error).toBe("TIP_INVALID");
      expect((await tip("Start with the <script>alert(1)</script> big ring.")).body.tips).toEqual([{ rank: 1, handle: ranking[0], season: "2026-12", text: "Start with the alert(1) big ring." }]);
      expect((await tip("Visit www.example.com")).body.error).toBe("TIP_INVALID");

      // V31
      const token = ceremony.rewards.find((r) => r.certificateToken)!.certificateToken!;
      const verify = async (t: string) => (await w.visitor().get(`/api/certificates/verify/${t}`)).status;
      expect((await w.visitor().get(`/api/certificates/verify/${token}`)).body).toMatchObject({ valid: true, rank: 1, handle: ranking[0], season: "2026-12", score: scores[0] });
      const [payload, signature] = token.split(".") as [string, string];
      const forged = Buffer.from(Buffer.from(payload, "base64url").toString("utf8").replace("|1|", "|2|")).toString("base64url");
      const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);
      const fakes = [forged + "." + signature, payload + ".", "." + signature, payload, token + "A", token + ".x", payload + "." + signature.slice(0, 20), ...[0, 10, 21, 42].map((i) => payload + "." + flip(signature, i)), ...[0, 40, payload.length - 1].map((i) => flip(payload, i) + "." + signature)];
      for (const fake of fakes) expect(await verify(fake), fake).toBe(404);
      const page = await w.visitor().get<{ text: string }>(`/verify/${token}`);
      expect(page.status).toBe(200);
      expect(page.body.text).toContain(ranking[0]);
      expect(page.body.text).not.toContain("<script");
      expect((await w.visitor().get(`/verify/${fakes[0]}`)).status).toBe(404);
      const source = readFileSync(new URL("../../../server/src/rewards/certificates.ts", import.meta.url), "utf8");
      expect(source).toMatch(/timingSafeEqual\(provided, expected\)/);
      expect(source).not.toMatch(/(signature|provided|expected)\s*={2,3}\s*(signature|provided|expected)/);
    } finally {
      await w.close();
    }
  });
  it("V35 skips months in which the server slept", async () => {
    const w = await World.open();
    try {
      await (await w.player("Sleeper")).make("water");
      w.now = Date.UTC(2027, 3, 2);
      await w.app.tick();
      expect(await w.app.db.all("SELECT season_code, status FROM monthly_seasons ORDER BY season_code")).toEqual([{ season_code: "2026-12", status: "CLOSED" }, { season_code: "2027-04", status: "ACTIVE" }]);
      expect(await w.app.db.get("SELECT COUNT(*) AS n FROM user_season_rewards WHERE reward_key = 'R01_QR_CERTIFICATE'")).toEqual({ n: 1 });
    } finally {
      await w.close();
    }
  });
  it("starts in the season of its clock", async () => {
    expect((await board()).season.code).toBe(dayCodeAt(START).slice(0, 7));
    expect(visualAnswer(known("water"))).toMatchObject({ mode: "COZY_VISUAL" });
  });
});
