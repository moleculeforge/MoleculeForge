/** T25/T19: the pictures the game hands out — medals, ribbons, cards, certificates and the transcript. */
import { describe, expect, it } from "vitest";
import { certificateSvg, factsOf } from "@/game/cards/certificate";
import { idCardSvg, ID_CARD_SIZE } from "@/game/cards/idCard";
import { anchorOf, corner, dots, RINGS } from "@/game/cards/radar";
import { FONT_STYLE, pdfFromJpeg, withFonts } from "@/game/cards/render";
import { CARD_SIZE, formulaRuns, shareCardSvg } from "@/game/cards/shareCard";
import { transcriptSvg, TRANSCRIPT_SIZE } from "@/game/cards/transcript";
import { structureOf } from "@/game/lib/chem";
import { escapeXml, fitSize, monogram, wrapText } from "@/game/lib/svg";
import { medalMarkup } from "@/game/medals/medalSvg";
import { ribbonMarkup, RIBBON_IDS } from "@/game/medals/ribbons";
import { type CertificateFacts, certificatePayload } from "@shared/certificate.ts";
import { FUNCTIONAL_GROUPS } from "@shared/functionalGroups.ts";
import { MEDAL_CODES, medalFor } from "@shared/rewards.ts";

/** Reads as XML (jsdom's parser says so), and carries nothing that could run. */
function wellFormed(markup: string, what: string): Document {
  const svg = markup.startsWith("<svg") ? markup : `<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`;
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  expect(doc.querySelector("parsererror")?.textContent ?? "", what).toBe("");
  expect(svg).not.toMatch(/<script|javascript:|onload=|onerror=/i);
  return doc;
}

const words = { points: "points", band: "Band 3", line: "Built in MoleculeForge" };

describe("medals and ribbons", () => {
  it("draws all ten ranks, each its own picture, with its own gradient ids", () => {
    const seen = new Set<string>();
    for (const code of MEDAL_CODES) {
      const markup = medalMarkup(code, { prefix: code.slice(0, 4), stars: 2, title: code });
      wellFormed(markup, code);
      expect(markup).toContain(`<title>${code}</title>`);
      seen.add(markup);
    }
    expect(seen.size).toBe(MEDAL_CODES.length);
    expect([1, 2, 3, 4, 10].map((r) => medalFor(r))).not.toContain(null);
    expect(medalFor(11)).toBeNull();
  });

  it("puts every medal of one page in its own name space", () => {
    const page = `<svg xmlns="http://www.w3.org/2000/svg">${MEDAL_CODES.map((c, i) => medalMarkup(c, { prefix: `m${i}`, x: i * 40 })).join("")}</svg>`;
    const doc = wellFormed(page, "page of medals");
    const ids = [...doc.querySelectorAll("linearGradient")].map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("draws the five special ribbons", () => {
    for (const id of RIBBON_IDS) wellFormed(ribbonMarkup(id, { width: 80 }), id);
    expect(new Set(RIBBON_IDS.map((id) => ribbonMarkup(id))).size).toBe(RIBBON_IDS.length);
  });

  it("shows the stars a repeat laureate has earned", () => {
    const none = medalMarkup("SOVEREIGN_PLATINUM_GOLD_1", { stars: 0 });
    const three = medalMarkup("SOVEREIGN_PLATINUM_GOLD_1", { stars: 3 });
    expect(three.length).toBeGreaterThan(none.length);
  });
});

describe("what goes into a picture is what comes out", () => {
  it("keeps a name that looks like markup as text", () => {
    const nasty = '<script>alert("x")</script> & "friends"';
    expect(escapeXml(nasty)).not.toContain("<");
    const card = shareCardSvg({ snapshot: structureOf("water")!, name: nasty, formula: "H2O", score: 30, base: 120, theme: "quantum-midnight", lang: "en", words });
    const doc = wellFormed(card, "share card");
    expect(doc.querySelector("script")).toBeNull();
    expect(card).toContain("&#60;script&#62;");
  });

  it("drops characters that no XML may hold", () => {
    expect(escapeXml("a\u0000b\u001fc")).toBe("abc");
    expect(escapeXml("ก\u200bข")).toContain("ก");
  });

  it("writes a formula with its numbers lowered", () => {
    const runs = formulaRuns("C6H12O6");
    expect(runs).toContain('<tspan dy="0.22em"');
    wellFormed(`<text>${runs}</text>`, "formula");
    expect(formulaRuns("H2O")).toContain("H");
  });
});

describe("the share card and the ID card", () => {
  it("draws a share card the right size, with the molecule in it", () => {
    const card = shareCardSvg({ snapshot: structureOf("caffeine")!, name: "Caffeine", formula: "C8H10N4O2", score: 420, base: 480, theme: "cozy-botanical", lang: "en", words });
    const doc = wellFormed(card, "share card");
    expect(doc.documentElement.getAttribute("width")).toBe(String(CARD_SIZE[0]));
    expect(doc.querySelectorAll("circle").length).toBeGreaterThan(5);
  });

  it("draws an ID card for a brand new player and for a decorated one", () => {
    const base = {
      handle: "Pipette_Pal", school: null, frame: "DEFAULT" as const, theme: "daylight-studio" as const, scores: [],
      showpiece: null, medals: [], stats: [["Molecules", "0"]] as const, emblems: [],
      words: { title: "Chemist ID", since: "New today", spectrum: "Your spectrum" },
    };
    const plain = idCardSvg(base);
    const doc = wellFormed(plain, "plain ID card");
    expect(doc.documentElement.getAttribute("height")).toBe(String(ID_CARD_SIZE[1]));
    const rich = idCardSvg({
      ...base, handle: "น้ำฝน_เคมี", school: "Siam Science School", frame: "ORBITAL_GOLD", scores: [120, 300, 90],
      showpiece: { snapshot: structureOf("glucose")!, name: "Glucose" },
      medals: [{ code: "SOVEREIGN_PLATINUM_GOLD_1", stars: 2 }, { code: "VANGUARD_TOP10_HONOR_6_10", stars: 0 }],
      stats: [["Molecules", "3"], ["Best", "300"]], emblems: [{ text: "Pioneer", shiny: true }],
    });
    wellFormed(rich, "rich ID card");
    expect(rich).toContain("น้ำฝน_เคมี");
  });

  it("takes the first letter that can be drawn, never a Thai vowel that stands before it", () => {
    expect(monogram("Pipette_Pal")).toBe("P");
    expect(monogram("เคมี")).toBe("ค");
    expect(monogram("น้ำฝน_เคมี")).toBe("น");
    expect(monogram("_")).toBe("?");
    expect(monogram("")).toBe("?");
  });

  it("shrinks a long name instead of letting it run off the card", () => {
    expect(fitSize("Pal", 470, 60)).toBe(60);
    expect(fitSize("A_very_long_handle_indeed_yes", 470, 60)).toBeLessThan(60);
    expect(wrapText("one two three four five six", 120, 16, "en").length).toBeGreaterThan(1);
    expect(wrapText("ฉันสร้างโมเลกุลน้ำในห้องทดลอง", 120, 16, "th").length).toBeGreaterThan(1);
  });
});

describe("certificates", () => {
  const facts: CertificateFacts = {
    certId: "MF-2026-05-0001", seasonCode: "2026-05", finalRank: 1, userId: "u_7f3a", chemistHandle: "MayFlask",
    totalScore: 21_808, calcAccuracyPct: 93, issuedAtIso: "2026-06-01T00:00:00.000Z",
  };
  const certWords = {
    title: "Certificate of Achievement", subtitle: "ใบประกาศเกียรติคุณ", given: "Awarded to", reason: "for finishing season 2026-05 at rank 1",
    reasonOther: "ที่จบฤดูกาล 2026-05 ในอันดับ 1", rank: "Rank 1", score: "21,808 points", accuracy: "93% first tries",
    issued: "Issued 1 June 2026", scan: "Scan to check this certificate", number: "MF-2026-05-0001",
  };

  it("prints A4 landscape with a QR code and both languages", () => {
    const svg = certificateSvg({ facts, verifyUrl: "https://example.org/verify/token", medal: "SOVEREIGN_PLATINUM_GOLD_1", stars: 1, words: certWords, lang: "en" });
    const doc = wellFormed(svg, "certificate");
    expect(doc.documentElement.getAttribute("width")).toBe(String(842));
    expect(svg).toContain("ใบประกาศเกียรติคุณ");
    expect(doc.querySelectorAll("path").length).toBeGreaterThan(3);
  });

  it("reads the facts out of a token, and refuses anything else", () => {
    const token = `${btoa(certificatePayload(facts)).replace(/\+/g, "-").replace(/\//g, "_")}.signature`;
    expect(factsOf(token)).toEqual(facts);
    expect(factsOf("not-a-token")).toBeNull();
    expect(factsOf(`${btoa("v1|only|three")}.x`)).toBeNull();
    expect(factsOf("")).toBeNull();
  });
});

describe("the transcript", () => {
  const mastery = [
    { axis: "BONDS" as const, found: 12, goal: 20 },
    { axis: "RINGS" as const, found: 6, goal: 10 },
    { axis: "GROUPS" as const, found: 16, goal: 16 },
    { axis: "STEREO" as const, found: 2, goal: 8 },
    { axis: "IONS" as const, found: 0, goal: 6 },
  ];

  it("draws the radar from the mastery values", () => {
    expect(corner(0, 5, 100)).toEqual([0, -100]);
    expect(anchorOf(0, 4)).toBe("middle");
    expect(RINGS.at(-1)).toBe(1);
    const far = dots(mastery, 100);
    expect(far).toHaveLength(5);
    // Nothing found still shows a dot near the centre, so the shape never collapses to a point.
    expect(Math.hypot(...far.at(-1)!)).toBeGreaterThan(0);
    expect(Math.hypot(...far[2]!)).toBeCloseTo(100, 0);
  });

  it("prints A4 portrait with every functional group listed", () => {
    const svg = transcriptSvg({
      handle: "MayFlask", school: null, scores: [300, 120], values: mastery, groups: new Set(["ALCOHOL", "KETONE"]),
      stats: [["Molecules", "42"]],
      words: { title: "Transcript", note: "A record of what has been built", groups: "Functional groups", issued: "Issued today", axis: (m) => m.axis, value: (m) => `${m.found} of ${m.goal}`, group: (g) => g },
      lang: "en",
    });
    const doc = wellFormed(svg, "transcript");
    expect(doc.documentElement.getAttribute("height")).toBe(String(TRANSCRIPT_SIZE[1]));
    for (const group of FUNCTIONAL_GROUPS) expect(svg).toContain(group);
  });
});

describe("the files themselves", () => {
  it("brings the fonts along, so a card reads the same on any device", () => {
    expect(FONT_STYLE).toContain("@font-face");
    expect(FONT_STYLE).toContain("U+0E01-0E5B");
    const svg = withFonts('<svg xmlns="http://www.w3.org/2000/svg"><text>ก</text></svg>');
    expect(svg.indexOf("@font-face")).toBeLessThan(svg.indexOf("<text>"));
    expect(withFonts(svg).match(/@font-face/g)).toHaveLength(8);
  });

  it("writes a PDF a reader can open, with the title in it", () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0, 1, 2, 3, 0xff, 0xd9]);
    const pdf = pdfFromJpeg(jpeg, [1200, 630], [842, 595], "ใบประกาศ MayFlask");
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 842 595]");
    expect(text).toContain("/Filter /DCTDecode");
    expect(text).toMatch(/\/Title <FEFF[0-9A-F]+>/);
    const table = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(table, table + 4)).toBe("xref");
    const first = Number(/\n(\d{10}) 00000 n/.exec(text)![1]);
    expect(text.slice(first, first + 7)).toBe("1 0 obj");
  });
});
