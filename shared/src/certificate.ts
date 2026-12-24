/** The signed text of a certificate. Signing and comparing happen on the server only. */
export interface CertificateFacts {
  readonly certId: string;
  readonly seasonCode: string;
  readonly finalRank: number;
  readonly userId: string;
  readonly chemistHandle: string;
  readonly totalScore: number;
  readonly calcAccuracyPct: number;
  readonly issuedAtIso: string;
}

export const certificatePayload = (f: CertificateFacts): string =>
  ["v1", f.certId, f.seasonCode, f.finalRank, f.userId, f.chemistHandle, f.totalScore, f.calcAccuracyPct, f.issuedAtIso].join("|");

/** The facts in a payload, or null when it is not one. Handles cannot contain "|" (identity.ts). */
export function parseCertificatePayload(payload: string): CertificateFacts | null {
  const parts = payload.split("|");
  if (parts.length !== 9 || parts[0] !== "v1") return null;
  const [, certId, seasonCode, rank, userId, chemistHandle, score, accuracy, issuedAtIso] = parts as [string, string, string, string, string, string, string, string, string];
  const [finalRank, totalScore, calcAccuracyPct] = [rank, score, accuracy].map(Number) as [number, number, number];
  if (![finalRank, totalScore, calcAccuracyPct].every(Number.isFinite) || Number.isNaN(Date.parse(issuedAtIso))) return null;
  return { certId, seasonCode, finalRank, userId, chemistHandle, totalScore, calcAccuracyPct, issuedAtIso };
}
