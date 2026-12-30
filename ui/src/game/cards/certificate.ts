/** Certificates: A4 landscape, dark ink on white so that they print well, with a QR code that proves them. */
import { type CertificateFacts, parseCertificatePayload } from "@shared/certificate.ts";
import { qrMatrix, qrPath } from "@shared/qr.ts";
import type { MedalCode } from "@shared/rewards.ts";
import { escapeXml, fitSize, wrapText } from "../lib/svg";
import { medalMarkup } from "../medals/medalSvg";

/** The facts inside a certificate's token. Its signature can only be checked by the server, which the QR code asks. */
export function factsOf(token: string): CertificateFacts | null {
  try {
    const base64 = (token.split(".")[0] ?? "").replace(/-/g, "+").replace(/_/g, "/");
    return parseCertificatePayload(new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))));
  } catch {
    return null; // not a token
  }
}

export const CERTIFICATE_SIZE = [842, 595] as const;

export interface CertificateWords {
  readonly title: string;
  /** The same title in the other language. */
  readonly subtitle: string;
  readonly given: string;
  readonly reason: string;
  readonly reasonOther: string;
  readonly rank: string;
  readonly score: string;
  readonly accuracy: string;
  readonly issued: string;
  readonly scan: string;
  readonly number: string;
}

export function certificateSvg({ facts, verifyUrl, medal, stars, words, lang }: { facts: CertificateFacts; verifyUrl: string; medal: MedalCode | null; stars: number; words: CertificateWords; lang: string }): string {
  const other = lang.startsWith("th") ? "en" : "th";
  const matrix = qrMatrix(verifyUrl);
  const cells = matrix.length + 8;
  const nameSize = fitSize(facts.chemistHandle, 560, 46);
  // Text sits left of the medal; both columns share the hairline frame.
  const reason = wrapText(words.reason, 520, 15, lang);
  const translated = wrapText(words.reasonOther, 520, 11.5, other);
  const figures = [[words.rank, `#${facts.finalRank}`], [words.score, facts.totalScore.toLocaleString("en-US")], [words.accuracy, `${facts.calcAccuracyPct}%`]] as const;
  const benzene = Array.from({ length: 6 }, (_v, i) => [Math.cos((i * Math.PI) / 3 + Math.PI / 6), Math.sin((i * Math.PI) / 3 + Math.PI / 6)].map((v) => Math.round(v * 1000) / 1000));
  const hexagon = (x: number, y: number, r: number) => `<polygon points="${benzene.map(([a, b]) => `${x + a! * r},${y + b! * r}`).join(" ")}" fill="none" stroke="#c9973a" stroke-width="1.2"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="842" height="595" viewBox="0 0 842 595"><rect width="842" height="595" fill="#ffffff"/>
<rect x="22" y="22" width="798" height="551" fill="none" stroke="#14264a" stroke-width="1.4"/><rect x="28" y="28" width="786" height="539" fill="none" stroke="#c9973a" stroke-width="0.8"/>
${[[22, 22], [820, 22], [22, 573], [820, 573]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="15" fill="#ffffff"/>${hexagon(x!, y!, 13)}${hexagon(x!, y!, 7)}`).join("")}
<text x="64" y="84" font-size="15" font-weight="500" fill="#14264a">MoleculeForge</text>
<text x="64" y="138" font-size="${fitSize(words.title, 520, 36)}" font-weight="500" fill="#14264a">${escapeXml(words.title)}</text>
<text x="64" y="162" font-size="14" fill="#64748b">${escapeXml(words.subtitle)}</text>
<text x="64" y="212" font-size="13" fill="#64748b">${escapeXml(words.given)}</text>
<text x="64" y="258" font-size="${nameSize}" font-weight="500" fill="#8a5a00" data-field="handle">${escapeXml(facts.chemistHandle)}</text>
<line x1="64" y1="274" x2="560" y2="274" stroke="#c9973a" stroke-width="1"/>
${reason.map((l, i) => `<text x="64" y="${302 + i * 22}" font-size="15" fill="#1e293b">${escapeXml(l)}</text>`).join("")}
${translated.map((l, i) => `<text x="64" y="${302 + reason.length * 22 + 4 + i * 17}" font-size="11.5" fill="#64748b">${escapeXml(l)}</text>`).join("")}
${figures.map(([label, value], i) => `<text x="${64 + i * 172}" y="452" font-size="30" font-weight="500" fill="#14264a">${escapeXml(value)}</text><text x="${64 + i * 172}" y="472" font-size="${Math.min(11.5, fitSize(label, 160, 12))}" fill="#64748b">${escapeXml(label)}</text>`).join("")}
<text x="64" y="522" font-size="11" fill="#475569">${escapeXml(words.issued)}</text><text x="64" y="540" font-size="9.5" fill="#64748b">${escapeXml(words.number)}</text>
${medal ? medalMarkup(medal, { prefix: "c", stars, x: 604, y: 62, width: 172 }) : ""}
<g transform="translate(628 350)"><rect width="124" height="124" fill="#ffffff"/><path transform="scale(${124 / cells}) translate(4 4)" d="${qrPath(matrix)}" fill="#0b1120"/></g>
${wrapText(words.scan, 176, 10, lang).map((l, i) => `<text x="690" y="${490 + i * 14}" text-anchor="middle" font-size="10" fill="#475569">${escapeXml(l)}</text>`).join("")}</svg>`;
}
