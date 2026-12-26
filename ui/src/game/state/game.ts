/** Where the player is, who they are, what they have chosen, and the challenge they are working on. */
import i18next from "i18next";
import { create } from "zustand";
import { changeLanguage, type LocaleCode } from "@/lib/i18n";
import { readPreference, writePreference } from "@/lib/preferences";
import type { CodexState, GameTheme, Health, LabLayout, MergeResult, Profile, Session } from "@shared/api.ts";
import { ATOM_SKINS, type AtomSkin, type CosmeticId } from "@shared/rewards.ts";
import type { GameMode } from "@shared/submission.ts";
import { AMBIENTS, type AmbientId } from "../audio/ambient";
import { bridge } from "../bridge/adapter";
import { later, report } from "../lib/say";
import { createService, type GameService, RemoteGameService, ServiceError } from "../service";
import { loadLocalLab, saveLocalLab } from "../service/progress";
import { EMPTY_LAB } from "../service/types";
import { applyGameTheme, isGameTheme } from "../themes/theme";
import { audio } from "./audio";

export const SCREENS = ["portal", "hub", "studio", "codex", "arena", "profile", "decorate"] as const;
export type Screen = (typeof SCREENS)[number];

/** What the player is building for. A challenge is opened by the service, which keeps its time and counts. */
export interface Challenge {
  readonly mode: GameMode;
  readonly nonce: string;
  /** Catalogue molecule to build; null in free play and in the mystery, whose answer the game does not know. */
  readonly target: string | null;
  readonly quest: string | null;
  readonly hints: number;
  readonly invalid: number;
  /** A wrong Pro answer has been given, so the first-try bonus is gone. */
  readonly missedPro: boolean;
}
export interface ChallengeRequest {
  readonly mode: GameMode;
  readonly target?: string | null;
  readonly quest?: string | null;
}

export type AuthView = "signUp" | "code" | "signIn" | "forgot" | "forgotSent" | "reset";
export type Ambient = AmbientId | "NONE";

interface GameState {
  readonly service: GameService;
  readonly screen: Screen;
  /** Handle whose lab is being visited; null for one's own. */
  readonly visiting: string | null;
  readonly health: Health | null;
  readonly profile: Profile | null;
  /** False until an earlier sign-in has been picked up, or found to be over. */
  readonly settled: boolean;
  readonly codex: CodexState | null;
  readonly challenge: Challenge | null;
  readonly auth: AuthView | null;
  readonly resetToken: string | null;
  readonly merged: MergeResult | null;
  readonly theme: GameTheme;
  readonly calcMode: "VISUAL" | "PRO";
  readonly skin: AtomSkin;
  /** The letter of its element on every atom, for whoever cannot go by the colours. */
  readonly letters: boolean;
  readonly effectsLevel: number;
  readonly musicLevel: number;
  readonly ambient: Ambient;
  readonly lab: LabLayout;
  readonly introDone: boolean;
}

const read = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  const value = readPreference(key);
  return allowed.includes(value as T) ? (value as T) : fallback;
};
const level = (key: string, fallback: number): number => {
  const value = Number.parseFloat(readPreference(key) ?? "");
  return value >= 0 && value <= 1 ? value : fallback;
};

export const useGame = create<GameState>(() => ({
  service: createService(),
  screen: "portal",
  visiting: null,
  health: null,
  profile: null,
  settled: false,
  codex: null,
  challenge: null,
  auth: null,
  resetToken: null,
  merged: null,
  theme: read("game.theme", ["quantum-midnight", "cozy-botanical", "daylight-studio"], "quantum-midnight"),
  calcMode: read("game.calcMode", ["VISUAL", "PRO"], "VISUAL"),
  skin: read("game.skin", ATOM_SKINS, "DEFAULT_CPK"),
  letters: read("game.letters", ["on", "off"], "on") === "on",
  effectsLevel: level("game.effects", 0.8),
  musicLevel: level("game.music", 0.4),
  ambient: read<Ambient>("game.ambient", ["NONE", ...AMBIENTS], "LOFI_RAINY_LAB"),
  lab: loadLocalLab(),
  introDone: readPreference("game.intro") === "done",
}));
const { getState: get, setState: set } = useGame;

export const lang = (): "th" | "en" => (i18next.language?.startsWith("th") ? "th" : "en");
/** The server's API when there is one. */
export const remote = (): RemoteGameService | null => {
  const { service } = get();
  return service.online ? service : null;
};

// ---- moving around --------------------------------------------------------------------------------

export function go(screen: Screen, visiting: string | null = null): void {
  if (get().screen === "studio" && screen !== "studio") leaveStudio();
  set({ screen, visiting });
}
function leaveStudio(): void {
  bridge.close();
  set({ challenge: null });
}

/** Open a challenge and the studio with an empty stage. */
export async function play(request: ChallengeRequest): Promise<void> {
  const { service } = get();
  const { challengeNonce } = await service.begin(request.mode);
  bridge.open();
  set({
    challenge: { mode: request.mode, nonce: challengeNonce, target: request.target ?? null, quest: request.quest ?? null, hints: 0, invalid: 0, missedPro: false },
    screen: "studio", visiting: null,
  });
}
/** Keep the drawing but take a new challenge: after a success, or when the old one has run out. */
export async function renewChallenge(): Promise<Challenge> {
  const { service, challenge } = get();
  const mode = challenge?.mode ?? "ZEN_SANDBOX";
  const { challengeNonce } = await service.begin(mode);
  const next: Challenge = { mode, nonce: challengeNonce, target: challenge?.target ?? null, quest: challenge?.quest ?? null, hints: 0, invalid: 0, missedPro: false };
  set({ challenge: next });
  return next;
}
export const noteChallenge = (patch: Partial<Pick<Challenge, "hints" | "invalid" | "missedPro">>): void => set((s) => ({ challenge: s.challenge && { ...s.challenge, ...patch } }));

// ---- choices --------------------------------------------------------------------------------------

/** Tell the account about a choice. It already applies on this device, so a failure is not worth an interruption. */
function sync(patch: Parameters<RemoteGameService["updateProfile"]>[0]): void {
  if (!get().profile) return;
  remote()?.updateProfile(patch).then((profile) => set({ profile }), () => undefined);
}
export function setTheme(theme: GameTheme): void {
  writePreference("game.theme", theme);
  applyGameTheme(theme);
  set({ theme });
  sync({ theme });
}
export function setCalcMode(calcMode: "VISUAL" | "PRO"): void {
  writePreference("game.calcMode", calcMode);
  set({ calcMode });
  sync({ calcMode });
}
export function setSkin(skin: AtomSkin): void {
  writePreference("game.skin", skin);
  set({ skin });
  sync({ skin });
}
export function setLetters(letters: boolean): void {
  writePreference("game.letters", letters ? "on" : "off");
  set({ letters });
}
export async function setLanguage(code: LocaleCode): Promise<void> {
  await changeLanguage(code);
  sync({ lang: code === "th" ? "TH" : "EN" });
}
export function setLevels(effectsLevel: number, musicLevel: number): void {
  writePreference("game.effects", String(effectsLevel));
  writePreference("game.music", String(musicLevel));
  audio.setLevels({ effects: effectsLevel, music: musicLevel });
  set({ effectsLevel, musicLevel });
}
export function setAmbient(ambient: Ambient): void {
  writePreference("game.ambient", ambient);
  audio.playAmbient(ambient === "NONE" ? null : ambient);
  set({ ambient });
}
export function finishIntro(): void {
  writePreference("game.intro", "done");
  set({ introDone: true });
}
/** Save the furniture: with the account when signed in, otherwise on this device. */
export async function saveLab(lab: LabLayout): Promise<void> {
  const [server, { profile }] = [remote(), get()];
  const saved = server && profile ? await server.saveLab(profile.handle, lab) : lab;
  saveLocalLab(saved);
  set({ lab: saved });
}
/** A cosmetic of the lab's owner, for places that only need to know the outfit. */
export const outfitOf = (lab: LabLayout): CosmeticId | null => lab.outfit;

// ---- the account ------------------------------------------------------------------------------------

export async function refreshCodex(): Promise<void> {
  const codex = await get().service.codex();
  set({ codex });
}

const SIGNED_IN = "game.signedIn";
/** What the server could not be told: "signOut", or "merge" for a guest's work that belongs to the account. The next start catches up on it. */
const OWED = "game.owed";
/** Do what is owed. False when the server cannot be reached or refuses for now; then it stays owed. */
async function settle(what: "signOut" | "merge", work: () => Promise<void>): Promise<boolean> {
  writePreference(OWED, what);
  try {
    await work();
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    return false;
  }
  writePreference(OWED, "");
  return true;
}
/** Take over what the account says: its theme, calculation mode and atoms follow the player to every device. */
async function welcome(session: Session): Promise<void> {
  const { profile } = session;
  writePreference(SIGNED_IN, "yes");
  if (isGameTheme(profile.theme)) {
    writePreference("game.theme", profile.theme);
    applyGameTheme(profile.theme);
  }
  writePreference("game.calcMode", profile.calcMode);
  writePreference("game.skin", profile.skin);
  set({ profile, theme: profile.theme, calcMode: profile.calcMode, skin: profile.skin, ...(session.merged && session.merged.merged > 0 ? { merged: session.merged } : {}) });
  const visit = await remote()?.visitLab(profile.handle);
  if (!visit) return;
  const own = get().lab;
  const empty = visit.layout.items.length === 0 && visit.layout.outfit === null;
  // A lab furnished as a guest moves in with its owner; one on the account wins over the device's. What cannot be moved
  // now (the server does not answer, or a guest's pieces have not arrived yet) stays on this device for the next start.
  if (empty && (own.items.length > 0 || own.outfit)) await saveLab(own).catch(() => set({ lab: EMPTY_LAB }));
  else {
    saveLocalLab(visit.layout);
    set({ lab: visit.layout });
  }
}

export function openAuth(auth: AuthView | null): void {
  set({ auth });
}
export const dismissMerge = (): void => set({ merged: null });

/** Any sign-in: collect what was built as a guest, then bring the profile, Codex and lab up to date. */
export async function signedIn(session: Session): Promise<void> {
  let { merged } = session;
  writePreference(OWED, ""); // this sign-in replaces one whose end the server has not heard of
  const moved = merged !== undefined || (await settle("merge", async () => void (merged = await remote()?.mergeGuest())));
  if (!moved) later(i18next.t("game:auth.mergeLater"), i18next.t("game:auth.mergeLaterNote"));
  await welcome({ ...session, ...(merged ? { merged } : {}) });
  await refreshCodex();
}
/** Leave the account on this device at once, whether or not the server can be told now that its session is over. */
export async function signOut(): Promise<void> {
  writePreference(SIGNED_IN, "");
  saveLocalLab(EMPTY_LAB);
  writePreference("game.skin", "DEFAULT_CPK");
  set({ profile: null, codex: null, lab: EMPTY_LAB, skin: "DEFAULT_CPK" });
  go("portal");
  if (await settle("signOut", async () => remote()?.signOut())) await refreshCodex();
  else later(i18next.t("game:auth.signOutLater"), i18next.t("game:auth.signOutLaterNote"));
}

/** Read "#play/…": where a link from the server or an e-mail wants the player to go. */
export function readLink(hash: string): { kind: "play" | "reset" | "welcome" | "oauth-failed" | "lab"; value: string } | null {
  const [, kind = "play", value = ""] = /^#play(?:\/([a-z-]+)(?:\/([^/]*))?)?$/.exec(hash) ?? [];
  if (!hash.startsWith("#play")) return null;
  let text = value;
  try {
    text = decodeURIComponent(value);
  } catch {
    // not percent-encoded; use it as it is
  }
  return kind === "reset" || kind === "welcome" || kind === "oauth-failed" || kind === "lab" ? { kind, value: text } : { kind: "play", value: "" };
}

/** Bring the game to life: follow a link, catch up on what is owed, pick up an earlier sign-in, load the Codex. */
export async function boot(hash: string = window.location.hash): Promise<void> {
  const link = readLink(hash);
  const server = remote();
  if (link && link.kind !== "play") history.replaceState(null, "", "#play"); // a reset token does not stay in the address bar
  // Back from another provider's sign-in page: there is a session now, and a guest's work to move into the account.
  if (link?.kind === "welcome") {
    writePreference(SIGNED_IN, "yes");
    writePreference(OWED, "merge");
  }
  if (link?.kind === "reset") set({ resetToken: link.value, auth: "reset" });
  if (link?.kind === "lab" && link.value) set({ screen: "decorate", visiting: link.value });
  if (server) {
    server.onSession = (session) => {
      if (!session && get().profile) {
        writePreference(SIGNED_IN, "");
        set({ profile: null });
      }
    };
    try {
      set({ health: await server.health() });
      if (readPreference(OWED) === "signOut") await settle("signOut", () => server.signOut());
      // Asking for a session that cannot exist would only fill the log with refusals.
      if (readPreference(SIGNED_IN) === "yes") {
        const session = await server.refresh();
        if (!session) writePreference(SIGNED_IN, "");
        else if (readPreference(OWED) === "merge") await signedIn(session);
        else await welcome(session);
      }
    } finally {
      set({ settled: true });
    }
  }
  set({ settled: true });
  await refreshCodex();
}

let stranded = false;
/** Start the game. If the server cannot be reached the player hears of it, and can try again. */
export function start(): void {
  stranded = false;
  boot().catch((error: unknown) => {
    stranded = true;
    report(error, start);
  });
}
/** The network is back: a start that failed without it is tried again by itself. */
export function reconnect(): void {
  if (stranded) start();
}
