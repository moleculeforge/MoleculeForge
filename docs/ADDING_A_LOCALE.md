# Adding a language

All user-facing text lives in ICU MessageFormat JSON files under `ui/src/locales/<code>/`:

| File | Contents |
|---|---|
| `common.json` | interface text, property names, stage names, report labels, repair methods (`repair.methodName.*`, `repair.details.*`) |
| `elements.json` | element names, families, crystal structures, uses, data notes |
| `issues.json` | validation reason codes (`code.*`) and repair operations (`fix.*`) |

English (`en`) is the reference. A language is shipped only when it is complete.

## Steps

1. Copy `ui/src/locales/en/` to `ui/src/locales/<code>/` (for example `ar`, `ja`, `pt-BR`) and
   translate every value. Keep keys and `{placeholders}` exactly as they are; reorder them freely
   if the language's word order needs it.
2. Use ICU syntax for anything that varies. Plurals use exactly your language's CLDR categories
   (the check compares them with `Intl.PluralRules`), for example Arabic
   `zero/one/two/few/many/other`, Russian `one/few/many/other`, French, Spanish and Portuguese
   `one/many/other` (`many` is the "1 000 000 de …" form) and Thai, Chinese, Japanese and Korean
   `other` only: `"{count, plural, one {# molecule} other {# molecules}}"`. Use `select` for
   grammatical gender. Never build a sentence by concatenating fragments in code; where a value
   would need a case ending or an article, rephrase ("Element selected: {element}"). Numbers that
   the interface passes in are already formatted for the language. The engines' numbers arrive as
   numbers: where English writes `{length, number}`, write it so too, so that the number takes your
   language's decimal mark ("2,5 Å" in German); a plural may stand where English has a number or a
   plural, since languages count differently. Element names inside sentences arrive in lower case,
   except in German.
3. Register the language in `ui/src/lib/locales.ts` by adding `{ code, label, dir }` to `LOCALES`; the
   label is the language's own name. Then add its entry to `EARLY_TEXT` in
   `ui/src/lib/early-text.ts`: the three sentences shown before any catalogue can load (the screen
   shown when MoleculeForge cannot start, and the notice and link shown when the web edition is
   opened inside another site's page). They are bundled with the first script, and the type check
   (`tsc`) fails until the new language has them. Only English's catalogues are bundled: the other
   catalogues are found by their folder name and downloaded the first time the language is used,
   so nothing needs importing. If browsers announce the language under other tags (`in` for Indonesian, `zh-CN`
   for Simplified Chinese), extend `matchLocale` and its test. Right-to-left languages (ar, he,
   fa, ur) are detected automatically: `applyDirection` sets `<html dir="rtl">`, and every layout
   uses logical CSS properties (`ms-*`, `ps-*`, `start-*`, `text-start`), so the interface mirrors
   without further changes. A script with its own fonts or line-breaking rules gets a
   `:root:lang(…)` block in `ui/src/design-system/tokens.css` (as Chinese, Japanese and Korean have:
   font stack, `line-break: strict` for Japanese, `word-break: keep-all` for Korean).
4. Run the coverage gate:

   ```bash
   pnpm --dir ui i18n:check
   ```

   It fails if any key is missing or extra, if a message is not valid ICU, if French text has an
   ordinary space where its typography needs a no-break one (U+00A0 before ":" and inside « », U+202F
   before ";", "!" and "?"), if a text speaks to the reader in another way than the rest of its
   language does (*usted* among *tú*; add your language's words to `SLIPS` in
   `ui/scripts/check-i18n.mjs`), if placeholders differ
   from English in name or in kind (plain, number, plural, select, date, time; a plural may stand
   for a number), if an engine's decimal (a name in `DECIMAL_PARAMS`, `compute/mfcompute/chem/issues.py`)
   is written without `, number`, or if any value produced by the data or the compute engine (element symbols,
   categories, crystal structures, uses, notes, reason codes, fixes, library families, pKa
   groups, property names, job stages, live progress details, simulation and quantum-chemistry
   warnings, report labels, the repair report's method names, details, energy notes and failure
   reasons, and the engines' error messages) has no translation. The compute tests
   (`tests/unit/compute/test_issue_codes.py`, `test_qc_notes.py` and `test_qc_errors.py`) check
   every locale folder for the engine's reason codes, warning codes and quantum error codes.

   Error messages are `error.code.<CODE>` in `common.json`. The engines send each error's code and
   parameters beside an English sentence (quantum errors are listed with that sentence in
   `compute/mfcompute/qc/errors.py`); translate the message, not the sentence, and keep its
   placeholders. The gate collects the codes from the compute engine (`"code": "…"` in Python),
   the desktop shell (`"code": "…"` in Rust: files too large, unreadable or not text, model files,
   an engine that is not running) and the interface itself (`code: "…"` in TypeScript: time limits,
   an engine that stopped). An error with no code, or with a code that has no message, is shown as
   `error.detail`: a lead in the language (`error.engine` for the engine, `error.unexpected` for
   anything else) followed by the English text in brackets; write the brackets your language uses
   (full-width in Chinese and Japanese). Two codes have no message: `DESKTOP_ONLY`, which the web
   edition shows with `lite.error.*`, and `NO_MOLECULE`, which only the assistant's model reads.
5. Run the unit tests (`pnpm --dir ui test`), then switch to the new language in the app and walk
   through every view. Long words can wrap differently; check the toolbar and the inspector. Names of
   fragments and elements that do not fit break between their parts (cyclo|propane): add your
   language's to `ui/src/lib/breaks.ts`.

The PDF repair report embeds IBM Plex Sans (Latin with Vietnamese, Greek, Cyrillic), IBM Plex Sans
Thai, and IBM Plex Sans JP, KR and SC for Japanese, Korean and Chinese, each read only when a report
needs it; Chinese characters take the forms of the report's language (`_HAN_ORDER` in
`compute/mfcompute/chem/report.py`; IBM Plex Sans KR has no Chinese characters, so Korean reports
take the Japanese forms). A script outside those (Arabic, Hebrew, Devanagari, …) needs an OFL font with TrueType
outlines added to `scripts/engines.lock.json` (`fonts`) and to `_EMBEDDED` in
`compute/mfcompute/chem/report.py`; `tests/unit/compute/test_descriptors_and_depiction.py` fails
while any character of a locale's report text has no face.

The manual (Manual view, F1) shows the documents in `docs/`. To translate one, add
`docs/i18n/<language>/<FILE>.md` (for example `docs/i18n/th/USER_GUIDE.md`) with the same headings in
the same order, so that links between chapters still find their place (`tests/unit/ui/manual.test.ts`
checks this). A document without a translation is shown in English with a note in the reader's
language.
