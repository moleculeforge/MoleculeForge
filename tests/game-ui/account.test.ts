/** T21/T24: an account when the server cannot be reached: nothing gets lost, and nothing goes wrong without a word. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteGameService, ServiceError } from "@/game/service";
import { boot, reconnect, signedIn, signOut, start, useGame } from "@/game/state/game";
import { loadStrings } from "@/game/strings";
import { initI18n } from "@/lib/i18n";
import { useApp } from "@/state/app";
import type { MergeResult, Session } from "@shared/api.ts";

const session = { accessToken: "a.b.c", expiresInSeconds: 900, profile: { handle: "Pipette_Pal", school: null, lang: "EN", theme: "quantum-midnight", calcMode: "VISUAL", skin: "DEFAULT_CPK", title: null, createdAt: "2026-05-01T00:00:00.000Z" } } as unknown as Session;
const moved: MergeResult = { merged: 3, newMolecules: 3, rankedPoints: 90, stardust: 12, alreadyMerged: false };
const codex = { cards: [], albums: [], quests: [], owned: [], tips: {}, storyMolecules: [], stardust: 0 };
const ANSWERS: Record<string, unknown> = {
  "GET /api/health": { ok: true, email: true, oauth: [] },
  "GET /api/game/codex": codex,
  "GET /api/game/leaderboard": { error: "INTERNAL" },
  "POST /api/auth/signout": { ok: true },
  "POST /api/auth/refresh": session,
  "POST /api/auth/merge-guest": moved,
  "GET /api/lab/Pipette_Pal": { handle: "Pipette_Pal", layout: { items: [], outfit: null } },
};
let asked: string[] = [];
/** What does not work right now: "all" for no network. */
let down: string[] = [];
const paths = () => asked.filter((call) => !call.endsWith("/leaderboard"));
const said = () => useApp.getState().toasts.map((toast) => toast.title);
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeAll(async () => {
  await initI18n();
  await loadStrings();
});
beforeEach(() => {
  localStorage.clear();
  [asked, down] = [[], []];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const call = `${init.method} ${url}`;
    asked.push(call);
    if (down.includes("all") || down.includes(call)) return Promise.reject(new TypeError("Failed to fetch"));
    if (!(call in ANSWERS)) throw new Error(`no answer prepared for ${call}`);
    return Promise.resolve(new Response(JSON.stringify(ANSWERS[call]), { status: 200, headers: { "Content-Type": "application/json" } }));
  });
  useGame.setState({ service: new RemoteGameService("/api"), profile: null, codex: null, merged: null, health: null, settled: false, screen: "profile" });
  useApp.setState({ toasts: [] });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useGame.setState({ profile: null, codex: null, merged: null, health: null });
});

describe("signing out", () => {
  it("ends the session on the server and shows the guest's own Codex", async () => {
    await signedIn(session);
    asked = [];
    await signOut();
    expect(useGame.getState()).toMatchObject({ profile: null, screen: "portal", codex });
    expect(paths()).toEqual(["POST /api/auth/signout", "GET /api/game/codex"]);
    expect(said()).toEqual([]);
  });

  it("leaves this device at once without a connection, says so, and ends the session at the next start", async () => {
    await signedIn(session);
    down = ["all"];
    await signOut();
    expect(useGame.getState()).toMatchObject({ profile: null, codex: null, screen: "portal" });
    expect(said()).toEqual(["Signed out on this device"]);
    [asked, down] = [[], []];
    await boot("#play");
    expect(paths(), "the session is ended, not picked up again").toEqual(["GET /api/health", "POST /api/auth/signout", "GET /api/game/codex"]);
    asked = [];
    await boot("#play");
    expect(paths(), "once is enough").toEqual(["GET /api/health", "GET /api/game/codex"]);
  });

  it("does not end the session of somebody who has signed in since", async () => {
    await signedIn(session);
    down = ["all"];
    await signOut();
    [asked, down] = [[], []];
    await signedIn({ ...session, merged: moved });
    asked = [];
    await boot("#play");
    expect(paths()).not.toContain("POST /api/auth/signout");
    expect(useGame.getState().profile?.handle).toBe("Pipette_Pal");
  });
});

describe("a guest's work", () => {
  it("that cannot be moved to the account now is kept, said, and moved at the next start", async () => {
    down = ["POST /api/auth/merge-guest"];
    await signedIn(session);
    expect(useGame.getState().profile?.handle, "signing in worked all the same").toBe("Pipette_Pal");
    expect(useGame.getState().merged).toBeNull();
    expect(said()).toEqual(["What you built as a guest is still to move in"]);
    [asked, down] = [[], []];
    await boot("#play");
    expect(paths()).toContain("POST /api/auth/merge-guest");
    expect(useGame.getState().merged).toEqual(moved);
    asked = [];
    await boot("#play");
    expect(paths(), "it moves once").not.toContain("POST /api/auth/merge-guest");
  });

  it("moves in after signing in with another provider, even if the connection fails on the way back", async () => {
    down = ["POST /api/auth/refresh"];
    await expect(boot("#play/welcome")).rejects.toBeInstanceOf(ServiceError);
    down = [];
    await boot("#play");
    expect(useGame.getState()).toMatchObject({ merged: moved, profile: { handle: "Pipette_Pal" } });
  });
});

describe("starting without a connection", () => {
  it("is not taken for a guest with an empty Codex: it says so, and trying again picks everything up", async () => {
    await signedIn(session);
    useGame.setState({ profile: null, codex: null, health: null });
    down = ["all"];
    start();
    await settle();
    expect(useGame.getState()).toMatchObject({ settled: true, profile: null, codex: null });
    const [toast] = useApp.getState().toasts;
    expect(toast).toMatchObject({ tone: "warning", title: "The game server can't be reached. Your drawing is safe; try again in a moment.", action: { label: "Try again" } });
    down = [];
    toast!.action!.run();
    await settle();
    expect(useGame.getState()).toMatchObject({ profile: { handle: "Pipette_Pal" }, codex });
  });

  it("starts by itself when the network comes back, and only then", async () => {
    start();
    await settle();
    asked = [];
    reconnect();
    await settle();
    expect(asked, "nothing was wrong").toEqual([]);
    down = ["all"];
    start();
    await settle();
    [asked, down] = [[], []];
    reconnect();
    await settle();
    expect(paths()).toEqual(["GET /api/health", "GET /api/game/codex"]);
  });

  it("stops asking for a session once the server has said that there is none", async () => {
    localStorage.setItem("moleculeforge.game.signedIn", "yes");
    const refresh = ANSWERS["POST /api/auth/refresh"];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const call = `${init.method} ${url}`;
      asked.push(call);
      const over = call === "POST /api/auth/refresh";
      return Promise.resolve(new Response(JSON.stringify(over ? { error: "UNAUTHORIZED" } : ANSWERS[call]), { status: over ? 401 : 200, headers: { "Content-Type": "application/json" } }));
    });
    expect(refresh).toBeDefined();
    await boot("#play");
    expect(paths()).toContain("POST /api/auth/refresh");
    asked = [];
    await boot("#play");
    expect(paths()).not.toContain("POST /api/auth/refresh");
  });
});
