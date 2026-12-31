#!/usr/bin/env node
/**
 * i18n coverage gate (run in CI and by `pnpm i18n:check`). Fails when:
 *  1. a locale is missing a key that English has, or has an extra one;
 *  2. a message is not valid ICU MessageFormat, or its placeholders differ from English: by name, or by being
 *     written plainly where English formats a number, or as a number where English shows a value as it is;
 *  3. a key used in the UI source does not exist;
 *  4. a value family produced by the data, the compute sidecar or the desktop shell has no translation
 *     (element names, categories, crystal structures, uses, notes, issue codes, fixes,
 *     library categories, pKa groups, property names, job stages, heat-map properties, simulation
 *     warnings, progress details, error codes, and the repair report's method names, details,
 *     energies and failure reasons);
 *  5. an issue/fix template uses a placeholder the sidecar does not send, or shows a decimal it sends
 *     (chem/issues.py DECIMAL_PARAMS) without number formatting, which would print 1.543 where the
 *     language writes 1,543;
 *  6. JSX contains hard-coded user-facing English text;
 *  7. a plural lacks a form its language needs (Russian one/few/many/other, French one/many/other…),
 *     or has a form its language never uses;
 *  8. the languages offered in src/lib/locales.ts and the catalogues in src/locales differ;
 *  9. French text has an ordinary space where its typography needs a no-break one (before : ; ! ? and », after «),
 *     which lets a line break leave the punctuation alone at the start of a line;
 * 10. a text speaks to the reader another way than the language's other texts do (usted beside tú, Sie beside du),
 *     or writes a unit in other letters (K beside К in Russian).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";

const ui = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(ui, "..");
// The languages offered (src/lib/locales.ts), English first; each must have a folder of catalogues.
const offered = [...readFileSync(join(ui, "src/lib/locales.ts"), "utf8").matchAll(/\{ code: "([A-Za-z-]+)", label: "/g)].map((m) => m[1]);
const folders = readdirSync(join(ui, "src/locales")).filter((name) => statSync(join(ui, "src/locales", name)).isDirectory());
// Checked: the languages that are both offered and present (a missing folder is reported below).
const LOCALES = ["en", ...offered.filter((l) => l !== "en" && folders.includes(l))];
const NAMESPACES = ["common", "elements", "issues"];
const errors = [];
const fail = (msg) => errors.push(msg);

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") flatten(v, key, out);
    else out[key] = String(v);
  }
  return out;
}

function argNames(message, where) {
  const names = new Set();
  const walk = (nodes) => {
    for (const n of nodes) {
      if ([TYPE.argument, TYPE.number, TYPE.date, TYPE.time].includes(n.type)) names.add(n.value);
      if (n.type === TYPE.select || n.type === TYPE.plural) {
        names.add(n.value);
        for (const opt of Object.values(n.options)) walk(opt.value);
      }
      if (n.type === TYPE.tag) walk(n.children);
    }
  };
  try {
    walk(parse(message, { requiresOtherClause: true }));
  } catch (err) {
    fail(`${where}: invalid ICU message (${err.message}): ${message}`);
  }
  return names;
}

/** Each placeholder's kinds: "argument" (plain), "number", "date", "time", "select", "plural". */
function argKinds(message) {
  const kinds = new Map();
  const add = (name, kind) => kinds.set(name, new Set([...(kinds.get(name) ?? []), kind]));
  const NAMES = { [TYPE.argument]: "argument", [TYPE.number]: "number", [TYPE.date]: "date", [TYPE.time]: "time", [TYPE.select]: "select", [TYPE.plural]: "plural" };
  const walk = (nodes) => {
    for (const n of nodes) {
      if (n.type in NAMES) add(n.value, NAMES[n.type]);
      if (n.type === TYPE.select || n.type === TYPE.plural) for (const opt of Object.values(n.options)) walk(opt.value);
      if (n.type === TYPE.tag) walk(n.children);
    }
  };
  try {
    walk(parse(message, { requiresOtherClause: true }));
  } catch {
    // reported as invalid ICU by argNames
  }
  return kinds;
}
const kindText = (kinds) => [...kinds].sort().map(([name, set]) => `${name}:${[...set].sort().join("+")}`).join(",");
const COUNTED = new Set(["plural", "number", "argument"]);
/**
 * Whether a translation writes a placeholder as English does, where it matters: a number English formats is formatted
 * (or counted) in every language, so it takes the language's digits and marks; a value English shows as it is, which
 * may be text, is never formatted as a number (that prints NaN); select, date and time stay. A count English chooses
 * its noun by (plural) may be written as it is in a language without plural forms, or in a sentence that needs none.
 */
function compatibleKinds(en, other) {
  for (const k of ["select", "date", "time"]) if (en.has(k) !== other.has(k)) return false;
  const a = [...en].filter((k) => COUNTED.has(k));
  const b = [...other].filter((k) => COUNTED.has(k));
  if (a.includes("plural")) return true;
  if (a.includes("number")) return b.length > 0 && !b.includes("argument");
  return b.every((k) => k === "argument");
}

// ---- 8: offered languages and catalogue folders ------------------------------------------
if (!offered.includes("en")) fail("src/lib/locales.ts: English is not among the LOCALES");
for (const lng of offered) if (!folders.includes(lng)) fail(`src/lib/locales.ts offers ${lng}, but src/locales/${lng} does not exist`);
for (const name of folders) if (!offered.includes(name)) fail(`src/locales/${name} is not offered in src/lib/locales.ts`);

// ---- 7: plural forms, as CLDR defines them for each language ----------------------------
function checkPlurals(message, lng, where) {
  let nodes;
  try {
    nodes = parse(message, { requiresOtherClause: true });
  } catch {
    return; // reported as invalid ICU elsewhere
  }
  const walk = (list) => {
    for (const n of list) {
      if (n.type === TYPE.plural) {
        const type = n.pluralType === "ordinal" ? "ordinal" : "cardinal";
        const needed = new Intl.PluralRules(lng, { type: type === "ordinal" ? "ordinal" : "cardinal" }).resolvedOptions().pluralCategories;
        const forms = Object.keys(n.options).filter((k) => !k.startsWith("="));
        const missing = needed.filter((c) => !forms.includes(c));
        const unused = forms.filter((c) => !needed.includes(c));
        if (missing.length) fail(`${where}: {${n.value}} needs the ${type} form(s) ${missing.join(", ")} in ${lng}`);
        if (unused.length) fail(`${where}: {${n.value}} has form(s) ${unused.join(", ")}, which ${lng} never uses`);
      }
      if (n.type === TYPE.select || n.type === TYPE.plural) for (const opt of Object.values(n.options)) walk(opt.value);
      if (n.type === TYPE.tag) walk(n.children);
    }
  };
  walk(nodes);
}

/** The text a message writes, without its ICU syntax (placeholders, plural and number options). */
function literalText(message) {
  let nodes;
  try {
    nodes = parse(message, { requiresOtherClause: true });
  } catch {
    return ""; // reported as invalid ICU elsewhere
  }
  const parts = [];
  const walk = (list) => {
    for (const n of list) {
      if (n.type === TYPE.literal) parts.push(n.value);
      else if (n.type === TYPE.select || n.type === TYPE.plural) for (const opt of Object.values(n.options)) walk(opt.value);
      else if (n.type === TYPE.tag) walk(n.children);
      else parts.push("\u2060"); // a value: not a space
    }
  };
  walk(nodes);
  return parts.join("");
}

// ---- 9: French typography: a no-break space (U+00A0) before ":" and inside « », a narrow one (U+202F) before ; ! ?
function checkFrenchSpacing(message, where) {
  const text = literalText(message);
  const bad = /[ \t](?=[:;!?»])|«[ \t]/.exec(text);
  if (bad) fail(`${where}: an ordinary space where French needs a no-break one: "${text.slice(Math.max(0, bad.index - 12), bad.index + 3)}"`);
}

// ---- 10: one way of speaking to the reader in each language, and its own letters for units --------
const word = (list) => new RegExp(`(?<!\\p{L})(${list})(?!\\p{L})`, "iu");
const SLIPS = {
  es: [word("elija|seleccione|pulse|haga|compruebe|reinicie|cierre|abra|vuelva|intente|inténtelo|utilice|añada|guarde|escriba|desactive|espere|reduzca|usted"), "speaks to the reader as usted, the others as tú"],
  fr: [word("tu|ton|toi|clique"), "speaks to the reader as tu, the others as vous"],
  de: [word("du|dein|deine|deinen|deinem|deiner|wähle|klicke"), "speaks to the reader as du, the others as Sie"],
  "zh-Hans": [/您/, "speaks to the reader as 您, the others as 你"],
  id: [word("kamu|kau"), "speaks to the reader as kamu, the others as Anda"],
  ru: [/[\d}] (K|kPa|MPa|fs|ps|ns|nm|eV|MB|GB)(?![A-Za-z])/, "has a unit in Latin letters, the others in Cyrillic ones"],
};
function checkOneVoice(message, lng, where) {
  const [pattern, what] = SLIPS[lng] ?? [];
  const found = pattern?.exec(message);
  if (found) fail(`${where} ${what}: "${found[0].trim()}"`);
}

// ---- 1 + 2: locale parity and ICU validity ---------------------------------------------
const catalog = {};
for (const lng of LOCALES) {
  catalog[lng] = {};
  for (const ns of NAMESPACES) catalog[lng][ns] = flatten(readJson(join(ui, "src/locales", lng, `${ns}.json`)));
}
let total = 0;
for (const lng of LOCALES) for (const ns of NAMESPACES) for (const [key, message] of Object.entries(catalog[lng][ns])) checkPlurals(message, lng, `${lng}/${ns}:${key}`);
for (const ns of NAMESPACES) for (const [key, message] of Object.entries(catalog.fr?.[ns] ?? {})) checkFrenchSpacing(message, `fr/${ns}:${key}`);
for (const lng of LOCALES) for (const ns of NAMESPACES) for (const [key, message] of Object.entries(catalog[lng][ns])) checkOneVoice(message, lng, `${lng}/${ns}:${key}`);
for (const ns of NAMESPACES) {
  const en = catalog.en[ns];
  total += Object.keys(en).length;
  for (const lng of LOCALES.filter((l) => l !== "en")) {
    const other = catalog[lng][ns];
    for (const key of Object.keys(en)) {
      if (!(key in other)) {
        fail(`${lng}/${ns}: missing key ${key}`);
        continue;
      }
      if (!other[key].trim()) fail(`${lng}/${ns}: empty translation for ${key}`);
      const a = [...argNames(en[key], `en/${ns}:${key}`)].sort().join(",");
      const b = [...argNames(other[key], `${lng}/${ns}:${key}`)].sort().join(",");
      if (a !== b) fail(`${lng}/${ns}:${key}: placeholders {${b}} differ from English {${a}}`);
      else {
        const ka = argKinds(en[key]);
        const kb = argKinds(other[key]);
        if ([...ka].some(([name, kinds]) => !compatibleKinds(kinds, kb.get(name) ?? new Set()))) {
          fail(`${lng}/${ns}:${key}: placeholders ${kindText(kb)} are not written as English writes them (${kindText(ka)})`);
        }
      }
    }
    for (const key of Object.keys(other)) if (!(key in en)) fail(`${lng}/${ns}: extra key ${key} (not in English)`);
  }
}
const has = (ns, key) => key in catalog.en[ns];
const requireKey = (ns, key, why) => {
  if (!has(ns, key)) fail(`missing ${ns}:${key} (${why})`);
};

// ---- 3: keys used in the source ----------------------------------------------------------
function walkFiles(dir, exts, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkFiles(p, exts, out);
    else if (exts.some((e) => name.endsWith(e)) && !name.endsWith(".test.ts") && !name.endsWith(".test.tsx")) out.push(p);
  }
  return out;
}
const sources = walkFiles(join(ui, "src"), [".ts", ".tsx"]).filter((p) => !p.includes(`${join("src", "locales")}`));
const splitKey = (raw) => {
  const m = raw.match(/^(\w+):(.*)$/);
  return m && NAMESPACES.includes(m[1]) ? [m[1], m[2]] : ["common", raw];
};
const topLevel = new Set(Object.keys(catalog.en.common).map((k) => k.split(".")[0]));
let used = 0;
for (const file of sources) {
  const text = readFileSync(file, "utf8");
  const rel = relative(ui, file);
  // t("key"), i18next.t("key") and keys chosen by a ternary inside t( … )
  for (const m of text.matchAll(/\bt\(\s*(["'])([^"'`$]+)\1/g)) {
    const [ns, key] = splitKey(m[2]);
    used++;
    if (!has(ns, key)) fail(`${rel}: unknown i18n key ${ns}:${key}`);
  }
  // Keys stored in constants (e.g. suggestion lists), skipping RPC method names in src/ipc and in
  // MoleculeForge Lite's in-browser engine (src/lite), which answers the same methods.
  if (!rel.includes(join("src", "ipc")) && !rel.includes(join("src", "lite"))) {
    for (const m of text.matchAll(/["']((?:elements:|issues:)?[a-z]+(?:\.[A-Za-z0-9-]+)+)["']/g)) {
      const [ns, key] = splitKey(m[1]);
      const head = key.split(".")[0];
      if (ns === "common" && !topLevel.has(head)) continue;
      if (/\.(json|tsx?|css|svg|png|woff2?|sdf|mol|pdb|xyz)$/.test(key)) continue;
      if (!has(ns, key)) fail(`${rel}: string "${m[1]}" looks like an i18n key but does not exist`);
    }
  }
}

// ---- 4 + 5: value families produced by data and by the sidecar --------------------------
const elements = readJson(join(repo, "data/elements.json")).elements;
for (const el of elements) {
  requireKey("elements", `element.${el.symbol}`, "element name");
  requireKey("elements", `category.${el.category}`, `category of ${el.symbol}`);
  if (el.crystalStructure?.value) requireKey("elements", `crystal.${el.crystalStructure.value}`, `crystal of ${el.symbol}`);
  if (el.electricalType?.value) requireKey("elements", `electrical.${el.electricalType.value}`, `electrical type of ${el.symbol}`);
  for (const use of el.commonUses ?? []) requireKey("elements", `use.${use}`, `use of ${el.symbol}`);
  for (const key of Object.keys(el.notes ?? {})) {
    // One text for every element where they share the note ("The atom does not bind an extra electron").
    if (!has("elements", `note.any.${key}`)) requireKey("elements", `note.${el.symbol}.${key}`, `note on ${el.symbol}`);
    requireKey("common", `element.noteFor.${key}`, `note label for ${key}`);
  }
}

const py = (p) => readFileSync(join(repo, "compute/mfcompute", p), "utf8");
const issuesPy = py("chem/issues.py");
const block = (src, name) => src.slice(src.indexOf(`${name}:`), src.indexOf("\n}\n", src.indexOf(`${name}:`)));
const placeholders = (template) => new Set([...template.matchAll(/\{(\w+)(?::[^}]*)?\}/g)].map((m) => m[1]));
for (const m of block(issuesPy, "CODES").matchAll(/"([A-Z_]+)": \("(?:info|warning|error)", "((?:[^"\\]|\\.)*)"\)/g)) {
  const key = `code.${m[1]}`;
  requireKey("issues", key, "validation reason code");
  if (has("issues", key)) {
    const sent = placeholders(m[2]);
    for (const name of argNames(catalog.en.issues[key], key)) if (!sent.has(name)) fail(`issues:${key} uses {${name}} which the sidecar never sends`);
  }
}
const validatePy = py("chem/validate.py");
for (const m of block(issuesPy, "FIX_DESCRIPTIONS").matchAll(/"(\w+)": "((?:[^"\\]|\\.)*)"/g)) {
  const key = `fix.${m[1]}`;
  requireKey("issues", key, "repair operation");
  if (has("issues", key)) {
    const sent = placeholders(m[2]);
    for (const name of argNames(catalog.en.issues[key], key)) if (!sent.has(name)) fail(`issues:${key} uses {${name}} which the sidecar never sends`);
  }
}
if (!validatePy.includes('"params": display_params(describe)')) fail("chem/validate.py no longer sends display params with fixes");
// Decimals the engines send in issue and fix parameters are written by the catalogue with the language's decimal mark.
const decimalBlock = /^DECIMAL_PARAMS = frozenset\(\{([^}]*)\}\)/m.exec(issuesPy);
if (!decimalBlock) fail("chem/issues.py no longer declares DECIMAL_PARAMS");
const DECIMAL_PARAMS = new Set([...(decimalBlock?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]));
for (const lng of LOCALES) {
  for (const [key, message] of Object.entries(catalog[lng].issues)) {
    for (const [name, kinds] of argKinds(message)) {
      if (DECIMAL_PARAMS.has(name) && (kinds.size !== 1 || !kinds.has("number"))) {
        fail(`${lng}/issues:${key}: {${name}} is a decimal; write {${name}, number} so that it takes the language's decimal mark`);
      }
    }
  }
}

// Report labels are sent raw to the sidecar (chem/report.py substitutes {version}, {shown}, {total}).
const reportKeys = [...block(py("chem/report.py"), "DEFAULTS").matchAll(/^\s+"(\w+)": "/gm)].map((m) => m[1]);
for (const k of reportKeys) requireKey("common", `report.${k}`, "report label in chem/report.py");
for (const key of Object.keys(catalog.en.common).filter((k) => k.startsWith("report."))) {
  if (!reportKeys.includes(key.slice("report.".length))) fail(`common:${key} is not a label in chem/report.py DEFAULTS`);
  for (const lng of LOCALES) {
    const extra = [...argNames(catalog[lng].common[key], key)].filter((n) => !["version", "shown", "total"].includes(n));
    if (extra.length || /\{\s*\w+\s*,/.test(catalog[lng].common[key])) fail(`${lng}/common:${key}: report labels may only use {version}, {shown}, {total}`);
  }
}
for (const m of py("data/categorize.py").matchAll(/Category\("([a-z-]+)"/g)) requireKey("common", `library.category.${m[1]}`, "library category");
const pka = py("chem/pka.py");
for (const m of block(pka, "GROUP_IDS").matchAll(/: "(\w+)",/g)) requireKey("common", `pka.${m[1]}`, "pKa group");
for (const kind of ["acid", "base"]) requireKey("common", `pka.kind.${kind}`, "pKa kind");

const stagesIn = (files) => {
  const out = new Set();
  for (const f of files) {
    const src = py(f);
    for (const m of src.matchAll(/ctx\.progress\([^,]+,\s*"([a-z0-9-]+)"/g)) out.add(m[1]);
    for (const m of src.matchAll(/stage="([a-z0-9-]+)"/g)) out.add(m[1]);
    for (const m of src.matchAll(/"stage": "([a-z0-9-]+)"/g)) out.add(m[1]);
    for (const m of src.matchAll(/_method\("([a-z0-9-]+)"/g)) out.add(m[1]);
  }
  return out;
};
const simFiles = readdirSync(join(repo, "compute/mfcompute/sim")).filter((f) => f.endsWith(".py")).map((f) => `sim/${f}`);
for (const s of stagesIn([...simFiles, "chem/geometry.py", "handlers.py"])) requireKey("common", `simulate.stage.${s}`, "job progress stage");
for (const s of stagesIn(["chem/geometry.py"])) requireKey("common", `repair.stage.${s}`, "repair stage");
for (const s of stagesIn(["ai/assistant.py"])) requireKey("common", `assistant.stage.${s}`, "assistant stage");

// Repair reports: both engines name methods, details, energies and failure reasons by key, with
// English text as the fallback (chem/geometry.py METHOD_NAMES/DETAILS/REASONS, src/lite/engine/geometry.ts).
{
  const geometryPy = py("chem/geometry.py");
  const geometryTs = readFileSync(join(ui, "src/lite/engine/geometry.ts"), "utf8");
  // The keys of a table literal: from its header to the closing brace at the start of a line.
  const tableKeys = (src, header) => {
    const start = src.indexOf(header);
    if (start < 0) fail(`repair report table "${header}" was not found (check-i18n.mjs needs updating)`);
    return start < 0 ? [] : [...src.slice(start + header.length, src.indexOf("\n}", start)).matchAll(/^\s+"?(\w+)"?: /gm)].map((m) => m[1]);
  };
  const keys = (family) => Object.keys(catalog.en.common).filter((k) => k.startsWith(`repair.${family}.`)).map((k) => k.split(".")[2]);
  const methodKeys = new Set([...tableKeys(geometryPy, "METHOD_NAMES = {"), ...tableKeys(geometryTs, "METHOD_NAMES: Record<string, string> = {")]);
  const reasonKeys = new Set([...geometryPy.matchAll(/"reasonKey": "(\w+)"/g), ...geometryTs.matchAll(/reasonKey: "(\w+)"/g)].map((m) => m[1]));
  const energyKinds = new Set([...geometryPy.matchAll(/"kind": "(\w+)", "model":/g), ...geometryTs.matchAll(/kind: "(\w+)", model:/g)].map((m) => m[1]));
  // Details: every call site, with the parameters it passes; each translation may use only those.
  const detailCalls = [
    ...[...geometryPy.matchAll(/details=\(\s*"(\w+)",\s*\{([^}]*)\}\)/g)].map((m) => ["chem/geometry.py", m[1], m[2]]),
    ...[...geometryTs.matchAll(/\["(\w+)", \{([^}]*)\}\]\)/g)].map((m) => ["lite/engine/geometry.ts", m[1], m[2]]),
  ].map(([file, key, body]) => ({ file, key, sent: new Set([...body.matchAll(/"?(\w+)"?:/g)].map((m) => m[1])) }));
  const detailParams = new Map(detailCalls.map((c) => [c.key, c.sent]));
  for (const k of tableKeys(geometryPy, "DETAILS: dict[str, Callable[[dict[str, Any]], str]] = {")) if (!detailParams.has(k)) fail(`chem/geometry.py DETAILS["${k}"] is never sent`);
  for (const k of tableKeys(geometryTs, "DETAILS: Record<string, (p: DetailParams) => string> = {")) if (!detailParams.has(k)) fail(`lite/engine/geometry.ts DETAILS["${k}"] is never sent`);
  if (!methodKeys.size || !detailParams.size || !reasonKeys.size || !energyKinds.size) fail("repair report keys were not found in the engines (check-i18n.mjs needs updating)");
  for (const k of methodKeys) requireKey("common", `repair.methodName.${k}`, "repair method name");
  for (const k of reasonKeys) requireKey("common", `repair.reason.${k}`, "repair failure reason");
  for (const k of energyKinds) requireKey("common", `repair.energy.${k}`, "residual energy kind");
  for (const { file, key, sent } of detailCalls) {
    requireKey("common", `repair.details.${key}`, "repair method details");
    if (!has("common", `repair.details.${key}`)) continue;
    for (const name of argNames(catalog.en.common[`repair.details.${key}`], key)) if (!sent.has(name)) fail(`common:repair.details.${key} uses {${name}}, which ${file} does not send`);
  }
  for (const [family, sent] of [["methodName", methodKeys], ["details", new Set(detailParams.keys())], ["energy", energyKinds], ["reason", reasonKeys]]) {
    for (const k of keys(family)) if (!sent.has(k)) fail(`common:repair.${family}.${k} is never sent by the engines`);
  }
}

// Warnings: every warning an engine can raise has a translation, <family>.<code>, using only the
// parameters its English template is sent with, and every translation belongs to a warning an engine
// raises. simWarning: simulations (sim/notes.py TEXT, the Lite engine's TEXT in properties.ts);
// qcWarning: quantum chemistry (qc/notes.py TEXT). src/lib/warnings.ts shows them.
{
  const families = [
    ["simWarning", [
      ["sim/notes.py", py("sim/notes.py"), "TEXT: dict[str, str] = {"],
      ["lite/engine/properties.ts", readFileSync(join(ui, "src/lite/engine/properties.ts"), "utf8"), "const TEXT: Record<string, string> = {"],
    ]],
    ["qcWarning", [["qc/notes.py", py("qc/notes.py"), "TEXT: dict[QcWarning, str] = {"]]],
  ];
  for (const [family, tables] of families) {
    const raised = new Set();
    for (const [file, src, header] of tables) {
      const start = src.indexOf(header);
      const body = start < 0 ? "" : src.slice(start + header.length, src.indexOf("\n}", start));
      const entries = [...body.matchAll(/^\s+"?(\w+)"?: "((?:[^"\\]|\\.)*)",?$/gm)];
      if (!entries.length) fail(`${file}: warning table "${header}" not found (check-i18n.mjs needs updating)`);
      for (const [, code, template] of entries) {
        raised.add(code);
        const key = `${family}.${code}`;
        requireKey("common", key, `warning raised in ${file}`);
        if (!has("common", key)) continue;
        const sent = placeholders(template);
        for (const name of argNames(catalog.en.common[key], key)) if (!sent.has(name)) fail(`common:${key} uses {${name}}, which ${file} does not send`);
      }
    }
    for (const key of Object.keys(catalog.en.common).filter((k) => k.startsWith(`${family}.`))) {
      if (!raised.has(key.slice(family.length + 1))) fail(`common:${key} is a warning no engine raises`);
    }
  }
}

// Error codes: every coded error an engine, the desktop shell or the UI itself raises has a translation,
// error.code.<CODE>, using only the parameters sent with it, and every translation belongs to a code
// that is raised. Quantum errors are listed with their English templates in qc/errors.py
// (tests/unit/compute/test_qc_errors.py checks each is raised with exactly its template's parameters);
// any other coded error is a literal whose first key is its code ({"code": "X", ...} in compute/mfcompute
// and in the shell's json!({...}) in app-shell/src-tauri/src, { code: "X", ... } anywhere in ui/src: the
// Lite engine, the RPC client, file dialogs), and is sent with the keys of that literal. Each place a
// code is raised must send every parameter its English message uses. src/lib/errors.ts shows them.
{
  // DESKTOP_ONLY is shown with lite.error.<feature>; NO_MOLECULE answers the assistant's model, not a person.
  const UNTRANSLATED = new Set(["DESKTOP_ONLY", "NO_MOLECULE"]);
  // Every place a code is raised, with the parameters sent there (null: they could not be read).
  const sites = new Map();
  const send = (code, names, origin) => {
    if (!sites.has(code)) sites.set(code, []);
    sites.get(code).push({ names: names === null ? null : new Set(names), origin });
  };
  const qcErrors = py("qc/errors.py");
  const header = "TEXT: dict[QcErrorCode, str] = {";
  const start = qcErrors.indexOf(header);
  const body = start < 0 ? "" : qcErrors.slice(start + header.length, qcErrors.indexOf("\n}", start));
  const entries = [...body.matchAll(/^\s+"(QC_[A-Z0-9_]+)": "((?:[^"\\]|\\.)*)",?$/gm)];
  if (!entries.length) fail(`qc/errors.py: error table "${header}" not found (check-i18n.mjs needs updating)`);
  for (const [, code, template] of entries) send(code, placeholders(template), "qc/errors.py");

  // The literal from its opening brace: its top-level keys (a shorthand property counts as its key).
  const literalKeys = (src, open, file) => {
    const parts = [];
    let depth = 0;
    let quote = null;
    let part = "";
    for (let i = open + 1; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        part += c;
        if (c === "\\") part += src[++i];
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) {
        if (depth === 0) {
          parts.push(part);
          return parts.map((s) => s.trim()).filter(Boolean).map((s) => s.match(/^"?([A-Za-z_]\w*)"?\s*(?::|$)/)?.[1] ?? `?${s}`);
        }
        depth--;
      } else if (c === "," && depth === 0) {
        parts.push(part);
        part = "";
        continue;
      }
      part += c;
    }
    fail(`${file}: unterminated error data literal`);
    return [];
  };
  const files = (dir, ext) => {
    const out = [];
    const walk = (d) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) {
          if (name !== "__pycache__" && name !== "node_modules") walk(p);
        } else if (name.endsWith(ext)) out.push(p);
      }
    };
    walk(dir);
    return out;
  };
  const scans = [
    [files(join(repo, "compute/mfcompute"), ".py"), /"code": "([A-Z][A-Z0-9_]*)"/g],
    [files(join(repo, "app-shell/src-tauri/src"), ".rs"), /"code": "([A-Z][A-Z0-9_]*)"/g],
    [[...files(join(ui, "src"), ".ts"), ...files(join(ui, "src"), ".tsx")], /\bcode: "([A-Z][A-Z0-9_]*)"/g],
  ];
  for (const [paths, pattern] of scans) {
    for (const path of paths) {
      const src = readFileSync(path, "utf8");
      const file = relative(repo, path);
      for (const m of src.matchAll(pattern)) {
        const code = m[1];
        if (UNTRANSLATED.has(code)) continue;
        let open = m.index - 1;
        while (open >= 0 && /\s/.test(src[open])) open--;
        const line = src.slice(0, m.index).split("\n").length;
        if (src[open] !== "{") {
          fail(`${file}:${line}: put "code" first in the data of error ${code}`);
          send(code, null, `${file}:${line}`);
          continue;
        }
        const keys = literalKeys(src, open, `${file}:${line}`);
        const odd = keys.filter((k) => k.startsWith("?"));
        if (odd.length) fail(`${file}:${line}: cannot read the keys of error ${code}'s data: ${odd.join(" ")}`);
        send(code, keys.filter((k) => k !== "code" && !k.startsWith("?")), `${file}:${line}`);
      }
    }
  }
  // src/lib/errors.ts passes a message only parameters with names like PARAM that are not i18next options.
  const errorsTs = readFileSync(join(ui, "src/lib/errors.ts"), "utf8");
  const paramSource = errorsTs.match(/^const PARAM = \/(.+)\/;$/m)?.[1];
  const optionList = errorsTs.match(/^const I18NEXT_OPTIONS = new Set\(\[([^\]]*)\]\);$/m)?.[1];
  if (!paramSource || !optionList) fail("src/lib/errors.ts: PARAM or I18NEXT_OPTIONS not found (check-i18n.mjs needs updating)");
  const paramName = new RegExp(paramSource ?? "^$");
  const options = new Set([...(optionList ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const [code, raised] of sites) {
    const key = `error.code.${code}`;
    requireKey("common", key, `error raised at ${raised[0].origin}`);
    if (!has("common", key)) continue;
    for (const name of argNames(catalog.en.common[key], key)) {
      if (!paramName.test(name) || options.has(name)) fail(`common:${key} uses {${name}}, a name src/lib/errors.ts does not pass to messages; rename it`);
      for (const { names, origin } of raised) if (names !== null && !names.has(name)) fail(`common:${key} uses {${name}}, which ${origin} does not send`);
    }
  }
  for (const key of Object.keys(catalog.en.common).filter((k) => k.startsWith("error.code."))) {
    if (!sites.has(key.slice("error.code.".length))) fail(`common:${key} is an error no engine raises`);
  }
}

// Progress details: every code either engine sends (compute/mfcompute/progress.py, the Lite engine's
// src/lite/engine/progress.ts) has a translation using only the parameters its English template is
// sent with; a code both engines know has the same template in both; each code appears in its
// engine's sources (tests/unit/compute/test_progress.py checks the Python call sites exactly); and
// every translation belongs to a code.
{
  const sources = (dir, ext, skip) => {
    const out = [];
    const walk = (d) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) {
          if (name !== "__pycache__") walk(p);
        } else if (name.endsWith(ext) && name !== skip) out.push(readFileSync(p, "utf8"));
      }
    };
    walk(dir);
    return out.join("\n");
  };
  const tables = [
    ["compute/mfcompute/progress.py", py("progress.py"), "TEXT: dict[ProgressCode, str] = {", sources(join(repo, "compute/mfcompute"), ".py", "progress.py")],
    ["src/lite/engine/progress.ts", readFileSync(join(ui, "src/lite/engine/progress.ts"), "utf8"), "const TEXT = {", sources(join(ui, "src/lite/engine"), ".ts", "progress.ts")],
  ];
  const templates = new Map();
  for (const [file, src, header, users] of tables) {
    const start = src.indexOf(header);
    const body = start < 0 ? "" : src.slice(start + header.length, src.indexOf("\n}", start));
    const entries = [...body.matchAll(/^\s+"?(\w+)"?: "((?:[^"\\]|\\.)*)",?$/gm)];
    if (!entries.length) fail(`${file}: progress table "${header}" not found (check-i18n.mjs needs updating)`);
    for (const [, code, template] of entries) {
      if (templates.has(code) && templates.get(code) !== template) fail(`progress code "${code}" has different English templates in the two engines`);
      templates.set(code, template);
      if (!users.includes(`"${code}"`)) fail(`${file}: progress code "${code}" is never sent`);
      const key = `progress.${code}`;
      requireKey("common", key, `progress detail in ${file}`);
      if (!has("common", key)) continue;
      const sent = placeholders(template);
      for (const name of argNames(catalog.en.common[key], key)) if (!sent.has(name)) fail(`common:${key} uses {${name}}, which ${file} does not send`);
    }
  }
  for (const key of Object.keys(catalog.en.common).filter((k) => k.startsWith("progress."))) {
    if (!templates.has(key.slice("progress.".length))) fail(`common:${key} is a progress detail neither engine sends`);
  }
}

const simulateView = readFileSync(join(ui, "src/features/simulate/SimulateView.tsx"), "utf8");
const groups = simulateView.slice(simulateView.indexOf("const GROUPS"), simulateView.indexOf("];", simulateView.indexOf("const GROUPS")));
for (const m of groups.matchAll(/id: "(\w+)"/g)) requireKey("common", `results.group.${m[1]}`, "result group");
// Every value an engine returns is shown with its name, whichever job produced it: the Simulate view's groups
// hold the property battery's, and a minimisation's, a dynamics run's or a docking's own values are cards below
// them. Without a name a card showed the engine's internal key ("averageRadiusOfGyration") in every language.
const propertyKeys = new Map();
for (const [file, pattern] of [
  ["compute/mfcompute/sim/minimize.py", null], ["compute/mfcompute/sim/md.py", null], ["compute/mfcompute/sim/dock.py", null],
  ["compute/mfcompute/sim/properties.py", null], ["compute/mfcompute/sim/xtb.py", null], ["compute/mfcompute/sim/mopac.py", null],
  ["compute/mfcompute/chem/descriptors.py", null],
  ["ui/src/lite/engine/properties.ts", /props\["(\w+)"\] = pv\(|(?:^|[{,]\s*)(\w+): pv\(/gm],
  ["ui/src/lite/engine/descriptors.ts", /props\["(\w+)"\] = pv\(|(?:^|[{,]\s*)(\w+): pv\(/gm],
]) {
  const src = readFileSync(join(repo, file), "utf8");
  const re = pattern ?? /(?:props|properties|result)\["(\w+)"\] = |"(\w+)":\s*(?:_pv\(|\{\s*"value")/g;
  for (const m of src.matchAll(re)) propertyKeys.set(m[1] ?? m[2], file);
}
if (propertyKeys.size < 60) fail(`check-i18n.mjs found only ${propertyKeys.size} engine properties: its patterns need updating`);
for (const [key, file] of propertyKeys) requireKey("common", `prop.${key}`, `property returned by ${file}`);
for (const key of Object.keys(catalog.en.common).filter((k) => k.startsWith("prop."))) {
  if (!propertyKeys.has(key.slice("prop.".length))) fail(`common:${key} names a property no engine returns`);
}
const layout = readFileSync(join(ui, "src/features/periodic/layout.ts"), "utf8");
const heat = layout.slice(layout.indexOf("HEAT_PROPERTIES"), layout.indexOf("];", layout.indexOf("HEAT_PROPERTIES")));
for (const m of heat.matchAll(/"(\w+)"/g)) requireKey("common", `periodic.prop.${m[1]}`, "heat-map property");

// The 3D builder: fragment names and categories, and a hint for every editor tool.
const fragments3d = readJson(join(ui, "src/features/canvas/fragments3d.json")).fragments;
for (const f of fragments3d) {
  requireKey("common", `build.fragment.${f.key}`, "build palette fragment");
  requireKey("common", `build.category.${f.category}`, `category of fragment ${f.key}`);
}
for (const key of Object.keys(catalog.en.common).filter((k) => k.startsWith("build.fragment."))) {
  if (!fragments3d.some((f) => `build.fragment.${f.key}` === key)) fail(`common:${key} names no fragment in fragments3d.json`);
}
const editorStore = readFileSync(join(ui, "src/state/editor.ts"), "utf8");
const toolUnion = editorStore.match(/export type Tool = ([^;]+);/);
if (!toolUnion) fail("state/editor.ts: the Tool union was not found");
for (const m of (toolUnion?.[1] ?? "").matchAll(/"(\w+)"/g)) requireKey("common", `build.hint.${m[1]}`, "build hint for an editor tool");

// ---- 6: hard-coded JSX text ----------------------------------------------------------------
const ALLOWED_TEXT = new Set(["K", "°C", "°F", "Å", "kJ/mol", "eV", "kcal/mol", "MoleculeForge", "SMILES", "pKa", "logP"]);
for (const file of sources.filter((p) => p.endsWith(".tsx"))) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(/>\s*([A-Za-z][A-Za-z ,.'!?:-]{2,})\s*</g)) {
    const s = m[1].trim();
    if (ALLOWED_TEXT.has(s) || !/[a-z]{2}/.test(s) || /^(Ctrl|Shift|Alt)( [A-Z0-9]+)+$/.test(s)) continue;
    fail(`${relative(ui, file)}: hard-coded text "${s}" (move it to the locale files)`);
  }
}

if (errors.length) {
  console.error(`i18n check failed with ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`i18n OK: ${total} keys × ${LOCALES.length} locales, ${used} static usages, all value families covered.`);
