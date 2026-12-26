/** Everything that travels between the game and its server. Both sides import these types. */
import type { ScoreBreakdown } from "./scoring.ts";
import type { CalcMode, ProField } from "./calculations.ts";
import type { ChemIssue } from "./precision.ts";
import type { Clue } from "./mystery.ts";
import type { AvatarFrame, CosmeticId, Division, MedalCode, RewardKey, AtomSkin } from "./rewards.ts";
import type { GameMode } from "./submission.ts";

export const GAME_THEMES = ["quantum-midnight", "cozy-botanical", "daylight-studio"] as const;
export type GameTheme = (typeof GAME_THEMES)[number];

export const API_ERRORS = [
  "BAD_REQUEST", "UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "METHOD_NOT_ALLOWED", "RATE_LIMITED", "INTERNAL", "ORIGIN",
  "HANDLE_LENGTH", "HANDLE_SCRIPT", "HANDLE_RESERVED", "HANDLE_TAKEN", "EMAIL_INVALID", "PASSWORD_WEAK", "MAIL_UNAVAILABLE", "MAIL_FAILED", "MAIL_LIMIT",
  "OTP_INVALID", "OTP_EXPIRED", "CREDENTIALS", "TOKEN_REUSED", "RESET_INVALID", "OAUTH_UNAVAILABLE", "OAUTH_FAILED", "ACCOUNT_EXISTS",
  "NONCE_UNKNOWN", "NONCE_USED", "NONCE_EXPIRED", "NONCE_MODE", "TOO_FAST", "GRAPH", "MYSTERY_SOLVED", "HINTS_USED_UP",
  "NOT_CHAMPION", "PICK_TAKEN", "NOT_TOP_THREE", "TIP_INVALID", "TIP_BAND", "NOT_UNLOCKED", "LAYOUT_INVALID", "NOT_OWNED", "CERTIFICATE_INVALID", "SCHOOL_INVALID",
] as const;
export type ApiErrorCode = (typeof API_ERRORS)[number];

export interface Health {
  readonly ok: true;
  readonly email: boolean;
  readonly oauth: readonly OAuthProvider[];
}
export const OAUTH_PROVIDERS = ["google", "apple", "microsoft"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

export interface Profile {
  readonly handle: string;
  /** The handle was made up by the server (first sign-in with Google, Apple or Microsoft) and may be changed once. */
  readonly handleTemporary: boolean;
  readonly school: string | null;
  readonly lang: "TH" | "EN";
  readonly theme: GameTheme;
  readonly calcMode: "VISUAL" | "PRO";
  readonly frame: AvatarFrame;
  readonly skin: AtomSkin;
  readonly title: RewardKey | null;
  readonly stardust: number;
  readonly laureateMonths: number;
  readonly createdAt: string;
}
export interface Session {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
  readonly profile: Profile;
  readonly merged?: MergeResult;
}
export interface MergeResult {
  readonly merged: number;
  readonly newMolecules: number;
  readonly rankedPoints: number;
  readonly stardust: number;
  readonly alreadyMerged: boolean;
}

export interface NonceGrant {
  readonly challengeNonce: string;
  readonly expiresAt: string;
}

export interface CodexCard {
  readonly key: string | null;
  readonly hash: string;
  readonly formula: string;
  readonly best: number;
  readonly timesBuilt: number;
  readonly discoveredAt: string;
}
export interface ChemistTip {
  readonly rank: number;
  readonly handle: string;
  readonly season: string;
  readonly text: string;
}
export interface CodexState {
  readonly cards: readonly CodexCard[];
  readonly albums: readonly { readonly code: string; readonly found: number; readonly total: number }[];
  readonly quests: readonly string[];
  readonly storyMolecules: readonly string[];
  readonly tips: Readonly<Record<string, readonly ChemistTip[]>>;
  readonly owned: readonly CosmeticId[];
  readonly stardust: number;
  readonly mysteryDays: readonly string[];
}

export interface SynthesisInvalid {
  readonly status: "INVALID";
  readonly issues: readonly ChemIssue[];
  readonly invalidRetries: number;
}
export interface SynthesisCalcRetry {
  readonly status: "CALC_RETRY";
  readonly mode: CalcMode;
  readonly mistakes: readonly ProField[];
}
/** A correct molecule, but not the one the mystery is about. */
export interface SynthesisMiss {
  readonly status: "MYSTERY_MISS";
}
export interface SynthesisScored {
  readonly status: "SCORED";
  readonly hash: string;
  readonly formula: string;
  readonly key: string | null;
  /** The catalogue molecule with the same bonds but other stereochemistry. */
  readonly nearKey: string | null;
  readonly score: ScoreBreakdown;
  readonly calcMode: CalcMode;
  readonly calcPassed: boolean;
  readonly firstTryPro: boolean;
  readonly firstDiscovery: boolean;
  readonly previousBest: number;
  readonly rankedDelta: number;
  readonly seasonScore: number;
  readonly rank: number | null;
  readonly stardust: number;
  readonly albumsCompleted: readonly string[];
  readonly questsCompleted: readonly string[];
  readonly featured: boolean;
  readonly passTier: number;
}
export type SynthesisResult = SynthesisInvalid | SynthesisCalcRetry | SynthesisMiss | SynthesisScored;

export interface MysteryState {
  readonly day: string;
  readonly nextAt: string;
  readonly clues: readonly Clue[];
  readonly totalClues: number;
  /** Seconds until the next clue, when a challenge is running. */
  readonly nextClueIn: number | null;
  readonly solved: boolean;
}

export interface BoardRow {
  readonly rank: number;
  readonly handle: string;
  readonly school: string | null;
  readonly score: number;
  readonly highest: number;
  readonly calcPct: number;
  readonly molecules: number;
  readonly division: Division;
  readonly frame: AvatarFrame;
  readonly laureateMonths: number;
}
export interface RibbonLeader {
  readonly handle: string;
  readonly value: number;
}
export interface SeasonInfo {
  readonly code: string;
  readonly themeTh: string;
  readonly themeEn: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly featuredKey: string | null;
  readonly featuredBy: string | null;
}
export interface MuseumPiece {
  readonly rank: number;
  readonly handle: string;
  readonly medal: MedalCode;
  readonly molecule: string | null;
  readonly score: number;
}
export interface Leaderboard {
  readonly now: string;
  readonly season: SeasonInfo;
  readonly top: readonly BoardRow[];
  readonly divisions: Readonly<Record<Division, readonly BoardRow[]>>;
  readonly ribbons: Readonly<Record<"calculator" | "pioneer" | "rookie" | "streak" | "helper", RibbonLeader | null>>;
  readonly schools: readonly { readonly rank: number; readonly school: string; readonly score: number; readonly students: number }[];
  readonly museum: readonly MuseumPiece[];
  readonly me: BoardRow | null;
}

export interface EarnedReward {
  readonly key: RewardKey;
  readonly season: string;
  readonly rank: number | null;
  readonly medal: MedalCode | null;
  readonly certificateToken: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}
export interface Ceremony {
  /** The latest closed season, or null before the first one ends. */
  readonly season: SeasonInfo | null;
  readonly podium: readonly MuseumPiece[];
  readonly rewards: readonly EarnedReward[];
  readonly history: readonly EarnedReward[];
  readonly championCanPick: boolean;
}

export interface LabItem {
  /** A cosmetic, or "TERRARIUM" with a molecule inside. */
  readonly item: CosmeticId | "TERRARIUM";
  readonly molecule?: string;
  readonly x: number;
  readonly z: number;
  readonly turn: number;
}
export interface LabLayout {
  readonly items: readonly LabItem[];
  readonly outfit: CosmeticId | null;
}
export interface LabVisit {
  readonly handle: string;
  readonly school: string | null;
  readonly frame: AvatarFrame;
  readonly laureateMonths: number;
  readonly molecules: number;
  readonly layout: LabLayout;
}
export const LAB_LIMIT = 40;
/** Half the width of the lab's floor, in metres. */
export const LAB_EXTENT = 5;

export interface CertificateProof {
  readonly valid: true;
  readonly certId: string;
  readonly season: string;
  readonly rank: number;
  readonly handle: string;
  readonly score: number;
  readonly calcAccuracyPct: number;
  readonly issuedAt: string;
}

export interface SubmissionRequest {
  readonly gameMode: GameMode;
  readonly challengeNonce: string;
  readonly atoms: readonly object[];
  readonly bonds: readonly object[];
  readonly calculationSubmission: object;
  readonly invalidSubmitRetries: number;
  readonly hintsUsed: number;
}
