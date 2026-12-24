# Codebase audit: how the game attaches to the simulator

Written before the game was built (task T01) and kept current. It maps the four introspection layers
of `GAME_UPGRADE_SPEC_LOCKED.md` onto this repository.

## Topology

| Part | What it is | Role for the game |
|---|---|---|
| `ui/` | React 18, TypeScript, Vite, zustand, Three.js, i18next (ICU, English and Thai) | Host. The game is a new top-level view, `ui/src/game/` |
| `ui/src/lite/` | The chemistry engine compiled to WebAssembly, in a Web Worker | Used for layouts only; the game's own checks need no engine |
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
unlimited undo. `mapNativeStateToCanonicalSnapshot()` (`ui/src/game/bridge/adapter.ts`) reads it into
the shared `Snapshot`; no native field is renamed.

`useValidation` (`ui/src/state/validation.ts`) holds issues, implicit hydrogens and wedges; both
canvases draw their halos and labels from it.

## Layer 3: interception

* `useEditor.subscribe()` feeds `GameSimulationBridge`.
* Edits go through `commit()` in `ui/src/features/canvas/actions.ts`, which then calls `validate()`
  (engine check, automatic fixes, live physics). One additive hook, `setEditReviewer()`, lets the
  studio review edits itself: in the game an impossible bond is coached, not silently repaired.
* On entry the bridge keeps the open workbench document, history, selection and tool, and puts them
  back on exit.

## Layer 4: appearance

`Viewer3D` gained one additive prop, `onReady(handle)`, which exposes the atom and bond materials and
the renderer's memory counters. `applyVisualSkin()` changes the material uniforms for *Liquid Glass*,
*Aurora Gem* and *Cozy Wooden Toy*. The simulator's colours are CSS variables, so a game theme restyles
the wrapped canvases by redefining the same variables while the game is open.

## Event and hook map

| Event or hook | Where | Used by the game |
|---|---|---|
| `keydown` (global) | `App.tsx`, `CanvasView.tsx` | the game view replaces them with its own while it is open |
| `mf:fit2d`, `mf:fit3d` | `Sketch2D`, `Viewer3D` | fit after templates, layout changes and drawer toggles |
| `commit`, `validate`, `relaxNow` | `features/canvas/actions.ts` | `commit`; validation through the reviewer |
| `insertFragment`, `applyCorrected`, `withCoordinates` | `lib/molecule.ts` | building blocks, added hydrogens, relaxed geometry |
| `api.layout2d` | `ipc/api.ts` | tidy the drawing |
| `pushToast` | `state/app.ts` | not used; Orbit speaks instead |

## Baseline (before any change)

UI unit tests 746 of 746, TypeScript, ESLint and the i18n gate all green. The suites run without
standard input or watch mode.
