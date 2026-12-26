/** Rules for what players may call themselves and write where others can read it. */

/** NFKC, except that the Thai vowel sara am stays one letter: "น้ำ" taken apart puts the tone mark below its ring. */
const compose = (text: string): string => text.normalize("NFKC").replace(/\u0E4D([\u0E48-\u0E4B]?)\u0E32/g, "$1\u0E33");

export type HandleProblem = "LENGTH" | "SCRIPT" | "RESERVED";
export type HandleResult = { readonly ok: true; readonly handle: string; readonly skeleton: string } | { readonly ok: false; readonly problem: HandleProblem };

const RESERVED = [
  "admin", "administrator", "system", "moderator", "mod", "staff", "support", "root", "official", "moleculeforge",
  "orbit", "champion", "server", "security", "teacher", "null", "undefined", "me", "guest",
];

/**
 * What a handle looks like at a glance: letters and digits that are easily mistaken for each other
 * become one, separators disappear. Two handles with one skeleton cannot both exist.
 */
export function handleSkeleton(handle: string): string {
  return handle
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[-_.]/g, "")
    .replace(/0/g, "o")
    .replace(/[1i|]/g, "l")
    .replace(/5/g, "s")
    .replace(/rn/g, "m")
    .replace(/vv/g, "w");
}
const reserved = new Set(RESERVED.map(handleSkeleton));

/**
 * Normalise (NFKC) and check a chemist handle: 3–24 characters from the Latin and Thai alphabets,
 * digits and - _ . in between. Every other script is refused, so a Cyrillic "А" can never pose as a
 * Latin one.
 */
export function checkHandle(raw: unknown): HandleResult {
  if (typeof raw !== "string" || raw.length > 200) return { ok: false, problem: "LENGTH" };
  const handle = compose(raw).trim();
  const length = [...handle].length;
  if (length < 3 || length > 24) return { ok: false, problem: "LENGTH" };
  const thaiMark = "\\u0E31\\u0E34-\\u0E3A\\u0E47-\\u0E4E";
  if (!/^[A-Za-z0-9\u0E01-\u0E3A\u0E40-\u0E4E\u0E50-\u0E59_.-]+$/.test(handle)) return { ok: false, problem: "SCRIPT" };
  // Thai vowels and tone marks need a consonant below them, and never pile up.
  if (new RegExp(`^[${thaiMark}]|[A-Za-z0-9_.-][${thaiMark}]|[${thaiMark}]{3}`).test(handle)) return { ok: false, problem: "SCRIPT" };
  if (!/^[A-Za-z0-9\u0E01-\u0E2E\u0E40-\u0E44]/.test(handle) || /[-_.]{2}|[-_.]$/.test(handle)) return { ok: false, problem: "SCRIPT" };
  const skeleton = handleSkeleton(handle);
  if (reserved.has(skeleton)) return { ok: false, problem: "RESERVED" };
  return { ok: true, handle, skeleton };
}

/** Plain text for tips and school names: no markup, control or direction-changing characters, one line. */
export function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string" || raw.length > max * 8) return null;
  const text = compose(raw)
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>]/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 0 && [...text].length <= max ? text : null;
}

export const MAX_TIP = 140;
export const MAX_SCHOOL = 80;

/** Deliberately plain: one @, no spaces, a dot in the domain. The one-time code proves the rest. */
export const cleanEmail = (raw: unknown): string | null => {
  if (typeof raw !== "string" || raw.length > 254) return null;
  const email = raw.normalize("NFKC").trim().toLowerCase();
  return /^[^\s@<>"'\\,;:()[\]]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) && !email.includes("..") ? email : null;
};
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
export const passwordOk = (raw: unknown): raw is string => typeof raw === "string" && raw.length >= PASSWORD_MIN && raw.length <= PASSWORD_MAX && new Set(raw).size >= 5;
