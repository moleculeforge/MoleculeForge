# MoleculeForge architecture

MoleculeForge is an offline desktop application built from three processes that never talk to the
network. The user interface is a React app inside a Tauri web view. A small Rust shell owns the
window, the file dialogs and the compute engine. The compute engine is a Python sidecar that
runs the chemistry and simulation work.

```
┌────────────────────────── MoleculeForge (Tauri 2, Rust) ─────────────────────────────┐
│  Web view: React 18 + TypeScript UI                                                  │
│    design system · 3D builder · 2D sketcher · Three.js viewer · periodic table ·     │
│    library · simulation dashboard · Quantum workspace · manual · assistant ·         │
│    i18n (ICU, 12 languages)                                                          │
│        │ invoke("rpc_send")  ▲ event "sidecar://message"     (Tauri IPC, no sockets) │
│  Rust shell: method allowlist + shape/size checks · native open/save dialogs ·       │
│        │ stdin  ▲ stdout     (newline-delimited JSON-RPC 2.0)                         │
└────────┼────────┼────────────────────────────────────────────────────────────────────┘
         ▼        │
   Compute sidecar (Python 3.12, frozen with PyInstaller)
     pydantic-validated methods · job pool with progress + cancellation
     ├─ RDKit (in process): parsing, sanitisation, validation, descriptors, MMFF94/UFF, ETKDG
     ├─ OpenMM (in process): MMFF94 as custom forces, Langevin dynamics, CPU/OpenCL/CUDA
     ├─ PySCF 2.15 (spawned worker processes): the quantum-chemistry engine (mfcompute.qc:
     │     HF, DFT, MP2, CC; Opt/TS/IRC/scan with geomeTRIC; frequencies, NMR, TD-DFT, CPHF,
     │     PCM; Gaussian 16's defaults; docs/QUANTUM.md), and the repair and property steps'
     │     B3LYP single points, finite-field polarisability and hydride optimisation (PyBerny)
     ├─ xtb 6.8 (subprocess): GFN2-xTB / GFN-FF optimisation, Hessians, charges
     ├─ MOPAC 23 (subprocess): PM7 heats of formation
     ├─ AutoDock Vina 1.2.7 (subprocess) + Meeko: docking
     └─ llama-server (subprocess, 127.0.0.1, random port + per-session API key): local LLM
```

## Process model and protocol

* **UI ↔ shell.** The web view can call exactly four commands (`rpc_send`, `open_text_file`,
  `save_file`, `choose_model`), listen to events and set its own zoom (Tauri's `set_webview_zoom`,
  which Ctrl + and Ctrl − use on macOS and Linux). Nothing else is granted (see
  `app-shell/src-tauri/capabilities/main.json`). `choose_model` opens a native dialog for a GGUF
  file; `ai.configure` is then accepted only with that exact path. The page is served from the bundle with a strict
  Content-Security-Policy whose `connect-src` allows only the Tauri IPC origin and whose `script-src` forbids eval;
  zod, which checks every engine reply, is therefore set never to generate code (`src/lib/zod.ts`, through which
  every module imports it), so it does not probe for eval and the unit tests check data as the app does. A command that fails for a
  reason a person can act on rejects with a code and its parameters (`files::ShellError`, such as
  `{"code": "FILE_TOO_LARGE", "size": 65, "limit": 64}`: a file too large, unreadable or not text, an
  export too large or unwritable, a model file unreadable or not GGUF, an engine not running), which
  the UI translates as it does an engine's error; only internal faults (a poisoned lock, a request the
  shell refuses) stay English sentences. The dialogs' file-type names come from the UI in the
  interface language, without control characters and at most 100 characters long (`dialog_label`).
* **Shell ↔ sidecar.** The shell spawns the sidecar with `MF_RESOURCE_DIR` (bundled engines and data)
  and `MF_DATA_DIR` (per-user state), relays one JSON-RPC request per line to its stdin, and forwards
  every stdout line to the window. Before relaying, `sidecar::validate_request` checks the request is a
  single-line JSON object with `jsonrpc: "2.0"`, a method on the allowlist (all sidecar methods
  except `system.shutdown`, which only the shell may send), and no unexpected fields, and that it is
  within the 64 MB size limit. If the sidecar exits unexpectedly the shell sends the UI a synthetic
  `sidecar.exit` notification. On exit it asks the sidecar to shut down, closes stdin, and kills the
  process after 4 s if needed.
* **Sidecar.** `mfcompute/server.py` reads requests, validates parameters with strict pydantic
  models (unknown fields are rejected), and runs each method on one of three pools: interactive
  (fast queries), job (long computations) or AI. The transport field `jobId` routes progress
  notifications (`{"method": "progress", "params": {jobId, percent, stage, message, detail?, data?}}`)
  and cancellation (`job.cancel`). Control requests are never registered as cancellable work. The
  protocol reads and writes private duplicates of the real stdin and stdout. File descriptor 1 is
  redirected to stderr, so a library that prints cannot corrupt the stream, and file descriptor 0
  (with the standard input handle on Windows) becomes the null device, so neither a library nor a
  child process can read the request pipe. On Windows a read waiting on a synchronous pipe blocks
  every other use of it, so anything else touching the pipe would wait for the next request.
* **Ending.** On `system.shutdown`, or when stdin closes (then after up to 30 s for the requests
  still running), the sidecar cancels every job, stops the engines and the model server, ends the
  PySCF workers still running (`server.stop_workers`: `os._exit` skips multiprocessing's own
  clean-up) and exits. A worker whose sidecar is killed or crashes ends by itself
  (`jobs.exit_with_parent`), and the next sidecar to start stops a model server that a killed or
  crashed sidecar left running (`llm.stop_orphaned_servers`, never another open copy's). An engine
  run that a killed sidecar leaves ends when it finishes, or when its output can no longer be written.
* **Progress details.** A job says what it is doing as a code from `mfcompute/progress.py` with
  its parameters (`detail: {code, params}`, such as `hessianDisplacement` with `done` and `total`)
  and the same sentence in English as `message`, for logs. The UI shows the catalogue's
  `progress.<code>` with those parameters (`ui/src/lib/progress.ts`), so numbers, units and word
  order follow the interface language. A log line or frame carries no detail and keeps the last one
  until the stage changes. The quantum worker and the DFT processes send their codes across the
  process boundary as plain data, and the parent checks them against the table before relaying
  them. The web edition sends the same codes from `ui/src/lite/engine/progress.ts`.
  `check-i18n.mjs` fails if the two engines word a shared code differently, if a code is never
  sent or has no translation, or if a translation uses a parameter its code does not send.
  `tests/unit/compute/test_progress.py` checks the parameters at every Python call site.
* **Error codes.** An error meant for a person carries, beside its English `message` (kept for logs
  and the assistant), a code and that code's parameters in its `data`, such as
  `{"code": "QC_ATOMS_OVERLAP", "first": 2, "second": 3, "distance": 0.06}`. Quantum-chemistry errors
  come from the table in `mfcompute/qc/errors.py` (`QcError(code, **params)`, or
  `failure(rpc_code, code, data, **params)` for a JSON-RPC error), and the quantum worker relays them
  across the process boundary with its `engine` and `category`. Any other error writes its code as
  the first key of its data, in Python and in the web edition's engine alike. The UI shows the
  catalogue's `error.code.<CODE>` with the data's strings and finite numbers as parameters, leaving
  out names i18next reads as options (`ui/src/lib/errors.ts`). The desktop shell's errors and the
  UI's own (the RPC client's time limits, an engine that stopped) carry codes in the same way. An
  error without a code, with a code this UI has no message for, or whose message cannot be
  formatted, is named in the reader's language, `error.engine` for the engine's and
  `error.unexpected` for anything else, with its own English text after it in brackets
  (`error.detail`; at most 300 characters), so it can still be looked up. `check-i18n.mjs` collects
  the raised codes from the compute engine, the desktop shell and the UI, and fails if one has no
  translation, if a translation uses a parameter that some place raising its code does not send, if
  a parameter name is one the UI leaves out, or if a translation belongs to no code;
  `tests/unit/compute/test_qc_errors.py` checks each quantum raise against its template.
* **UI client.** `ui/src/ipc/client.ts` sends requests, validates every response with zod, supports
  per-call timeouts, and becomes ready either on the sidecar's `ready` notification or on the first
  successful `system.ping`. `ui/src/ipc/api.ts` is the typed method surface.

## Chemistry pipelines

* **Live validation (§7.3).** Each structural edit is committed as an undoable command and checked
  by `chem.validateBonds` (2–5 ms for drug-sized molecules, round trip included). Reason codes in `mfcompute/chem/issues.py` carry 1-based
  atom numbers. The UI localises each code through `ui/src/locales/*/issues.json`. Fixes are
  applied as a separate undoable command and announced with "Bond connection fixed successfully.".
  Valid bonds are confirmed with "Bond connected correctly.". With live physics on, the user's own
  edits are relaxed with MMFF94 (UFF where MMFF94 does not apply) and the frames stream back into
  the 3D view; structures over 500 atoms (200 in the web edition), opened files, library entries and
  repaired structures keep their coordinates until the user asks for a relaxation. A deterministic 0.02 Å nudge
  breaks the symmetry of exactly linear or planar sketches, so they are never left on a saddle point.
* **3D coordinates.** `chem/convert.py` embeds with ETKDGv3 from a fixed seed; `chem/conformers.py` compares
  forms built by chance and by turning bonds and keeps the lowest; `chem/shapes.py` knows the shapes around
  hypervalent atoms, lone pairs and metals, bond lengths at metals, and which structures are drawings or
  misshapen; `chem/packing.py` places separate molecules side by side. `sim/forcefield.py` chooses the
  force field, minimises, leaves saddle points and compares the isomer before and after; `chem/uff.py`
  corrects UFF. The measured lengths and angles the rules are checked against are in `tests/fixtures/`
  (`shapes.json`, `measured-bonds.json`, `forms.json`), which the web edition's tests read too.
  Undo and redo check the structure they restore without fixing it (`undoEdit`, `redoEdit`), so its
  hydrogens, hybridisation and issues are its own, and an undone fix stays undone.
* **Structures that arrive without bonds** (XYZ, quantum-output and PDB files, `chem/xyz.py`,
  `chem/lewis.py`, `chem/pdb.py`). `xyz.frames` reads XYZ files, which every program writes in its own
  way. Bonds come from the distances; their orders from a Lewis-structure
  solver that scores every place a further bond or a lone pair could take (short bonds, flat atoms, flat
  rings, groups that are always charged) and picks the cheapest complete assignment, a vertex-weighted
  maximum matching. It is checked against exhaustive search on random graphs and against 986 real
  molecules with and without their hydrogens (`tests/unit/compute/test_reading_files.py`). A PDB file's
  standard residues are bonded from their atoms' names (`RESIDUES` in `chem/pdb.py`), its other groups
  from `CONECT` records or distances, its ions and cofactors from tables; of alternative positions the
  best-occupied set is kept and of several models the first.
* **How many electrons are unpaired** (`chem/spin.py`). Open valences are not unpaired electrons: free
  atoms follow Hund's rule, O₂, S₂, SO and NH are triplets, carbenes and nitrenes are singlets where a
  neighbour lends a lone pair or an aromatic ring, and a complex's d electrons are counted high or low
  spin by its ligand field. Every engine that needs a multiplicity (xtb's `--uhf`, PySCF's UKS/RKS, PM7,
  thermochemistry, the Quantum workspace's preset) reads this one count, and the fixture
  `tests/fixtures/spins.json` (434 cases) holds both editions to it.
* **Large structures** (`chem/large.py`, `chem/depict.py`). RDKit walks its bond list from the start for
  every bond and copies every atom per fragment, which is quadratic in size, so bonds are iterated
  through the atoms and SMILES and InChI are assembled piece by piece. A structure of more than 500
  atoms is "drawn" as its 3D shape seen from its widest side rather than laid out; 3D structures are
  built from text up to 1,000 atoms, InChI is written up to 1,024, and a file may hold 20,000. RDKit's
  search for the smallest rings needs memory that grows with the square of their number where they are
  joined, so `large.refuse_networks` counts the rings of each network first, in linear time, and allows
  2,500 (1,000 in the web edition, whose memory is 4 GB at most and is never given back). Each limit is
  refused with its own message and the number.
* **One-click repair (§7.4, `mfcompute/chem/geometry.py`).** The stages are: detect, fix chemistry,
  perceive hybridisation and VSEPR, add hydrogens, choose a start geometry (keep a usable one,
  otherwise build one), minimise with MMFF94 (UFF as fallback), then refine. Hydrides of one heavy atom
  and H₂O₂ are refined with B3LYP/def2-TZVPD; other molecules up to 300 atoms with GFN2-xTB. A GFN2-xTB
  geometry with a shape VSEPR excludes, or with bonds the method is known to stretch, is refused, and one at
  a saddle point is moved on. Every change goes into the report: before and after values, the method for each stage, convergence, and the
  reference-range geometry check. A structure within 0.005 Å RMSD or 0.05 kcal/mol of the refined
  minimum is "already optimal" and returned unchanged, which makes repair idempotent. Reports
  export to Markdown or PDF (`chem/report.py`), with labels supplied by the UI in the reader's
  language.
* **Property battery (`sim/properties.py`).** The levels are fast, standard and thorough. They cover
  RDKit descriptors, GFN2-xTB optimisation, the Hessian with RRHO and quasi-RRHO thermochemistry,
  PM7 heats of formation, B3LYP dipoles, orbitals and polarisabilities, SASA and shape, and an
  optional 10 ps MD run. Each level has size limits. Every value has the form
  `{value, unit, method, uncertainty?}`. Warnings come as English text (for exports and the
  assistant) and as codes with parameters that the UI translates. Results are cached by
  structure (atoms, charges, bonds and coordinates: an InChIKey is the same for every conformer and
  tautomer) and method. A result in which
  an engine *failed* is never cached, so the next run tries the engine again. The cache only saves
  time: one SQLite cannot read is replaced, and one that cannot be read or written (a full disk,
  another copy of the app holding it) is passed by, never failing the calculation.
* **Dynamics and docking.** MD uses OpenMM with MMFF94 expressed as custom forces (energies
  identical to RDKit's to machine precision, `tests/unit/compute/test_openmm_mmff.py`), or MoleculeForge's own BAOAB integrator on UFF forces.
  Both hold the centre of mass still and read the temperature from the speeds in the middle of a step.
  OpenMM runs on the fastest platform that opens a context on the machine (CUDA, HIP, OpenCL,
  Metal, then CPU), so a GPU platform whose driver is missing or broken falls back to the CPU. Molecules of up
  to 100 atoms, and up to 300 where no GPU platform opens, run on the Reference platform: on one core in double
  precision it is up to three times faster for them than the CPU platform on four, and it repeats a run to the
  last digit, which the others do not (their threads add up the forces in changing order).
  Docking runs Vina on Meeko-typed inputs with a blind search box covering the receptor.
* **Stereochemistry.** Each structure records where its stereo came from (`meta.stereo`): a 3D source,
  fully specified SMILES or InChI, partially specified, none, or unknown. Wedge and hash bonds are
  drawn only when the source specified the stereo. They are computed by `chem.wedges` from the 3D
  structure and the current 2D layout, only for genuinely stereogenic centres. Any structural edit
  clears the claim. What a stereocentre is, `chem/stereocentres.py` decides for all of this and for
  the number under Properties (in the web edition its port, `stereocentres.ts`): the atoms RDKit
  offers, without those whose labels say nothing. Those are the bridgeheads of a small cage, which can
  only turn over together, where turning them over gives the same compound, and atoms with two
  neighbours that pass a proton to each other (P=O and P–OH). The same rule settles which labels the
  canonical SMILES has, so that a molecule has one SMILES whether it was typed, drawn or read from
  coordinates. The InChI is written from these labels too, never from the coordinates, in which InChI
  sees more: which way round a cage is, and every double bond of a porphyrin's rings.

* **Threads.** The engines get as many OpenMP threads as the computer has cores, less one. Their maths
  library (OpenBLAS) starts threads of its own inside each of those, and the two kinds wait for one another:
  xtb took 3 to 20 s instead of 0.05 s for three atoms. So `capabilities.engine_env` gives xtb's OpenBLAS one
  thread, and `server.share_processors` does so for the sidecar and its PySCF workers before NumPy is loaded.

## Data

* `data/elements.json`: 118 elements built by `scripts/build_elements.py` from the `mendeleev` package and
  from `scripts/element_values.py`, tables of reviewed values that replace it where independent sources
  showed it to be wrong or out of date. Every value carries a unit, a status (measured, predicted or
  unknown) and a source. Values that are not known are null, never invented. An independent cross-check
  report is in `data/elements.crosscheck.json`. Molar masses use the same atomic weights
  (`elements.atomic_weight`, `atomicMass` in the web edition).
* `data/molecules/`: the prebuilt library built by `scripts/build_library.py` from `catalog.json`.
  The build checks CIP labels and InChIKeys, rejects any stereo the 3D embedding would have
  invented, requires zero-correction validation and idempotent repair, and generates skeletal 2D
  layouts and stereo wedges. In the app the library lives in SQLite
  (`mfcompute/data/library.py`), in the web edition in the browser's storage. Both search it by the same rule
  (`words`): without case and accents, by the beginning of a word, and in scripts written without spaces anywhere in a
  name. Prebuilt rows are re-synchronised whenever the bundled file's
  content hash changes, and favourites are kept. The library is opened with SQLite's quick check
  (`open_store`): a file SQLite cannot read as a database is set aside as
  `library-damaged-<time>.sqlite`, never deleted, and a new library is started with the saved
  molecules and favourites read back from it (`salvage`, row by row past damaged pages), which
  `library.list` reports as `recovered` for a week. Damage a later request meets marks the store,
  and the next request opens the library again.
* `data/knowledge/`: curated reference passages that the assistant retrieves with BM25.
* `data/models/`: the GGUF language model, checked against its sha256: Qwen3-4B-Instruct-2507
  (Q4_K_M) on macOS and Linux, Qwen3-1.7B (Q4_K_M) on Windows, whose installers cannot exceed 2 GB.

## Local assistant (§7.10)

`mfcompute/ai/` starts `llama-server` on 127.0.0.1 with a random port and a random API key. The
server runs in offline mode with no web UI. The assistant runs a tool loop over nine
strictly-schematised tools (sanitize, validateBonds, repairGeometry, descriptors, simulate, dock,
molarMass, getElement, lookupMolecule) that call the real engines. A question that asks for a quantity
of the open molecule, of a library molecule it names, of a SMILES or of a formula in it is computed by the
app before the model writes (`_first_calls`): the wording is matched in the 12 interface languages
(`_QUANTITIES` in `assistant.py`), because small models choose tools badly in languages other than
English. A question that gives none of these goes to the model first, only to translate the
substance's name (`llm.name_substance`), as the library's names are English; values found that way give
medium confidence at most. A substance that the library does not have is answered by the app itself
(`NOT_IN_LIBRARY`): of 92 common substances the bundled models wrote the right SMILES of three and of
one, so the tools take a SMILES or a formula only from the user, the editor or the library (`vouch`),
and refuse any other. When the model recites such a structure all the same, the app looks the question's
substance up itself. Before an answer is shown, every number in it must be the value of a tool result,
the user's message or a retrieved reference, rounded to the digits it is written with (one about another
substance does not count while the open molecule has not been computed), its unit the tool's (`_UNITS`),
and the structures computed must be the ones the question is about. Otherwise the draft is discarded and
the model must call a tool before answering again: its reply is held to a JSON schema of the tools
(`llm.name_tool`), as the server's own `tool_choice: required` does not make the model call one. Numbers
still unsupported after that are flagged and confidence drops to low. To an answer that gives values
without saying whose, for a question that names no substance, the app adds the open molecule's name
(`OF_THE_OPEN`). Text that repeats itself or never ends is cut off as it streams. A prompt longer
than the model's context, by the server's own count, loses the oldest turns of the conversation, then
the ends of the longest tool results. Requests outside chemistry or that are unsafe are refused. Tool
calls stream to the UI as they happen. Any GGUF model can be chosen in the assistant
(`ai.configure`); the choice is remembered in the user's data folder.

## User interface

* `src/design-system/`: tokens (CSS variables for light and dark, contrast-tested), primitives
  (Radix), overlays and the `Quantity`/`Formula` renderers. `global.css` ends with the rules for
  forced colours (Windows high contrast): states shown by a background take the system's selection
  colours, outlines stand in for the shadows forced colours drop, and SVG drawings, which forced colours
  leave alone, take the system's text and background colours. The shell's column scrolls inside the
  window at every width, and the desktop window allows page zoom (`zoomHotkeysEnabled`, with the
  `core:webview:allow-set-webview-zoom` permission that macOS and Linux need); the canvases keep
  Ctrl + wheel, how a touchpad pinch arrives, for their own zoom (`src/lib/wheel.ts`).
* `src/features/`: `canvas` (sketcher, 3D viewer, actions, repair dialog), `periodic`, `library`,
  `simulate` and `assistant`. The 3D viewer draws atoms and bonds as two instanced meshes with three
  levels of detail (≤ 300, ≤ 1,500 and more atoms) and turns off multisampling when WebGL runs on a
  CPU rasteriser.
* **The sketch and the structure show one isomer.** A document (`Doc`) has a structure and a 2D layout, and each can say on its
  own which isomer a double bond is. The view that was edited decides, by the rules of `src/lib/isomer.ts` for which double bonds
  have isomers at all. After an edit in the sketch `builtAsDrawn` turns the structure about the double bond. A ring cannot be
  turned: `ringsAsDrawn` (`canvas/sketch.ts`) sends the engine the drawing, with the structure's wedges for it, and takes the
  structure that is built from it, in the same undo step. After an edit in 3D or a result `drawnAsBuilt` mirrors the smaller side of
  the double bond in the sketch, and where that would put atoms on top of each other the sketch is laid out afresh. The sketch
  follows a relaxation or a preview only once it is at rest (`recorded` in the editor's store is the document without the preview).
  Edits made in 3D while the sketch is hidden mark the document (`rough`), and it is laid out afresh when the sketch is shown or
  the molecule is saved.
* `src/state/`: zustand stores. The editor store holds documents with undo and redo, bounded by the
  memory they hold: each step records what its document adds to the one before (`stepBytes`: the
  atoms, bonds and drawing positions it does not share with it, at sizes measured in Chromium), and
  the oldest steps are let go beyond `HISTORY_BYTES` (96 MB); the last step is always kept. Putting
  another document in place of the open one (a new molecule, an opened file, a library
  molecule, a calculation's structure) is one more step (`replace`); the Undo of the notice that
  reports it takes that step back with every step since (`undoBackTo`), and does nothing once the
  step has left the history. Only the document kept from the last session starts without history
  (`load`). The quantum and simulation stores hold the running job (its structure and the handle that
  cancels it) and the last result, so that a job keeps running, and stays cancellable, while another
  view is open.
* **The open document is kept** (`src/state/lastDocument.ts`): in local storage, 300 ms after the
  latest change (at least every 3 s while changes keep coming) and at once when the page is hidden
  or closed; at most 2,000,000 characters of JSON (about 9,000 atoms), and nothing, rather than an
  older document, when it cannot be written. Each window also keeps its own copy in session storage,
  which a reload keeps: a reloaded window opens its own document (a web-trial update reloads every
  window at once), and a new one the document of the window left last. `main.tsx` opens it before
  the first render, with its unsaved mark, and checks it without fixes once the engine is ready
  (`checkOpenDocument`). What is read back must match the molecule schema and be whole: one drawing
  position per atom, atoms numbered in order, every bond between two different atoms that exist.
* **Results follow their structure.** Whatever the engine computes for a structure (a check, its
  hydrogens, an added set of hydrogens, a repair, a library save, a calculation's geometry, a
  simulation's results) is applied to, or shown for, only that structure: the same atoms joined by the
  same bonds (`sameStructure` in `src/lib/molecule.ts`; coordinates may differ). An answer that arrives
  after an edit, an undo, a new document or another file is dropped, computed again (hydrogens), or
  kept with the structure it is for (simulation results come back when an undo restores it).
* **Keys on every keyboard** (`src/lib/keys.ts`). Shortcuts read `shortcutKey(e)`: the Latin letter
  or digit typed; else, for a letter key that types another script, the letter of the key's place
  (`KeyboardEvent.code`), and for the number row its digit; never a character typed with AltGr, and
  Ctrl shortcuts also require Alt up, since Windows reports AltGr as Ctrl and Alt. Text fields leave
  Enter and Escape to an input method while it composes (`composing(e)`: `isComposing`, or key code
  229, which is all Safari gives for the Enter that ends a composition), and dialogs stay open on its
  Escape (`keepOpenWhileComposing`).
* **Building without a pointer.** The canvas takes a mouse, a pen or touch; the keyboard and screen
  readers build through the inspector's SMILES field (`SmilesField`, with `smilesOf` and
  `buildFromSmiles` in `src/features/canvas/io.ts`), which shows the open structure's SMILES and
  builds the one typed in its place as one undoable step. The 3D view is a focusable
  `role="application"` whose keys (`viewKeys.ts`) turn, zoom and fit the camera; both views are named
  by formula and atom count. A shortcut that shows a panel moves the focus into it only while the
  person moves with Tab (`navigatingByKeyboard()` in `src/lib/keys.ts`), so that a mouse user's next
  shortcut still reaches the app.
* `src/locales/`: ICU message files. `ui/scripts/check-i18n.mjs` fails CI on any missing key,
  placeholder mismatch (in name or in kind), untranslated value family or hard-coded JSX text, and
  on an engine decimal (`DECIMAL_PARAMS` in `compute/mfcompute/chem/issues.py`) written without
  `, number`.
* **Numbers in every language** (`src/lib/i18n.ts`). Numbers are written with the interface
  language's decimal mark: `formatNumber` for results, `{x, number}` in messages for the engines'
  numbers, and `decimal` in the strings sent with a report, which both engines' report writers use.
  Numbers are typed in `NumberField` (`src/design-system/number-field.tsx`) or the builder's value
  field: text fields read by `readDecimal`, which takes a comma or a point, a minus sign and the
  full-width digits of input methods, and refuses grouping and exponents; where the mark could also be
  the language's thousands separator before three digits ("1,000" in English), `readDecimalReadings`
  gives both readings, and the field keeps the one its range allows, or neither. The browser's number field
  is not used, because it reads the system's format, not the interface's (Chromium on an English
  system drops a typed comma); `NumberField` keeps its own text, passes on only numbers its limit
  allows, and has the spin button role and arrow-key steps of the field it replaces.
* Failures are contained. Each view is wrapped in an error boundary, and a separate boot script
  shows a readable message if the app cannot start, so the window is never blank. That message, and
  the notice shown when the web edition is opened inside another site's page, come from a small
  table bundled with the first script (`ui/src/lib/early-text.ts`), since the catalogues may be what
  failed to load; they are in the saved language, else the browser's (`ui/src/lib/locales.ts`). The
  error's own English text, on that screen and in an error boundary, is marked `lang="en"`. The
  boundaries of the views that show the open molecule, and the app's own, also offer New molecule
  while one is open: since the molecule is opened again at the next start, one that a view fails to
  show would otherwise fail it at every start.

## Build pipeline

1. `scripts/fetch_engines.py`: xtb and MOPAC (conda-forge), the Vina binary, `llama-server` built
   from a pinned llama.cpp tag, the model (sha256-verified) and the report fonts. All pins are in
   `scripts/engines.lock.json`. On Apple silicon, conda-forge's xtb and tblite link Apple's
   Accelerate, whose legacy Fortran interface returns single-precision results as doubles and
   derails xtb's optimiser, so their libraries are relinked to the prefix's OpenBLAS and signed
   again ad hoc. The change is recorded in conda-meta and, because the libraries are LGPL,
   described in the third-party notices.
2. `scripts/slim_engines.py` (Windows): the engine folders keep only the programs and libraries the
   engines load, half as many files for the installer to write. Each conda engine keeps
   its executable and the DLLs it imports, delay-loads or forwards to; the runtime copies conda
   puts in the prefix root, the API-set forwarders and app-local `ucrtbase.dll` (Windows 10 and
   later always use their own) and the command-line tools of dependencies go. llama.cpp keeps every
   ggml back-end, which it loads at run time, and drops the Visual C++ DLLs nothing imports.
3. `scripts/build_elements.py`, `scripts/build_library.py`: the data sets.
4. `pyinstaller packaging/moleculeforge-compute.spec`: the frozen sidecar. OpenMM plugin libraries
   keep their layout; LGPL components remain replaceable files. What the sidecar never uses is left
   out (mypy, SQLAlchemy, RDKit's Contrib scripts and sping fonts; on Windows also the time-zone
   data and the app-local UCRT), and RDKit, OpenMM, gemmi and uharfbuzz ship their modules only in
   the archive, not also as `.py` files.
5. `scripts/collect_licenses.py`: licence texts for every bundled component, written to `LICENSES/`,
   including the libraries built into the sidecar's Python interpreter. That interpreter is uv's
   managed CPython, a python-build-standalone build whose version the release pins; the script
   finds each library in the interpreter's binaries, lists those the frozen sidecar ships, takes
   the versions from the binaries and the build's download list, and stops on any binary no rule
   explains.
6. `scripts/stage_resources.py`: stages the installer payload, using hard links.
7. `tauri build`: builds the installers (`.deb` on Linux, `.msi` and NSIS `.exe` on Windows, `.dmg`
   on macOS; see `.github/workflows/release.yml`). The NSIS `.exe` uses zlib rather than Tauri's
   default LZMA: unpacking LZMA took most of the time spent installing (BUILD_LOG.md, *Installer
   timing*). The Linux AppImage comes from `scripts/build_appimage.py`, because Tauri's AppImage
   step cannot scan the engine payload.

## MoleculeForge Lite (web trial and Android app)

The trial edition reuses the whole UI. Only the transport changes: `pnpm build:lite` (Vite mode
`lite`, `ui/.env.lite`) resolves `@/lite/transport` to a Web Worker (`ui/src/lite/worker.ts`) that
runs a TypeScript port of the sidecar's chemistry (`ui/src/lite/engine/`) and answers the same
JSON-RPC 2.0 lines, so `api.ts`, the schemas and every view work unchanged. Desktop builds resolve
that import to a stub, so none of it is in the installers.

* **Engines.** RDKit's WebAssembly build (`@rdkit/rdkit`, the same release as the sidecar's RDKit)
  does parsing, canonical SMILES, InChI, descriptors, substructure search and 2D depiction; RDKit's
  internal perceptions it does not expose (implicit hydrogens, Kekulé assignment, hybridisation,
  ring membership) are read back through its JSON output and SMARTS primitives. OpenChemLib
  provides what MinimalLib lacks: 3D conformers and the MMFF94/MMFF94s force field. Its conformers are a
  start only: the engine ports the sidecar's rules for shapes, metals, lengths, chairs, turned bonds and
  separate molecules (`shapes.ts`, `conformers.ts`, `packing.ts`, `reference.ts`), places atoms with a small
  force field of its own where MMFF94 has no parameters (`embed.ts`), and refuses a form that is another
  isomer than the one stated (`generate.ts`). Validation, fixes, repair, properties (descriptors, QED, Gasteiger charges, pKa estimates, shape, SASA), the
  library (IndexedDB) and Markdown reports are ports of the Python modules. A browser that refuses
  IndexedDB (site data blocked) leaves the library in memory for the visit; the engine reports it
  (`system.capabilities`, `storage.persistent`) and the UI says so at the top of the page and in the
  library. A stored entry that is not whole is left out of the list rather than stopping it.
* **Minimisation.** OpenChemLib's BFGS minimiser (a port of RDKit's) starts every run from the
  molecule's coordinates and writes its result back only when the run converges, so it cannot be
  run in 25-step chunks the way the sidecar streams RDKit's. `descend` in `src/lite/engine/ocl.ts`
  runs it to a ladder of gradient tolerances instead (1, 10⁻², then RDKit's default 10⁻⁴, the
  sidecar's), each run starting where the last converged one ended and sending one frame. A run
  that fails is retraced to a looser tolerance, which converges on the same path and keeps its
  progress. A structure of more than 150 atoms is only settled to where no atom feels more than 30,
  then 6 kcal/mol/Å (`ForceField.settle`), which leaves its bonds within 0.015 Å and its angles about
  1° from the minimum but takes seconds instead of minutes, since a step of OpenChemLib's minimiser
  costs time ∝ N² and the number of steps grows as well. OpenChemLib's own tolerance is on the force
  times the atom's coordinate over the energy, so the structure is moved away from the origin first,
  where that ratio means the same for every atom. OpenChemLib does not count iterations, so the web edition reports convergence without
  a step count. Its angle energy takes the arccosine of an unclamped cosine, NaN for an exactly
  linear angle in some orientations, so atoms are moved by about 0.001 Å before minimising, and
  whether MMFF covers a structure is decided by atom typing alone.
* **MMFF94 put right.** What MMFF94 lacks or has wrong (docs/PRINCIPLES.md, "Where they do not apply") is
  stated once, in the sidecar: `mfcompute/sim/mmff.py`, `mmff_bonds.py` and `mmff_torsions.py`. There
  `mmff.Field` adds springs to RDKit's field, whose own terms cannot be taken out, and OpenMM gets the
  right parameters themselves. `scripts/gen_lite_tables.py` writes the same numbers to
  `tables.generated.ts`: rows by atom type go into OpenChemLib's tables before it reads them
  (`ocl.ts`), and for the bonds and angles that only the structure tells apart, a plugin in
  `ui/vite.config.ts` lets the engine state length and angle at rest (`setRests`). The plugin changes
  six short passages of OpenChemLib's code by their exact text, for builds and tests alike, and stops the
  build if one is not there exactly once; so the library's version is pinned. One of them is a slip in its
  atom typing (hydrazones), and one keeps the cosine of a straight angle from rounding past −1, where the
  molecule had no energy. `tests/e2e-lite` minimises a hydrazone in the built site to show that the
  browser's copy is the changed one. One difference is left: how stiff an angle is that MMFF94's tables
  lack follows from the lengths of its bonds, and the desktop's comes from those RDKit has. It shows in
  the energy of strained angles beside a corrected bond (3 kcal/mol in benzyne drawn as a cumulene).
* **Parity.** `scripts/gen_lite_parity.py` runs the sidecar's own functions on 38 scenarios, 400
  random structures, 409 texts (`tests/fixtures/texts.json`: SMILES, MOL and SDF) and the 187
  library molecules and stores the results; `tests/unit/lite/` checks the browser engine against
  them field by field (messages, fixes, atom maps, formulas, SMILES, InChIKeys, categories, every
  descriptor, the shape each atom is given in 3D and the tables of Repair's geometry check).
  `tests/unit/compute/test_lite_parity.py` runs the same script, so that a change to the sidecar's
  answers fails until they are recorded again.
* **Desktop-only methods** (molecular dynamics, docking, xtb/MOPAC/PySCF levels, the assistant, PDF
  reports, InChI/XYZ/PDB import) answer `ENGINE_UNAVAILABLE` with `data.code = "DESKTOP_ONLY"` and
  the feature; the UI never offers them (`IS_LITE` in `ui/src/lib/edition.ts`) and explains them
  where they would be (`ui/src/app/LiteNotice.tsx`).
* **Web.** Relative URLs (works under any path), a CSP allowing only the page's own origin plus
  `'wasm-unsafe-eval'`, a web app manifest, and a service worker generated after the build that
  caches every file under a content hash, so the trial installs and runs offline.
  `.github/workflows/pages.yml` tests the built site and deploys it to GitHub Pages.
* **Android** (`android/`). One activity with a WebView. `WebViewAssetLoader` serves the build from
  the APK's assets at `https://appassets.androidplatform.net/assets/`; the app has no INTERNET
  permission. Saving goes through `ACTION_CREATE_DOCUMENT` over a message channel injected only into
  that origin (`addWebMessageListener`), opening through the WebView file chooser, and other links
  open in the browser. `.github/workflows/android.yml` lints, builds the signed APK and AAB, and
  runs instrumented tests on an emulator (they drive the page through the WebView itself): the engine
  starts and checks a drawing, the game opens with its 3D, and the system's Back moves inside it.
* **Phones.** Below 768 px the layout changes in CSS (`max-md:`) and `useIsPhone()`: a bottom tab
  bar, one canvas pane at a time, the inspector as a bottom sheet, full-screen overlays. The sketcher
  takes two-finger pan and pinch zoom, and touch edits run on finger-up so a pinch never edits.

## The game (Molecular Alchemy Lab)

A game on top of the workbench, in Thai and English, written against
[docs/GAME_UPGRADE_SPEC_LOCKED.md](GAME_UPGRADE_SPEC_LOCKED.md); how it maps to this repository is
in [docs/CODEBASE_AUDIT.md](CODEBASE_AUDIT.md). A player builds with the workbench's own editor and 3D
view; what the drawing means, and what it is worth, is decided by a small chemistry core that the
client and the server share, so the game needs no engine and works the same everywhere.

* **The bridge** (`ui/src/game/bridge/`). `GameSimulationBridge` is the only way in. On entry it
  sets the open document aside, with its undo history, selection, tool and validation results, and
  borrows the canvas; on exit it puts everything back unchanged. Every edit the studio makes — grow
  an atom by one tap, join a selection, change an element or a charge, fill hydrogens, relax — goes
  through it, and it refuses to touch the editor when the canvas is not on loan. New atoms grow
  beside the one that was tapped as the player sees it, and hydrogens start at their VSEPR angle.
  The flat drawing and the structure always show a double bond as the same isomer: the view that was
  edited decides which, as in the workbench (`ui/src/lib/isomer.ts`), and settling keeps it.
  `<SimulatorHostViewport>` keeps the host box and the 3D view in step with a `ResizeObserver`, so a
  tap lands on the atom under it (0 px drift) whatever opens or closes beside the stage; a fingertip
  may miss by up to 22 px, and the view steps back when a molecule outgrows the stage.
* **One source of chemistry** (`shared/src/`). 28 elements and 25 bond enthalpies
  (`chemistryConstants.ts`), the 15 precision rules (duet and octet, hypervalence, radicals, metal
  coordination, ionic formula units, resonance, tautomers, VSEPR, finite physics, isomers, E/Z,
  R/S, dipoles, immutable constants), the Weisfeiler–Leman hash that identifies a molecule, the
  16 functional groups, the five calculation topics and the scoring. Client and server import the
  same files, so a score is the same wherever it is computed. Atomic weights are the
  specification's, rounded for mental arithmetic; a test holds them within 0.005 u of
  `data/elements.json`. The catalogue
  (`shared/data/catalog.json`, 167 molecules in ten bands) is built by
  `scripts/build_game_catalog.py`: RDKit draws each molecule from its SMILES, and its 3D shape comes
  from the workbench's own library where that knows the molecule and from GFN2-xTB otherwise
  (`--reshape` rebuilds every shape; without it a molecule whose drawing has not changed keeps the
  shape it had, so a new text needs no engine). `scripts/chem_accuracy_verifier.py`, which CI runs,
  checks all of it again: against RDKit, the workbench's geometry tables, the public databases and
  the locked specification.
* **The screens** (`ui/src/game/`). Portal, hub, studio, Codex, arena, lab, profile and ceremony,
  in three themes (`themes/themes.css`). Sound is synthesised in the browser (a pentatonic engine
  with one limiter, `audio/`). Two canvases lie over the 3D view (`vfx/`): the living effects, with an
  Auto-LOD governor that sheds particles to keep a frame under 2 ms, and the letters on the atoms, for
  players who cannot rely on colours. Orbit, the mascot, explains what is wrong with a drawing and
  gives the hints. All screens share one address, `#play`. For Back, the browser's history mirrors what
  is open (`state/back.ts`): one entry for each page, molecule, calculation or dialog, added with the tap
  that opened it, because browsers skip entries a page adds by itself.
* **Offline, or with other people** (`ui/src/game/service/`). Without a server everything is
  computed on the device and kept in `localStorage`; the page never probes for a server. Where
  `server/` serves the page it says so in a `<meta name="mf-game-api">` tag, and the same interface
  is answered by the server instead.
* **The server** (`server/`). Node with no framework: the specification's 18 REST endpoints and a few
  more (health, profile, labs, hints, OAuth callbacks), Argon2id passwords, 15-minute access tokens
  with refresh cookies that are replaced at every use, one-time codes by mail, OAuth where
  configured, and a schema that runs on embedded SQLite (WAL) or PostgreSQL, with the ranking in
  process or in Redis. The client sends a drawing and an answer. The server computes the score
  itself, and takes the elapsed time, the hints and the first try from its own record of the
  single-use nonce it issued (`workspace_challenge_nonces`). It rolls the season over at midnight
  UTC+7 and signs certificates; signatures are compared with `crypto.timingSafeEqual`. A visitor who
  leaves halfway, a file that cannot be read or a lost database connection ends one request, never
  the process.
* **Tests.** `tests/game/` (catalogue, scoring, calculations, seasons), `tests/chem-precision/` (the
  15 rules), `tests/redteam/` (the server's vectors and its adapters), `tests/game-ui/` (bridge,
  services, studio, cards, screens, themes, sound, effects, letters, the lab's room, and the vectors of
  the page) and `tests/e2e-game/` (a first visit, every place in the game on two phones in both
  languages, the sizes between a phone and a wide screen, the soundscapes as the browser renders them,
  the vectors only a browser can answer, and a walk through the page as the server hands it out: all
  eight screens in the three themes and both languages, with every request, console message, control,
  label and contrast checked). The walks also look for what nobody sees in the source: a class that
  loses to one written before it, letters cut off above or below their line, and controls too small
  and too close to hit (WCAG 2.2, criterion 2.5.8). `node scripts/redteam.mjs` runs the suites that
  hold the rules and the vectors and reports V01–V35.

## Repository layout

```
app-shell/src-tauri/   Rust shell, Tauri config, capabilities, icons
ui/                    React UI (src/design-system, features, locales, ipc, lib, state; src/lite: the Lite engine;
                       src/game: the game's screens, bridge, audio, effects and services)
shared/                the game's chemistry constants, rules, scoring, API types and molecule catalogue
server/                the game server: accounts, scoring, seasons, rankings, medals, certificates
android/               Android app (Kotlin WebView wrapper of the Lite build)
compute/               Python sidecar package (mfcompute: chem/, sim/, data/, ai/, server.py), PyInstaller spec
data/                  elements.json, molecules/, knowledge/, models/ (fetched), fonts/ (fetched)
scripts/               fetch, build, licence, staging and report generators
tests/                 unit/ (lite/: parity), integration/, chem-validation/, e2e/, e2e-lite/,
                       game/, chem-precision/, game-ui/, redteam/, e2e-game/ (the game)
docs/                  architecture, user guide, validation report, adding a locale
LICENSES/              third-party licence texts (generated)
```
