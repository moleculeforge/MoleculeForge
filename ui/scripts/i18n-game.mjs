/**
 * The game's part of the i18n gate (run by check-i18n.mjs). The game's texts (game.json) and the ones its server writes
 * itself (server.json: e-mails and the certificate page) exist in English and Thai; any other language may add them,
 * and is then held to the same rules. On top of those rules this fails when:
 *  - the game or its server uses a text that does not exist, or a text is never used;
 *  - a value family has no text: quests, albums, medals, rewards, ribbons, cosmetics, functional groups, structure
 *    problems, calculation topics and answers, error codes (all from shared/src), and the game's own sets of values.
 */
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

export const GAME_NAMESPACES = ["game", "server"];
export const GAME_LANGUAGES = ["en", "th"];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every `game:` text the sources mention: whole keys, and patterns for keys with a value in them. */
function mentions(sources) {
  const whole = new Map();
  const patterns = new Map();
  for (const { file, text } of sources) {
    for (const m of text.matchAll(/["'`]game:([\w.-]+)["'`]/g)) whole.set(m[1], file);
    // Template keys, up to their closing backquote; a `${…}` may itself contain braces and quotes.
    for (const m of text.matchAll(/`game:([\w.-]*\$\{(?:[^`{}]|\{[^`{}]*\})*\}(?:[\w.-]|\$\{(?:[^`{}]|\{[^`{}]*\})*\})*)`/g)) {
      const pattern = m[1].split(/\$\{(?:[^`{}]|\{[^`{}]*\})*\}/).map(escape).join("[\\w-]+");
      patterns.set(m[1], { file, matches: new RegExp(`^${pattern}$`) });
    }
  }
  return { whole, patterns };
}

export async function checkGame({ ui, catalog, sources, fail, requireKey }) {
  const repo = join(ui, "..");
  const read = (path) => readFileSync(join(repo, path), "utf8");
  const shared = (name) => import(new URL(`../../shared/src/${name}.ts`, import.meta.url));
  const en = Object.keys(catalog.en.game);

  // ---- texts and the places that use them
  const { whole, patterns } = mentions(sources.map((path) => ({ file: relative(ui, path), text: readFileSync(path, "utf8") })));
  for (const [key, file] of whole) if (!(key in catalog.en.game)) fail(`${file}: unknown i18n key game:${key}`);
  for (const [key, { file, matches }] of patterns) if (!en.some((k) => matches.test(k))) fail(`${file}: no text matches game:${key}`);
  for (const key of en) if (!whole.has(key) && ![...patterns.values()].some((p) => p.matches.test(key))) fail(`game:${key} is never used`);

  const serverSources = ["server/src/auth/accounts.ts", "server/src/api/pages.ts"].map(read).join("\n");
  for (const key of Object.keys(catalog.en.server)) if (!serverSources.includes(`"${key.split(".")[1]}"`)) fail(`server:${key} is never used`);
  for (const m of serverSources.matchAll(/\btext\([\w."]+, "(mail|verify)", "(\w+)"/g)) requireKey("server", `${m[1]}.${m[2]}`, "text written by the game server");

  // ---- value families
  const [albums, api, calculations, groups, mastery, quests, rewards, submission] = await Promise.all(
    ["albums", "api", "calculations", "functionalGroups", "mastery", "quests", "rewards", "submission"].map(shared),
  );
  const family = (prefix, values, why, ...suffixes) => {
    if (!values?.length) fail(`${why}: no values found (i18n-game.mjs needs updating)`);
    for (const value of values ?? []) for (const suffix of suffixes.length ? suffixes : [""]) requireKey("game", `${prefix}.${value}${suffix && `.${suffix}`}`, why);
  };
  /** The string members of a union type or a constant list in a source file. */
  const members = (path, start, end = ";") => {
    const text = read(path);
    const from = text.indexOf(start);
    return from < 0 ? [] : [...text.slice(from + start.length, text.indexOf(end, from + start.length)).matchAll(/"([\w-]+)"/g)].map((m) => m[1]);
  };
  const kinds = (path, type) => {
    const text = read(path);
    const from = text.indexOf(`export type ${type} =`);
    return from < 0 ? [] : [...text.slice(from, text.indexOf(";\n\n", from) + 1 || text.indexOf(";\n/", from)).matchAll(/kind: "(\w+)"/g)].map((m) => m[1]);
  };

  family("quest", quests.QUESTS.map((q) => q.id), "Story Clinic visitor", "story", "visitor", "wish");
  family("album", albums.ALBUMS.map((a) => a.code), "sticker album");
  family("medal", rewards.MEDAL_CODES, "medal", "name", "rank");
  family("rewardName", rewards.REWARD_KEYS, "Top 10 reward");
  family("rewardNote", rewards.REWARD_KEYS, "Top 10 reward");
  family("cosmetic", rewards.COSMETIC_IDS, "cosmetic item");
  const isAlbum = (code) => albums.ALBUMS.some((a) => a.code === code);
  family("cosmeticFrom", Object.values(rewards.COSMETICS).map(({ from }) => (isAlbum(from) ? "ALBUM" : from.startsWith("PASS_") ? "PASS" : from)), "source of a cosmetic item");
  family("division", rewards.DIVISIONS, "division");
  family("divisionNote", rewards.DIVISIONS, "division");
  family("pass.tier", rewards.PASS_TIERS.map((_t, i) => i + 1), "season pass tier");
  family("group", groups.FUNCTIONAL_GROUPS, "functional group");
  family("mastery.axis", mastery.MASTERY_AXES, "mastery axis", "name", "note");
  for (const part of ["title", "intro", "missed"]) family(`calc.${part}`, calculations.TOPICS, "calculation topic");
  family("calc.field", members("shared/src/calculations.ts", "export type ProField ="), "formula answer");
  family("solution", [...new Set([...read("shared/src/calculations.ts").matchAll(/steps\.push\(\{ key: "(\w+)"/g)].map((m) => m[1]))], "step of a worked solution");
  family("coach", members("shared/src/precision.ts", "export type IssueCode ="), "structure problem");
  family("coach", [...read("ui/src/game/mascot/coach.ts").matchAll(/key: "(\w+)", params/g)].map((m) => m[1]), "Orbit's advice");
  family("error", [...api.API_ERRORS, "CONNECTION"], "error of the game server");
  family("theme", api.GAME_THEMES, "theme");
  family("mode", submission.GAME_MODES, "game mode", "title", "line", "brief");
  family("frame", members("shared/src/rewards.ts", "export type AvatarFrame ="), "avatar frame");
  family("ambient", ["NONE", ...members("ui/src/game/audio/ambient.ts", "export const AMBIENTS = [", "]")], "soundscape");
  family("nav", ["hub", "studio", "codex", "arena", "profile"], "screen");
  family("bond", members("ui/src/game/bridge/adapter.ts", "export const BOND_MODES = [", "]"), "bond mode");
  family("auth.title", members("ui/src/game/state/game.ts", "export type AuthView ="), "account form");
  family("intro", members("ui/src/game/studio/guide.ts", "export type GuideStep ="), "step of the first molecule");
  family("goal", [...kinds("ui/src/game/state/standing.ts", "Goal"), "guest"], "goal on the monthly table");
  family("remark", kinds("ui/src/game/studio/flow.ts", "Remark").filter((k) => !["advice", "hint", "chooseAtom"].includes(k)), "Orbit's remark");
  family("ribbon", members("ui/src/game/medals/ribbons.ts", "export const RIBBON_IDS = [", "]"), "ribbon", "name", "rule", "leader");

  // ---- Thai joins a name to the verb or preposition before it: "วาง{name}", not "วาง {name}". (A space
  // after it is a clause break, which Thai does use.) Handles are left alone: they are often Latin.
  const JOINED = /\{\s*(name|album|theme|reward|quest|group|title)\s*\}/g;
  const THAI = /[\u0E00-\u0E7F]/;
  for (const [key, message] of Object.entries(catalog.th?.game ?? {})) {
    if (typeof message !== "string") continue;
    for (const hit of message.matchAll(JOINED)) {
      const before = message.slice(0, hit.index);
      if (/\s$/.test(before) && THAI.test(before.trimEnd().slice(-1))) fail(`th/game:${key}: Thai puts no space before {${hit[1]}}`);
    }
  }
}
