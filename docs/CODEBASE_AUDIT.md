# Codebase audit: how the game attaches to the simulator

Written before the game was built (task T01) and kept current. It maps the four introspection layers
of `GAME_UPGRADE_SPEC_LOCKED.md` onto this repository.

## Topology

| Part | What it is | Role for the game |
|---|---|---|
| `ui/` | React 18, TypeScript, Vite, zustand, Three.js, i18next (ICU, 12 languages) | Host. The game is a new top-level view, `ui/src/game/`, written in English and Thai |
| `ui/src/lite/` | The chemistry engine compiled to WebAssembly, in a Web Worker | Not used: the game's checks, shapes and drawings need no engine |
| `compute/` | Python sidecar (RDKit, OpenMM, xtb, PySCF) | RDKit is the reference the game's chemistry is verified against |
| `app-shell/`, `android/` | Tauri shell and Android WebView | Unchanged. No network access, so the game runs in its offline form |
| `shared/` (new) | Chemistry core, catalogue, scoring, calculations, seasons, certificates | Imported by both the browser and the server |
| `server/` (new) | Node.js companion: accounts, seasons, leaderboards, certificates | Opt-in; serves the Lite build and `/api` from one origin |

The detected topology is *client SPA*, so the specification's *Client SPA + Companion `server/` API*
adaptation applies.

### Paths in the specification and here

| Specification | Repository |
|---|---|
| `src/shared/*`, `src/game/chem-core/*`, `src/game/catalog/*`, `src/game/scoring/*`, `src/game/calculations/*` | `shared/src/*` (the server needs them too) |
| `src/game/{bridge,audio,vfx,mascot,themes,ui,modes,medals}/*` | `ui/src/game/{…}/*` |
| `src/server/*`, `db/*` | `server/src/*`, `server/db/*` |
| `tests/*`, `scripts/*` | unchanged |

### The offline promise

The README promises that the desktop app, the web trial and the Android app have no accounts and make
no network requests. The game keeps that promise: without a server it runs completely on the device
as a guest, with personal records only. Accounts and global rankings exist when the page is served by
`server/`, which adds `<meta name="mf-game-api" content="/api">` to the page it serves. The game reads
that tag and never probes for a server, so the static editions produce no failing requests.

## Layer 1: renderer and loop

| Renderer | File | Loop | Resizing |
|---|---|---|---|
| Three.js, `WebGLRenderer`, two instanced meshes plus halo and selection meshes, `OrbitControls` | `ui/src/features/canvas/Viewer3D.tsx` | own `requestAnimationFrame`, renders on demand | `ResizeObserver` on the container; picking reads `getBoundingClientRect()` per event |
| SVG sketcher | `ui/src/features/canvas/Sketch2D.tsx` | none (React) | `ResizeObserver` on the SVG; pointer mapping reads the rectangle per event |

Found while auditing the viewer (all in the ledger): picking used the first instanced mesh even after
it had been replaced by a larger one (over 64 atoms); the bounding sphere used for picking was cached
from the first click; replaced meshes were not disposed.

## Layer 2: chemical state

`useEditor` (`ui/src/state/editor.ts`) holds an immutable `Doc`: `molecule.atoms[] {i, el, x, y, z,
charge, isotope, hCount}`, `molecule.bonds[] {a, b, order, stereo}` and the 2D `layout[]`, with
unlimited undo. `mapNativeStateToCanonicalSnapshot()` (`ui/src/game/bridge/snapshot.ts`) reads it into
the shared `Snapshot`; no native field is renamed.

`useValidation` (`ui/src/state/validation.ts`) holds issues, implicit hydrogens and wedges; both
canvases draw their halos and labels from it.

## Layer 3: interception

* `useEditor.subscribe()` feeds `GameSimulationBridge`.
* Edits go through `commit()` in `ui/src/features/canvas/actions.ts`, which then calls `validate()`
  (engine check, automatic fixes, live physics). One additive hook, `setEditReviewer()`, lets the
  studio review edits itself: in the game an impossible bond is coached, not silently repaired.
* On entry the bridge keeps the open workbench document, history, selection, tool with its settings
  and validation results, and puts them back on exit. `keepInstead()` in
  `ui/src/state/lastDocument.ts` makes the workbench's document the one that is saved meanwhile.

## Layer 4: appearance

`Viewer3D` gained two additive props. `onReady(handle)` hands out the scene, a projection from ångström
to pixels, the direction to the player's eye and `setMaterials()`, with which `applyVisualSkin()` puts on
*Liquid Glass*, *Aurora Gem* and *Cozy Wooden Toy*. `fingerReach` lets a fingertip that lands beside an
atom or a bond mean it; without it, touch works as before. The simulator's colours are CSS variables, so a
game theme restyles the wrapped canvases by redefining the same variables while the game is open.

## Event and hook map

| Event or hook | Where | Used by the game |
|---|---|---|
| `keydown` (global) | `App.tsx`, `CanvasView.tsx` | Ctrl+1 to Ctrl+7 change the view as before; everything else is the game's own while it is open |
| `useEditor.execute`, `amend`, `setSelection`, undo and redo | `state/editor.ts`, `features/canvas/actions.ts` | every edit in the studio, on the stage and in the flat drawing |
| `growAtom`, `trimHydrogens`, `deleteAtoms`, `deleteBonds` | `lib/build3d.ts` | one tap builds, and hydrogens make room |
| `setEditReviewer` | `features/canvas/actions.ts` | the shared rules answer instead of the engine |
| `fitKey` | `Viewer3D` | the view fits a new drawing, and steps back when a molecule outgrows the stage |
| `pushToast` | `state/app.ts` | short notices, such as a server that cannot be reached; Orbit does the coaching |

## What the game changed in the workbench

Everything outside `ui/src/game/` that the workbench shares: the *Play* view and its shortcut (`App.tsx`,
`CommandPalette.tsx`, `state/app.ts`, `help.ts`), the reviewer hook (`actions.ts`), the kept document
(`lastDocument.ts`), the two props of `Viewer3D`, the place of a new atom in the flat drawing when
hydrogens are not automatic (`build3d.ts`), dialogs that take no clicks while they fade out
(`overlays.tsx`), a flat drawing that rests until something in it changes (`Sketch2D.tsx`), an *About*
that names the game as the exception on a game server's page (`LiteNotice.tsx`), a language loader that
leaves the server's texts out of the app (`lib/i18n.ts`) and the theme's `gold`, `scrim`, `short` and
`low` (`tailwind.config.ts`). In the build (`vite.config.ts`), a service worker that leaves `/api/` and
`/verify/` to the game server, and a development server that knows the Lite worker's dependencies from
the start. The compute engine is unchanged.

## Baseline (before any change)

UI unit tests 746 of 746, TypeScript, ESLint and the i18n gate all green. The suites run without
standard input or watch mode.

## What the specification asked for, and where it now lives

| Specification | Built |
|---|---|
| T01–T03 audit, invariants, chemistry verifier, baseline | this document, `CLAUDE.md`, `scripts/chem_accuracy_verifier.py`, `.claude/` |
| T04 `GameSimulationBridge` | `ui/src/game/bridge/adapter.ts`, `snapshot.ts` |
| T05 SSSR, aromaticity, ionic units, Weisfeiler–Leman identity | `shared/src/graph.ts`, `rings.ts`, `aromatic.ts`, `canonical.ts` |
| T06 CIP R/S, E/Z, the 15 precision rules | `shared/src/stereo.ts`, `precision.ts`, `tests/chem-precision/` |
| T07 `<SimulatorHostViewport>` | `ui/src/game/bridge/viewportHost.tsx` |
| T08–T09 constants and catalogue | `shared/src/chemistryConstants.ts`, `shared/data/catalog.json`, `scripts/build_game_catalog.py` |
| T10 16 functional groups and the scorer | `shared/src/functionalGroups.ts`, `scoring.ts` |
| T11 the five calculation topics, in two modes | `shared/src/calculations.ts`, `ui/src/game/studio/puzzles.tsx` |
| T12–T13 pentatonic engine, limiter, three soundscapes | `ui/src/game/audio/synth.ts`, `ambient.ts`, `noise.ts` |
| T14 eight living effects with Auto-LOD | `ui/src/game/vfx/effects.ts`, `governor.ts`, `LivingVfxOverlayCanvas.tsx` |
| T15 Orbit | `ui/src/game/mascot/`, `ui/src/game/studio/Coach.tsx`, `ui/src/game/studio/flow.ts` |
| T16 three themes, eight screens, shortcuts, touch | `ui/src/game/themes/`, `ui/src/game/screens/`, `ui/src/game/studio/keys.ts`, `ui/src/game/bridge/viewportHost.tsx` |
| T16 labels that need no colours | `ui/src/game/vfx/letters.ts`, `ElementLetters.tsx`, `ui/src/game/lib/colors.ts` |
| T17 the 30-second tour | `ui/src/game/studio/guide.ts` |
| T18 five modes | `shared/src/submission.ts`, `ui/src/game/screens/HubScreen.tsx`, `StudioScreen.tsx` |
| T19 Codex and eight albums | `shared/src/albums.ts`, `ui/src/game/screens/CodexScreen.tsx` |
| T20 the 3D lab and visits | `ui/src/game/lab/`, `ui/src/game/screens/DecorateScreen.tsx` |
| T21 schema and dual adapters | `server/src/adapters/`, `server/db/schema.sql` |
| T22 accounts, sessions and OAuth | `server/src/auth/` |
| T23 guest merge and the ID card | `server/src/game/play.ts` (`mergeGuest`), `ui/src/game/cards/idCard.ts` |
| T24 18 REST endpoints, nonce timing, UTC+7 rollover | `server/src/app.ts`, `server/src/game/play.ts`, `server/src/leaderboard/seasons.ts`, `shared/src/seasons.ts` |
| T25 medals, ceremony, 15 rewards, certificates | `shared/src/rewards.ts`, `ui/src/game/medals/`, `server/src/rewards/` |
| T26–T28 integration, the 15 rules, the 35 vectors, convergence | `tests/`, `scripts/redteam.mjs`, `docs/DEFECT_LEDGER.md` |

## How to run it

```
pnpm install
pnpm --dir ui dev              # the workbench with the game inside it, offline (Ctrl+7)
pnpm --dir server start        # the game server: SQLite, in-process ranking, outbox mail
pnpm --dir ui dev:game         # the UI against that server (announces the API in the page)
node scripts/redteam.mjs       # the 35 vectors and the 15 rules, server, client and browser
```
