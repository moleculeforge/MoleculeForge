/** What the game asks of its keeper of progress: this device, or a MoleculeForge game server. */
import type { ApiErrorCode, CodexState, LabLayout, MysteryState, NonceGrant, SubmissionRequest, SynthesisResult } from "@shared/api.ts";
import type { GameMode } from "@shared/submission.ts";

/** A refused request. `code` has a text in game:error.<code>. */
export class ServiceError extends Error {
  readonly code: ApiErrorCode | "CONNECTION";
  readonly status: number;
  readonly details: Readonly<Record<string, unknown>>;
  constructor(code: ApiErrorCode | "CONNECTION", status = 0, details: Readonly<Record<string, unknown>> = {}) {
    super(code);
    this.name = "ServiceError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface PlayService {
  /** Open a challenge. Its age, hints and failed attempts are what the score is worked out from. */
  begin(mode: GameMode): Promise<NonceGrant>;
  synthesize(request: SubmissionRequest): Promise<SynthesisResult>;
  /** Spend a hint; returns how many this challenge has used. */
  hint(challengeNonce: string): Promise<number>;
  mystery(challengeNonce: string | null): Promise<MysteryState>;
  codex(): Promise<CodexState>;
}

export const EMPTY_LAB: LabLayout = { items: [], outfit: null };
