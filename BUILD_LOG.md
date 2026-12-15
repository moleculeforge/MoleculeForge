# Build log

Decisions taken while building MoleculeForge, the components it ships, every assumption made where
the specification left room, the status of each requirement, and the self-audit loops (§12).

## Final library table (§5)

| Need | Chosen | Version | Licence | Notes / rejected alternatives |
|---|---|---|---|---|
| Desktop shell | [Tauri](https://github.com/tauri-apps/tauri) | 2.12 | MIT / Apache-2.0 | Electron rejected: larger, and ships a Node runtime in the shell |
| UI framework | [React](https://github.com/facebook/react) | 18.3.1 | MIT | |
| Styling | [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) | 3.4.19 | MIT | on top of MoleculeForge's own CSS-variable design tokens |
| Accessible primitives | [Radix UI](https://github.com/radix-ui/primitives) | 1.x / 2.x | MIT | shadcn/ui not copied; primitives restyled in `ui/src/design-system` |
| Motion, icons, palette, state | Framer Motion, Lucide, cmdk, Zustand | 11.18 / 0.460 / 1.1 / 5.1 | MIT / ISC / MIT / MIT | |
| 2D sketcher | MoleculeForge SVG sketcher (own code) | | MIT | Ketcher and Kekule.js rejected: their look and interaction model fight the bespoke design (P7), and Ketcher's bundle is large. RDKit (sidecar) supplies depiction coordinates and wedges |
| 3D viewer | [Three.js](https://github.com/mrdoob/three.js) with an own instanced scene | 0.170.0 | MIT | Mol* and 3Dmol.js rejected for the same reason; instancing draws all atoms and all bonds in two calls |
| Cheminformatics | [RDKit](https://github.com/rdkit/rdkit) | 2026.09.2 (2025.09.3 on Intel Macs) | BSD-3-Clause | RDKit publishes no Intel-Mac wheel after 2025.09.3; the full test suite passes with both |
| File formats | RDKit readers/writers | | BSD-3-Clause | [Open Babel](https://github.com/openbabel/openbabel) rejected: GPL-2.0, and RDKit covers MOL/SDF/SMILES/InChI/XYZ/PDB |
| JS cheminformatics (MoleculeForge Lite only) | [RDKit.js](https://github.com/rdkit/rdkit-js) (RDKit MinimalLib, WebAssembly) + [OpenChemLib](https://github.com/cheminfo/openchemlib-js) | 2026.9.2 / 9.26.0 | BSD-3-Clause | the desktop app validates in the sidecar (2–5 ms) and ships neither. The web and Android trial cannot run Python, so the sidecar's pipelines are ported over RDKit's WebAssembly build of the same release; OpenChemLib adds what MinimalLib lacks (conformers and MMFF94/MMFF94s). Kekule.js rejected: a second chemistry model whose results would differ from the desktop's |
| Android app | AndroidX WebKit (WebViewAssetLoader), Activity, Core; Android Gradle Plugin, Gradle | 1.18.0, 1.13.0, 1.19.1; 9.5.2, 9.9.2 | Apache-2.0 | one Kotlin activity around the Lite build. Capacitor and Cordova rejected: they add a plugin bridge and runtime the app does not need, and the app must hold no network permission |
| Mechanics / dynamics | [OpenMM](https://github.com/openmm/openmm) | 8.6.1 | MIT; LGPL-2.1 for the CUDA/OpenCL platforms | MMFF94/MMFF94s implemented as OpenMM custom forces; energies match RDKit to machine precision (`tests/unit/compute/test_openmm_mmff.py`) |
| Semi-empirical QM | [xtb](https://github.com/grimme-lab/xtb) (GFN2-xTB, GFN-FF) | 6.8.0 | LGPL-3.0 | separate executable (conda-forge build, with dftd4, s-dftd3, tblite, OpenBLAS) |
| Heats of formation | [MOPAC](https://github.com/openmopac/mopac) (PM7) | 23.2.5 | Apache-2.0 | added: GFN2-xTB gives no ΔHf |
| Quantum chemistry (HF, DFT, MP2, CI, CC) | [PySCF](https://github.com/pyscf/pyscf) | 2.15.0 | Apache-2.0 | repair's B3LYP tier, the B3LYP dipoles and, from 2.0.0, the Quantum workspace, which sets each calculation up as Gaussian 16 does (see *Decisions*). Psi4 rejected: distributed through conda only, which makes freezing it into the sidecar impractical. 1.0.x left PySCF out of the Windows installers on the belief that it publishes no Windows build; a `win_amd64` wheel was published with 2.15.0 (2026-11-05), so 2.0.0 carries it on every platform (whether it runs there is NOT VERIFIED until the release dry run: assumption 9). Its wheels bundle libcint, libxc, XCFun, OpenBLAS and the GCC runtime, whose texts are in `LICENSES/bundled/` |
| Geometry optimisers | [PyBerny](https://github.com/jhrmnn/pyberny) (+ [MolSym](https://github.com/NASymmetry/MolSym)) for repair; [geomeTRIC](https://github.com/leeping/geomeTRIC) for the Quantum workspace | 0.7.0 (1.3.1); 1.1.1 | MPL-2.0 (MIT); BSD-3-Clause plus a condition | geomeTRIC's licence adds to BSD-3-Clause that the code may not be included in datasets for training AI or machine-learning models, a field-of-use condition every redistributor inherits. 1.0.0 removed it for that reason; 2.0.0 brings it back, because transition-state searches, IRC and constrained scans need its internal coordinates, which PyBerny lacks (see *Decisions*). The README states the condition |
| Reading other programs' output | [cclib](https://github.com/cclib/cclib) | 1.8.1 | BSD-3-Clause | the output of 16 programs (`READABLE_PROGRAMS`: Gaussian, ORCA, Q-Chem, NWChem, Psi4, GAMESS and others). Its Psi3 parser passes a line of the file to `eval()`, so it is never offered (self-audit loop 32) |
| Point groups and symmetrisation | MoleculeForge (`compute/mfcompute/chem/symmetry.py`) | | MIT | every point group up to I<sub>h</sub>, linear molecules included, found from the geometry within a tolerance; symmetrising keeps the centre of mass and the orientation |
| 3D building | MoleculeForge (`ui/src/lib/build3d.ts`) and 60 fragments with MMFF94s geometries (`scripts/build_fragments3d.py`, from RDKit) | | MIT | VSEPR placement in the interface, so an atom appears where it is clicked without a round trip to the engine; the web trial runs the same code |
| In-app manual | marked and DOMPurify (as for the assistant) and MoleculeForge's own LaTeX-to-MathML converter (`ui/src/features/manual/math.ts`) | | MIT / Apache-2.0 or MPL-2.0 | no new dependency: browsers draw MathML themselves, and the documents use a small part of LaTeX |
| Docking | [AutoDock Vina](https://github.com/ccsb-scripps/AutoDock-Vina) + [Meeko](https://github.com/forlilab/Meeko) (+ gemmi) | 1.2.7 / 0.8.0 (0.7.5) | Apache-2.0 / LGPL-2.1 (MPL-2.0) | Vina is a separate executable; Meeko ships as plain, replaceable Python source in the frozen sidecar (`_internal/meeko/`) |
| Numerics | NumPy, SciPy | 2.5.5 / 1.18.1 | BSD-3-Clause | |
| Element data | [mendeleev](https://github.com/lmmentel/mendeleev) (build time only) | 1.4.0 | MIT | [Periodic-Table-JSON](https://github.com/Bowserinator/Periodic-Table-JSON) used only as an independent cross-check, not shipped (results below) |
| i18n | i18next + i18next-icu + FormatJS intl-messageformat | 27.2.6 / 2.7.1 / 10.7.18 | MIT / MIT / BSD-3-Clause | 12 languages from 2.0.0 (en, th, zh-Hans, ja, ko, es, fr, de, pt-BR, ru, vi, id), 1,421 keys each; a language's catalogue loads when it is chosen; `ui/scripts/check-i18n.mjs` checks every key, ICU argument and CLDR plural category in every language |
| Local LLM runtime | [llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` | b12650 | MIT | Ollama rejected: a second always-on service with its own model store, harder to bundle offline |
| Local model | Qwen3-4B-Instruct-2507, Q4_K_M GGUF (macOS, Linux); Qwen3-1.7B, Q4_K_M (Windows) | HF revisions a06e946 / d7f544e | Apache-2.0 | reliable tool calling at 2.5 GB; Windows bundles the 1.1 GB model because Windows installers cannot exceed 2 GB. Any GGUF can be loaded from the assistant |
| In-process ML | none | | | transformers.js and onnxruntime not needed: retrieval is BM25 over curated notes |
| Local database | SQLite through Python `sqlite3` (FTS5) | | public domain | better-sqlite3 rejected: Tauri has no Node runtime |
| Validation | Zod / pydantic | 4.6.7 / 2.14.4 | MIT | |
| HTML sanitising | DOMPurify (+ marked) | 3.5.0 (15.0.12) | Apache-2.0 or MPL-2.0 (MIT) | assistant Markdown is sanitised before rendering |
| PDF reports | ReportLab + uharfbuzz, IBM Plex Sans Thai, IBM Plex Sans, IBM Plex Sans JP, KR and SC | 5.1.0 / 0.57.0 / 1.1.0 / 2.0.0 / 3.0.0, 1.1.0, 1.1.0 | BSD / Apache-2.0 / OFL-1.1 for each font | HarfBuzz shaping for correct Thai; IBM Plex Sans (from 2.0.0) for Latin, Vietnamese, Greek and Cyrillic; IBM Plex Sans JP, KR and SC (from 2.0.0) for Japanese, Korean and Chinese, each read only when a report needs it, embedded as the glyphs the report uses (see *Version 2.0.0* above) |
| Sidecar's Python | CPython, [python-build-standalone](https://github.com/astral-sh/python-build-standalone)'s build through [uv](https://github.com/astral-sh/uv) | 3.12.16 (build 20261201, uv 0.13.13) | PSF-2.0; the libraries built in keep theirs | pinned in the release from 2.0.0, the same build on every platform; 1.0.x's macOS and Windows installers used the runner's python.org 3.12.10 (self-audit loop 38) |
| Sidecar packaging | PyInstaller | 6.22.3 | GPL-2.0 with the bootloader exception | only the bootloader ships; the exception allows this |
| Dependency audit | [OSV-Scanner](https://github.com/google/osv-scanner) | 2.2.4 | Apache-2.0 | |
| Tests | pytest, Vitest, Playwright + axe-core; AndroidX Test (Android) | 9.2 / 5.1.1 / 1.65.1 + 4.11.0; 1.7.0 | MIT / MIT / Apache-2.0 + MPL-2.0; Apache-2.0 | Espresso-Web dropped for the Android test: it needs the window to hold input focus, which CI emulators do not guarantee |

`LICENSES/` holds the licence text of every bundled component (663 components on Linux, generated by
`scripts/collect_licenses.py` on each platform as its installers are built; `THIRD_PARTY_NOTICES.md` is the index). `LICENSES/lite/THIRD_PARTY_LICENSES.txt`
holds every text MoleculeForge Lite ships (the UI's npm packages, RDKit.js with RDKit's own licence,
OpenChemLib, and the Android libraries); the trial shows it under **About**. No GPL code is linked into a
MoleculeForge binary: the GCC runtime libraries inside the engines carry the GCC Runtime Library
Exception, and the PyInstaller bootloader its own exception. LGPL components (xtb and its
libraries, Meeko, libquadmath, OpenMM's GPU platforms, Grimme's D3 data file, cairo in RDKit's Windows
build) are separate processes or replaceable files. Libraries that Python wheels bundle without their
licence texts are found by file name on each platform, and a library no rule names stops the build
(`VENDORED` in `collect_licenses.py`; `tests/unit/compute/test_licence_bundled.py`). The libraries
built into the sidecar's Python interpreter (OpenSSL, SQLite, zlib, libffi and others) are found in
the interpreter's binaries, listed when the frozen sidecar ships the binary that carries them, and
a binary no rule explains stops the build too (`BUILTINS`;
`tests/unit/compute/test_licence_interpreter.py`). CPython's `license.rst` ships beside its licence:
it holds the licences of the code CPython itself includes.

## Decisions

* **Sidecar package layout.** §4.4 lists `compute/chem`, `compute/sim` and `compute/server.py`. They
  live one level down in the importable package `compute/mfcompute/` (`chem/`, `sim/`, `server.py`),
  which PyInstaller, pytest and mypy need. Everything else follows §4.4.
* **Geometry refinement tiers.** Repair minimises with MMFF94 and then refines. Hydrides of one heavy
  atom use B3LYP/def2-SVP (PySCF, PyBerny). GFN2-xTB opens water to 107.2°, outside the §8 ±2°
  gate, while B3LYP gives 103.1° in 5–11 s. Molecules up to 300 atoms use GFN2-xTB, which meets the
  gates there; B3LYP would cost 13–30 s even for ethanol.
* **Idempotent repair.** A structure within 0.005 Å RMSD, or within 0.05 kcal/mol, of the refined
  minimum is reported "already optimal" and returned unchanged. The first version accepted 0.02 Å.
  Because of the energy test, the library's water keeps the MMFF94s geometry it gets from SMILES
  conversion (104.0°): B3LYP finds it less than 0.05 kcal/mol above its own minimum (103.1°), and
  experiment is 104.5°.
* **Never cache a failed engine.** Property results are cached by InChIKey and method, except when
  an engine failed (as opposed to being skipped by a size limit).
* **Stereo is drawn only when the source stated it.** Each structure records where its stereo came
  from (`meta.stereo`). Wedges are drawn for 3D sources and fully specified SMILES/InChI, only on
  genuinely stereogenic centres (inverting one must change the canonical SMILES), and any
  structural edit clears them.
* **Answer verification keeps the tools.** If an answer contains a number that no tool result,
  reference note or user message supports, the draft is discarded and the next turn must call a
  tool (`tool_choice: required`). The first version re-asked without tools, so a model that skipped
  the tools could never recover; Qwen3-1.7B exposed this.
* **Model choice stays dialog-mediated.** The shell's `choose_model` command opens a native file
  dialog and checks the GGUF magic number; `ai.configure` is accepted only with that exact path. The
  sidecar validates the file again and remembers the choice.
* **Simulation warnings are coded.** Each warning carries a code and parameters that the UI
  translates (English text is kept for exports and the assistant), so Thai users never see an
  English sentence.
* **No prototype freezing.** Tauri's `freezePrototype` breaks zod, which assigns `toString` on its
  own objects, and left the window blank. It is off; the hardening that matters stays on: four
  granted commands, a strict CSP, a method allowlist with size and shape checks, and pydantic
  validation of every request.
* **Development bridge.** A loopback WebSocket with a per-session token lets the UI run in a
  browser for development and Playwright. Production builds compile it out, together with its CSP
  entry, and it applies the same allowlist as the shell.
* **Licences are collected per package.** The conda-built engines ship OpenBLAS, LAPACK, the GCC
  runtime and libquadmath; `fetch_engines.py` copies each package's own licence files (verified
  against conda's recorded sha256) and `collect_licenses.py` adds the canonical SPDX text where a
  package ships none.
* **Live physics relaxes only what the user draws.** It runs after the user's own edits on
  structures of up to 500 atoms. It does not run after opening a file or a library entry (they
  carry their own 3D coordinates) or after a repair, whose B3LYP/GFN2-xTB geometry it would
  otherwise overwrite with a force-field one. Found when a 5,001-atom file kept the engine busy for
  minutes.
* **3D level of detail.** Up to 300 atoms the viewer keeps smooth spheres; above 300 and 1,500 atoms
  it switches to coarser spheres and cap-less bond cylinders (about 7× fewer triangles at the top
  tier). When WebGL runs on a CPU rasteriser (SwiftShader, llvmpipe) it also turns off
  multisampling and renders at pixel ratio 1. Measured here without a GPU: 5,001 atoms went from
  1.1 to 4 fps, 501 atoms from 8.6 to 20 fps.
* **Toggle-button groups, not ARIA grids.** The periodic table and the library's family grid have no
  grid keyboard model, so they are groups of `aria-pressed` buttons; the ARIA grid roles they had
  were invalid without rows.
* **AppImage assembly.** Tauri's AppImage step runs linuxdeploy over every library in the payload
  and stops at dependencies that only resolve at runtime (OpenMM plugins, GPU back-ends).
  `scripts/build_appimage.py` builds the AppImage without the payload, adds it, and repacks it.
* **Fonts and models are fetched at build time** and verified against `scripts/engines.lock.json`.
  Nothing is fetched at runtime.
* **Cross-platform builds.** Checked before the first Windows and macOS build, against the
  packages actually published for each platform:
  * conda-forge resolves BLAS to Intel MKL on Windows, about 700 MB in each of the xtb and MOPAC
    engines, which would push the Windows installers past 2 GB. `libblas=*=*openblas` is pinned for
    every conda engine (Linux and macOS already used OpenBLAS), which keeps both Windows engines at
    164 MB together.
  * llama.cpp is built the way its own CI builds each platform: clang and Ninja on Windows (MSVC is
    not what upstream tests the CPU variants with) with the Vulkan back-end and all x86 CPU
    variants; on macOS one CPU back-end linked directly (Metal on Apple silicon; AVX2/FMA on Intel)
    with an `@loader_path` rpath, so the libraries are found next to `llama-server` wherever the app
    is installed. MSVC-ABI binaries need the Visual C++ runtime, so its redistributable DLLs are
    deployed next to `llama-server`.
  * The Linux build runs on Ubuntu 22.04 for the widest glibc compatibility (2.35), with the LunarG
    Vulkan SDK because that release's Vulkan headers are too old for llama.cpp.
  * macOS 14 is the minimum: the Apple-silicon and Intel wheels of numpy and SciPy link Accelerate
    from macOS 14, and AutoDock Vina's macOS binaries are built for 14.0. `scripts/macos_min_version.py`
    reads the requirement of every Mach-O file in the payload and raises the declared minimum if
    anything needs more, so an older Mac gets a clear message instead of a crash.
  * On Windows the sidecar reads its JSON-RPC input as UTF-8 explicitly. Windows would otherwise
    decode the pipe with the ANSI code page: tested with the Thai code page (cp874), a request
    naming a molecule "น้ำ" got no reply at all; with the fix the name comes back intact.
* **Release files over 2 GB.** GitHub release files must be under 2 GiB and the macOS and Linux
  installers carry the 2.5 GB model, so `scripts/release_assets.py` publishes them in parts with a
  one-line join command and SHA-256 checksums in the release notes. The whole installers are also
  kept as workflow artifacts for 90 days.
* **The Windows `-setup.exe` uses zlib, not LZMA.** NSIS unpacks LZMA at about 15 MB/s, so most of
  the time spent installing went into unpacking the 1.6 GB payload, not into writing or scanning
  files (see *Installer timing*). With zlib the release build's `-setup.exe` installs in 28–39 s
  on GitHub's runners instead of v1.0.0's 112–169 s, from an installer 3% larger; without
  compression it would install faster still, but the installer would grow by about 0.4 GB
  towards the 2 GB limit (assumption 8).
* **MoleculeForge Lite: one UI, a second engine behind the same protocol.** The web and Android
  trial cannot run the Python sidecar, so `ui/src/lite/` re-implements the methods the UI calls, in
  TypeScript in a Web Worker, answering the same JSON-RPC lines. Nothing in `api.ts`, the schemas or
  the views branches on the edition except where a desktop-only feature is explained (`IS_LITE`).
  A separate Vite mode keeps the editions apart: desktop builds resolve the Lite transport to a
  stub, so the 7.4 MB WebAssembly engine is not in the installers (checked: no `.wasm` or worker in
  `ui/dist`).
  * Results must match the desktop's, so the ports are tested against fixtures produced by the
    sidecar's own functions (`scripts/gen_lite_parity.py`): 438 validation cases and the 187 library
    molecules, compared field by field (625 tests; with the engine's smoke and server tests, 658). Two documented differences remain: 16 of the
    400 random structures (aromatic flags on unusual elements, or on atoms that also break valence
    rules) where the browser reports the Kekulé problem differently, for which the tests require a
    valid status only; and adamantane's stereocentre count (MinimalLib's descriptor uses RDKit's
    legacy stereo perception; its bridgeheads are not stereogenic).
  * MinimalLib does not expose RDKit's internal perceptions, so they are read back exactly: implicit
    hydrogens, radicals and Kekulé bonds from RDKit's JSON, hybridisation, valence and ring
    membership through SMARTS primitives, and RDKit's valence rules ported line by line.
    `get_kekule_form` leaks C++ exceptions that corrupt the WebAssembly heap, so the Kekulé check
    parses an equivalent SMILES with dummy atoms instead; if the heap ever traps, the worker reloads
    RDKit and reports the failed call.
  * OpenChemLib builds 3D conformers and runs MMFF94/MMFF94s. Stereochemistry crosses from RDKit as
    a wedged 2D depiction; L- and D-alanine, `F[C@](Cl)(Br)I`, E- and Z-but-2-ene and
    4-methylcyclohexanol's ring configuration survive embedding in the tests.
  * Writing the parity tests found a desktop bug: automatic library categories counted no hydrogens
    on carbon when they were drawn as atoms (as the editor draws them), so a user-saved methanol or
    ethane was filed under "inorganic". Fixed in `mfcompute/data/categorize.py`, with a test.
* **The web trial.** Relative URLs (it runs under any path), a CSP that allows only its own origin
  plus `'wasm-unsafe-eval'` (WebAssembly compilation only), a web app manifest, and a service worker
  written after the build that caches every file under a content hash. Cache lookups ignore `Vary`:
  module scripts carry an `Origin` header that the cached copies lack, which otherwise made the app
  fail offline (found by the offline test). Updates take over when every tab of the old version is
  closed, so a running page never mixes versions.
* **Phones.** Below 768 px: a bottom tab bar, one canvas pane at a time, the inspector as a bottom
  sheet opened from a live status chip, full-screen element detail and assistant, safe-area insets.
  The sketcher takes two-finger pan and pinch zoom, and edits made by touch run when the finger lifts
  so starting a pinch never edits the molecule. Tested with real touch events (Pixel 7 emulation).
* **The Android app** is a WebView around the same build, served from the APK's assets by
  `WebViewAssetLoader` on `https://appassets.androidplatform.net` (a secure origin, so WebAssembly,
  workers and IndexedDB behave as on the web). It requests no INTERNET permission. Saving uses the
  system "Save as" screen over a message channel injected only into that origin
  (`addWebMessageListener`), not a JavaScript interface visible to any page. It compiles against
  Android 17 (API 37; AndroidX Core 1.19 requires it) and targets Android 16 (API 36, what Google Play
  requires), minimum Android 8.0. Release signing uses the repository's secrets when present;
  otherwise each build gets its own key and the release notes say that updating then means
  reinstalling. Gradle dependency locking pins the app's dependencies and OSV-Scanner audits the
  lockfile. Android Lint's own classpath is not locked: it is build tooling like the compiler, runs
  only on the build machine and is not in the APK (it carries advisories in Guava, Bouncy Castle,
  HttpClient and Commons Lang that the latest plugin still pins).

* **Version 2.0.0.**
  * *Gaussian's conventions, not the library's defaults.* "Matching Gaussian" can only be checked as
    "the same calculation gives the same numbers", so the Quantum workspace sets up every
    calculation as Gaussian 16 does: CODATA 2010 constants, Cartesian or spherical d functions by
    basis family, Gaussian's own Pople basis sets for K, Ca and Ga–Kr (the Binning–Curtiss 6-31G for
    Ga–Kr, about 2 Eh away from the Basis Set Exchange's), VWN functional III in B3LYP, PBE's printed
    constants, the (99, 590) UltraFine grid, SCF to 10⁻¹⁰ Eh, and Gaussian's frozen cores (FreezeG2,
    FreezeNobleGasCore). 28 total energies that NIST CCCBDB lists for Gaussian calculations are
    reproduced within 2 × 10⁻⁶ to 3 × 10⁻⁵ Eh (largest difference 8.4 × 10⁻⁶ Eh); `docs/QUANTUM.md`
    lists each convention, the agreement measured and the known differences, and a calculation where
    agreement is not established (a Pople basis past Ar that was not identified against Gaussian) says
    so or is refused.
  * *geomeTRIC back, its condition stated.* Transition states, IRC and relaxed scans need an
    optimiser in internal coordinates; PyBerny has none of the three, and writing one would add a
    large untested component. geomeTRIC passes its no-AI-training condition on to whoever
    redistributes the installers, so the README, `pyproject.toml` and the notices state it. Without
    geomeTRIC the whole Quantum workspace reports itself unavailable; removing it again means losing
    the workspace or replacing the optimiser. On 2026-12-10 the owner left the choice to the build,
    which keeps geomeTRIC, with its condition stated, rather than ship an optimiser written for the
    release and tested only by it.
  * *Fonts for Chinese, Japanese and Korean in the PDF report.* Through loop 38 those reports used
    the Adobe CJK fonts that PDF readers supply, which a reader without its Asian font pack replaces
    or leaves blank. On 2026-12-10 the owner left the choice to the build, which embeds IBM Plex Sans
    JP, KR and SC (33 MB on disk; each installer grew by 18.6 to 19.6 MB; each read only when a report
    needs it, and only the glyphs a report uses go into the file). Chinese characters take the
    report language's forms: Chinese in Chinese reports and in the languages without them, Japanese
    in Japanese reports and in Korean ones, as Plex Sans KR has no Chinese characters. CJK text is
    not shaped: ReportLab maps each shaped glyph back to one character, so a reader copying shaped
    text got the Kangxi radical ⼦ (U+2F26) for 子; unshaped, the text copies back as written. Text
    is NFC-normalised before printing, which turns 353 of the 358 compatibility ideographs that no
    font has, and modern Hangul written as separate jamo, into characters the fonts have. What no
    font has even then (five compatibility ideographs, archaic Hangul, a few halfwidth symbols, rare
    characters beyond the Basic Multilingual Plane such as 𫟷 in livermorium's Chinese name, which
    a report never prints) is left to the reader's own CJK font when it is a CJK character within
    the Basic Multilingual Plane, and otherwise prints blank or as an empty box; it is not in the
    text a reader copies.
  * *Other programs' files are data.* Output files are read with cclib, but only through the parsers
    in `READABLE_PROGRAMS`; imported energies are the values the file prints (cclib's conversion
    factors are undone, which otherwise moved them by 7 × 10⁻¹⁰ relative); Gaussian input files are
    written with every setting that decides the numbers, and a title cannot carry `@`, `#`, `!` or
    `\`, which Gaussian reads as file includes, comments or routes.
  * *3D first.* The canvas opens in 3D: atoms are placed by VSEPR in the interface (`build3d.ts`),
    fragments arrive with MMFF94s geometries, distances, angles and dihedrals can be typed exactly,
    and the 2D sketch is derived when it is shown. Force-field relaxation after an edit can no longer
    overwrite a newer edit or change the wrong undo step.
  * *The manual is the repository's documents.* The Manual view bundles the user guide, the
    principles, the quantum reference, the validation report and the architecture at build time, so
    it cannot drift from them and needs no network. Equations are LaTeX in the documents and MathML
    on screen; the HTML is sanitised, and only links within the manual survive.
  * *Messages are codes.* Simulation and quantum warnings, engine errors and progress details travel
    as a code with parameters, which the interface writes in the reader's language with local number
    formats (English text is kept for exports and the assistant). `check-i18n.mjs` and the Python
    tests check that every code is sent with the parameters its messages use and is translated in
    every language. The assistant answers in the interface's language, and its request policy reads
    all 12.

## Assumptions

1. **Auto-update is off.** Updating needs network access, which P3 forbids. A newer installer
   replaces the app.
2. **"Lossless round-trip"** means graph, charges, isotopes, stereo and coordinates survive to each
   format's precision: MOL/SDF/XYZ 1e-4 Å, PDB 1e-3 Å. SMILES and InChI carry no coordinates, so
   for them identity, including stereo, survives.
3. **Ethanol logP.** §8 gives "≈ −0.14" without a tolerance. Wildman–Crippen gives −0.001; the test
   accepts ±0.3. Experiment is −0.31.
4. **Dipole moments** come from B3LYP/def2-SVPD at the property battery's GFN2-xTB geometry for small
   molecules, and from GFN2-xTB beyond the DFT size limit or where PySCF is unavailable.
5. **"Large peptide fails Lipinski"** is tested with deca-alanine (MW 729, 11 donors).
6. **Unknown element values** are null with status `unknown`, never estimated. Values for Z ≥ 100
   and the bulk properties of At and Fr are marked `predicted`.
7. **Windows and macOS installers** are produced by `.github/workflows/release.yml` on GitHub's
   Windows, macOS (Apple silicon and Intel) and Ubuntu 22.04 runners. They are not code-signed (the
   owner chose unsigned installers): Windows shows SmartScreen and macOS asks for confirmation on
   first launch, and the release notes give the steps. The macOS app is ad-hoc signed, which Apple
   silicon requires to run it. Signing can be added later: `signtool` for the Windows files, and
   Tauri's `APPLE_*` variables for macOS signing and notarisation.
8. **The 2 GB Windows installer limit.** Windows Installer and NSIS packages cannot exceed 2 GB and
   the default model alone is 2.5 GB, so Windows bundles Qwen3-1.7B (1.1 GB). It passes the same
   assistant tests as the default model (tools called, MW 46.07 for ethanol, refusal, loopback only).
9. **PySCF on Windows.** Through 1.0.x the Windows installers left PySCF out, on the belief that it
   published no Windows build: there, DFT steps reported themselves unavailable and dipoles came from
   GFN2-xTB. PySCF 2.15.0 has had a Windows wheel since its release, so 2.0.0 puts PySCF, and with it
   DFT and the Quantum workspace, in the Windows installers, and the tests no longer skip DFT there.
   2.0.0's release dry run (loop 39) ran the Python suite in Windows' frozen sidecar: PySCF loads and
   every DFT and quantum test passed there, apart from the calculations that move atoms, which failed
   on a log file Windows could not delete until loop 39 fixed it; the next dry run, with that fix,
   passed every test there. The wheel adds 75 MB (183 MB unpacked) to installers that must stay under
   2 GB (assumption 8): the second dry run's `-setup.exe`, with the CJK report fonts, is 1,651,219,984
   bytes and its MSI 1,655,583,056, about 490 MB under the limit.
10. **The MoleculeForge code is MIT-licensed.**
11. **GPU performance** (60 fps at 5,000 atoms, GPU-accelerated MD and LLM) depends on the user's
    hardware. This machine has no GPU, so measurements here use software rendering and the CPU. On the
    owner's Windows laptop the app chose its integrated graphics for MD (OpenCL) and the assistant
    (Vulkan) by itself.
12. **Sound cues**, which §7.1 lists as optional, are not included.
13. **A web trial is downloaded.** P3 and X3 forbid the application from making network requests;
    a website is itself fetched from the network. MoleculeForge Lite is loaded once from its own
    origin and then requests nothing from anywhere else (the e2e suite fails on any other origin),
    computes on the device, and works offline from its service-worker cache. The Android app holds no
    network permission at all.
14. **The trial's scope** is what WebAssembly and a phone can do with the same results as the
    desktop: validation, repair, descriptors and MMFF94. Features that need native engines or the
    language model (MD, docking, xtb/PM7/DFT, the assistant, PDF reports, InChI/XYZ/PDB import) stay
    in the desktop app, and the trial shows each of them with a link to the download.
15. **The trial's web address** is the repository's GitHub Pages site; the release notes derive it
    from the repository name (a custom domain would replace it there and in the README).
16. **"Match, and ideally surpass, Gaussian"** is taken to mean: for the methods both programs offer,
    the same calculation gives the same numbers, measured against Gaussian's own results; and
    MoleculeForge checks what Gaussian leaves to the user (a frequency job at a geometry that is not a
    stationary point is flagged; limits are stated before Run). The references are the Gaussian
    energies, frequencies and intensities that NIST CCCBDB lists (Release 22, May 2022), at its
    geometries; no Gaussian licence was used. Not offered: QM/MM and ONIOM, periodic systems, NBO
    beyond natural charges, EOM-CCSD, relativistic Hamiltonians beyond effective core potentials.
    Large molecules take longer than in Gaussian (`docs/QUANTUM.md`, *Limits*).
17. **Translations.** The ten new languages were written for this release in each language's
    standard written form, with the terms its chemistry teaching uses (Vietnamese element names follow
    the 2018 general-education programme), and checked mechanically: every key, ICU argument and
    plural category, local number formats, and one translation per term. No native speaker has
    reviewed them (NOT VERIFIED). The manual's chapters are English in every language, with a note in
    the reader's language; a translation in `docs/i18n/<language>/` replaces a chapter
    (`docs/ADDING_A_LOCALE.md`).

## Element data cross-check (§7.5)

`scripts/build_elements.py` compares every element against Periodic-Table-JSON
(`data/elements.crosscheck.json`). All 118 elements and their symbols match; 33 values differ by more
than the tolerance (1 % for masses and ionisation energies, 2 % for temperatures and
electronegativity, 5 % for densities). In every case MoleculeForge keeps mendeleev's value, which
names its source, and shows the status listed.

| Z | Element | Property | MoleculeForge (mendeleev) | Periodic-Table-JSON | Status shown in the app | Note |
|---|---|---|---|---|---|---|
| 5 | B | Density (g/cm³) | 2.34 | 2.08 | measured | Solid β-rhombohedral boron vs the density of the liquid at the melting point. |
| 6 | C | Density (g/cm³) | 2.2 | 1.821 | measured | Different forms of carbon (graphite vs a lower-density form). |
| 6 | C | Boiling point (K) | 4098.15 | 3915 | measured | Carbon sublimes; the sources quote different sublimation temperatures. |
| 28 | Ni | Boiling point (K) | 3186.15 | 3003 | measured | Different compilations of the boiling point. |
| 31 | Ga | Boiling point (K) | 2502.15 | 2673 | measured | Different compilations of the boiling point. |
| 33 | As | Melting point (K) | 1090.15 | 887 | measured | Arsenic sublimes at 1 atm (≈ 887 K); 1090 K is its melting point under pressure (triple point). |
| 39 | Y | Boiling point (K) | 3618.15 | 3203 | measured | Different compilations of the boiling point. |
| 43 | Tc | Atomic mass (u) | 97.0 | 98 | longest-lived isotope | No stable isotope; the sources pick different long-lived isotopes (⁹⁷Tc and ⁹⁸Tc have similar half-lives). |
| 43 | Tc | 1st ionisation energy (kJ/mol) | 686.916 | 702 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 51 | Sb | Boiling point (K) | 1860.15 | 1908 | measured | Different compilations of the boiling point. |
| 59 | Pr | Boiling point (K) | 3793.15 | 3403 | measured | Different compilations of the boiling point. |
| 62 | Sm | Boiling point (K) | 2067.15 | 2173 | measured | Different compilations of the boiling point. |
| 64 | Gd | Boiling point (K) | 3546.15 | 3273 | measured | Different compilations of the boiling point. |
| 65 | Tb | Boiling point (K) | 3503.15 | 3396 | measured | Different compilations of the boiling point. |
| 67 | Ho | Boiling point (K) | 2973.15 | 2873 | measured | Different compilations of the boiling point. |
| 73 | Ta | 1st ionisation energy (kJ/mol) | 728.423 | 761 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 74 | W | Boiling point (K) | 5828.15 | 6203 | measured | Different compilations of the boiling point. |
| 74 | W | 1st ionisation energy (kJ/mol) | 758.764 | 770 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 76 | Os | 1st ionisation energy (kJ/mol) | 814.165 | 840 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 77 | Ir | Boiling point (K) | 4701.15 | 4403 | measured | Different compilations of the boiling point. |
| 77 | Ir | 1st ionisation energy (kJ/mol) | 865.186 | 880 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 79 | Au | Boiling point (K) | 3109.15 | 3243 | measured | Different compilations of the boiling point. |
| 85 | At | Density (g/cm³) | 7.0 | 6.35 | predicted | Prediction; the two sources quote different predictions. |
| 87 | Fr | Electronegativity (Pauling) | 0.7 | 0.79 | predicted | Prediction; the two sources quote different predictions. |
| 87 | Fr | 1st ionisation energy (kJ/mol) | 392.96 | 380 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 88 | Ra | Density (g/cm³) | 5.0 | 5.5 | measured | Different compilations. |
| 88 | Ra | Melting point (K) | 969.15 | 1233 | measured | Different compilations of the melting point. |
| 89 | Ac | Melting point (K) | 1323.15 | 1500 | measured | Different compilations of the melting point. |
| 89 | Ac | 1st ionisation energy (kJ/mol) | 519.114 | 499 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 90 | Th | 1st ionisation energy (kJ/mol) | 608.504 | 587 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 103 | Lr | 1st ionisation energy (kJ/mol) | 478.567 | 470 | measured | Different compilations; mendeleev takes NIST ASD values. |
| 114 | Fl | Density (g/cm³) | 9.928 | 14 | predicted | Prediction; the two sources quote different predictions. |
| 118 | Og | Density (g/cm³) | 7.0 | 4.95 | predicted | Prediction; the two sources quote different predictions. |

## Requirement status

VERIFIED means checked on this build machine (Linux x64, 4 CPU cores, no GPU), by the named test or
measurement. NOT VERIFIED HERE means it cannot be checked on this machine; the reason is given. Rows
that cite *Windows hardware test* were checked by hand by the project owner on their own laptop.
Rows about installers and the frozen sidecar describe 1.0.x, the last version built into installers;
everything else was checked again on 2.0.0's code. 2.0.0's own requests are under *Version 2.0.0
requests*.

### §13 deliverables

| Item | Status | Evidence |
|---|---|---|
| D1 Source repository matching §4.4 | VERIFIED | layout as §4.4, with the documented `compute/mfcompute` package |
| D2 Installers | Linux `.deb` and AppImage: VERIFIED. Android `.apk`/`.aab`: built and signed here and on GitHub, and run on GitHub's Android 15 emulator, VERIFIED. Windows `.msi`/`.exe` and macOS `.dmg` (Apple silicon and Intel): built on GitHub's runners, with the sidecar they contain tested on each platform, VERIFIED. Windows `-setup.exe` installed, launched and used on the owner's laptop: VERIFIED (*Windows hardware test*). Installing and launching the `.dmg` files: NOT VERIFIED. 2.0.0's installers: built on GitHub's runners for every desktop platform, with the sidecar they contain tested on each, all four passing (the dry run on `9b160b0`, with loop 39's fixes): VERIFIED; the same for the code after loops 40 to 42: NOT VERIFIED | Both Linux installers were built, installed or run, and launched under Xvfb (cold start and socket audit below). The Android packages were built, signed, linted and inspected here, and `.github/workflows/android.yml` ran them on an emulator (see *Web trial and Android app*). `.github/workflows/release.yml` built the Windows and macOS installers on GitHub's runners without publishing them (loop 24), then published every installer in v1.0.0 (see *Releases*): the MSI (1.56 GB) and the NSIS installer (1.50 GB) are under Windows' 2 GB limit, and the `.dmg` files (2.8 GB for Apple silicon, 2.9 GB for Intel) are published in two parts. Before packaging, each platform's frozen sidecar passed the Python suite and the assistant tests on that platform. They are unsigned (the macOS app is signed ad hoc). The owner installed the Windows `-setup.exe` on their laptop and passed every step of a hand test, although installing took about 15 minutes (see *Windows hardware test*), and the next release's installs about four times as fast on GitHub's runners (see *Installer timing*); nobody has yet installed and launched the macOS `.dmg` files. 2.0.0's dry run (loop 39) built every desktop installer with the one pinned Python 3.12.16: the MSI and the NSIS installer at 1.6 GB each (1,636,135,084 and 1,631,761,493 bytes, about 510 MB under the 2 GB limit), the `.dmg` files at 2.8 GB (Apple silicon) and 2.9 GB (Intel), the `.deb` at 3.0 GB and the AppImage at 2.7 GB, all but Windows' in two parts. The dry run with loop 39's fixes (`9b160b0`, run [48595606405](https://github.com/moleculeforge/MoleculeForge/actions/runs/48595606405)), which adds the Chinese, Japanese and Korean report fonts (33 MB on disk), built each installer 18.6 to 19.6 MB larger: the MSI 1,655,583,056 bytes and the NSIS installer 1,651,219,984 (about 490 MB under the limit), the `.dmg` files 2,815,056,465 (Apple silicon) and 2,882,400,345 bytes (Intel), the `.deb` 2,985,744,474 and the AppImage 2,760,686,072, and every platform passed its tests (counts under D5) |
| D3 Engines, data and model bundled | VERIFIED (Linux) | a 3.27 GB payload (frozen sidecar, xtb, MOPAC, Vina, llama-server, data, licences and the 2.5 GB model) inside both installers; the installed app runs with no network |
| D4 Docs | VERIFIED | README, CHANGELOG.md, docs/USER_GUIDE.md, docs/PRINCIPLES.md (how the system and its science work), docs/QUANTUM.md, docs/ARCHITECTURE.md, docs/ADDING_A_LOCALE.md, this file; from 2.0.0 the app's Manual view shows the documents in `docs/` |
| D5 Green test suite | VERIFIED: 2.0.0 from source on Linux; 1.0.x inside its installers; 2.0.0 inside its installers on all four platforms as of `9b160b0`; the code after loops 40 to 42 inside its installers: NOT VERIFIED | 2.0.0 from source on Linux: 1,125 Python unit tests, 96 §8 chemistry-validation tests (94 pass; the GFN2-xTB dipole fallback, which runs only where PySCF is missing, is skipped twice) and 62 IPC integration tests (56 pass; the 6 that need the assistant's model or its server fail here, where neither is downloaded; CI downloads both); 938 Vitest (280 UI, 658 MoleculeForge Lite); 11 Rust; 18 Playwright on the desktop app (journey, drag-and-drop, periodic table, library sorting, the 3D builder, the Quantum workspace, the manual, axe in three theme/locale combinations with and without a molecule, four performance tests; 17 pass here, the journey's assistant step needing the model) and 38 on the web trial (journey, names, library persistence, link previews, offline use, licences, periodic table, framing, axe in two combinations, every view in each of the 12 languages at laptop and phone size, touch drawing and layout); ruff, mypy --strict, tsc --strict, ESLint, clippy and the i18n gate clean; Android Lint and OSV-Scanner (four lockfiles) run in CI. 1.0.x inside its installers: 878 Python tests (unit, IPC integration, §8 chemistry validation) against the frozen sidecar on all four desktop platforms (loops 24 and 25), and 4 slow assistant tests (tool use, refusal, cancellation, and the model server's key kept off its command line) with each platform's bundled model. 2.0.0 inside its installers, in its release dry run on `ec7d8dc` (loop 39): 1,195 Python tests on Linux and 1,194 on each Mac, and the 4 assistant tests on each, all passing; Windows failed 8 Python tests and 1 assistant test, fixed in loop 39. With those fixes, on `9b160b0` (run [48595606405](https://github.com/moleculeforge/MoleculeForge/actions/runs/48595606405)): 1,249 Python tests on Linux, 1,248 on each Mac and 1,247 on Windows, and the 4 assistant tests on each, all passing; skipped there: the three tests that read the CJK report's text back with Poppler's `pdftotext`, which the runners lack, the two of the GFN2-xTB dipole fallback, the test that reads `/proc` (Linux only) and, on Windows, the test of the data folders' owner-only permissions. The code after loops 40 to 42 inside its installers: NOT VERIFIED |
| D6 Validation report | VERIFIED | docs/VALIDATION_REPORT.md, generated by `scripts/validation_report.py` (two fresh-process runs); regenerated with 2.0.0's sidecar, adding 28 total energies compared with Gaussian 16 |
| D7 Licences | VERIFIED | `LICENSES/`: 663 components on Linux, each with its licence text, including the libraries inside the Python wheels (`LICENSES/bundled/`) and inside the Python interpreter (`LICENSES/interpreter/`); GPL/LGPL handling described above; `LICENSES/lite/THIRD_PARTY_LICENSES.txt` ships inside the web trial and the APK |

### Web trial and Android app (MoleculeForge Lite)

| Item | Status | Evidence |
|---|---|---|
| Same results as the desktop engine | VERIFIED | 625 parity tests against the sidecar's own outputs (438 validation cases and the 187 library molecules), plus 33 smoke and JSON-RPC server tests; the two documented differences are under Decisions |
| Web trial: journey, library persistence, periodic table, About and licences | VERIFIED | `tests/e2e-lite/lite.spec.ts` on the production build, served under a sub-path as GitHub Pages serves it |
| Phones: touch drawing, pinch zoom, inspector sheet, every view within the screen width | VERIFIED | `tests/e2e-lite/phone.spec.ts` (Pixel 7 emulation, real touch events) |
| Installable and offline after the first visit | VERIFIED | manifest with a maskable icon; the offline test reloads with the network off, then draws and runs properties |
| No request to any other origin | VERIFIED | the Lite e2e journeys fail on any request to another origin |
| Accessibility | VERIFIED | axe (WCAG 2 A/AA) on every view at desktop size (light/English, dark/Thai, each also with a molecule loaded) and at phone size, and on every view in each of the 12 languages at laptop and phone size with a molecule loaded (`languages.spec.ts`, `phone.spec.ts`): no serious or critical findings |
| Desktop app unaffected | VERIFIED | the desktop bundle contains no `.wasm` or worker; the UI, Python and desktop e2e suites pass (counts under D5) |
| Android APK and AAB: build, signature, lint | VERIFIED | built here (release APK 5.5 MB, AAB 5.6 MB); signature checked with `apksigner`; Android Lint with warnings as errors: clean (its two checks for newer versions are informational since loop 27) |
| Android: no network permission | VERIFIED | `aapt2 dump badging`: no INTERNET permission (only AndroidX's signature-level `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`) |
| Android: runs on a device | VERIFIED (GitHub's Android 15 emulator) | `.github/workflows/android.yml` on the published repository: the instrumented test starts the app, which holds no network permission; the WebAssembly engine starts in its worker and a template is drawn and validated (C6H6); the release build is then installed and launched. Physical phones have not been tried. Checked here too: the asset loader serves `.js`/`.mjs` as `text/javascript` and `.wasm` as `application/wasm` (androidx.webkit 1.18.0's MIME table) |
| Web trial published | VERIFIED | https://moleculeforge.github.io (short address) → https://moleculeforge.github.io/MoleculeForge/ since 2026-12-04, when the repository moved to the `moleculeforge` organization. All three addresses, including the lower-case one, were opened in Chromium: each reached the trial with the engine ready, nothing was requested from any other site, the download link named `moleculeforge/MoleculeForge`, and the canonical link and preview image used the new address. Before that the trial was at https://thanaphatmawin2010-cloud.github.io/MoleculeForge/, deployed by `.github/workflows/pages.yml` once its tests passed on GitHub. Opened there in Chromium at desktop and phone size: the engine was ready in 2.0 s and 1.3 s, about 4.3 MB was transferred (GitHub compresses the files, the engine included), and nothing was requested from any other site |
| Shared links and short address | VERIFIED | A Pages build (`MF_SITE_URL` set from the repository) carries Open Graph tags, a canonical link and the icon's absolute address. Other builds carry no canonical link or image. `tests/e2e-lite/lite.spec.ts` checked both builds here, and an invalid address stops the build. `org-site/` forwards `https://moleculeforge.github.io` and its lower-case path to the trial without scripts (`tests/unit/ui/org-site.test.ts`) |
| Licences | VERIFIED | `LICENSES/lite/THIRD_PARTY_LICENSES.txt` ships in the web build and the APK; an e2e test checks that RDKit's notice is shown |
| Dependency audit | VERIFIED | OSV-Scanner over `uv.lock`, `pnpm-lock.yaml`, `Cargo.lock` and `android/app/gradle.lockfile`: no issues |

### §7 features (acceptance criteria)

| Feature | Status | Evidence |
|---|---|---|
| 7.1 UI: water built from blank within ~60 s | VERIFIED | e2e journey (draws water, validates, repairs, simulates, saves, switches language, asks the assistant); onboarding guide in the app |
| 7.1 Design tokens; no unstyled components | VERIFIED | `ui/src/design-system`; token contrast tests (Vitest) |
| 7.1 a11y (AA contrast, keyboard, labels) | VERIFIED | axe (WCAG 2 A/AA) on the five desktop views plus element detail, command palette and assistant, in light, dark and Thai, and again with a molecule loaded; on the quantum results; in the web trial also on the manual and on every view in each of the 12 languages: no serious or critical findings |
| 7.1 ~60 fps interaction | VERIFIED for 2D and panels; 3D see §10 | drawing 50 atoms: longest main-thread task 52–64 ms across runs; median frame 16.7 ms while a simulation runs |
| 7.2 Canvas: all elements and bond types, undo/redo, measure, 2D/3D sync | VERIFIED | Vitest graph and measurement tests (distance, angle, signed dihedral); e2e journey; drag-and-drop test (the 3D view follows the sketch, and undo) |
| 7.2 Lossless round-trip MOL/SDF/SMILES/XYZ/PDB | VERIFIED | `tests/integration/compute/test_formats_and_library.py` (assumption 2 defines lossless) |
| 7.2 50-atom molecule without lag | VERIFIED | e2e: 49 bond edits in 9.5–10.1 s (including the test driver's pointer moves), longest main-thread task 52–64 ms |
| 7.3 Live validation messages, reason codes, fix log, < 100 ms | VERIFIED | unit and integration tests (exact messages, codes, the `{before, reason, fix, after}` fix log); latency test < 100 ms |
| 7.4 One-click repair: progress, cancel, no clash < 0.7 Å, ±10 % geometry, report PDF/Markdown, idempotent | VERIFIED | chemistry-validation tests (§8 geometry within ±0.03 Å and ±2°); progress and cancellation tests (the DFT worker is terminated); report export test, including non-Latin names; "already optimal" idempotency test; no-clash test over the library |
| 7.5 Periodic table: 118 elements, all fields with units, detail, heatmap, search, trends, localised | VERIFIED | element unit tests; cross-check above; e2e periodic-table test (search, detail, heat map, trends); axe scans in English and Thai |
| 7.6 ≥ 100 prebuilt molecules, validated with zero corrections, insertable as fragments | VERIFIED | 187 molecules; `test_prebuilt_library.py` (each validates with zero corrections, no atoms closer than 0.7 Å); fragment insertion by button and by drag-and-drop |
| 7.7 Storage: auto-category, InChIKey duplicates, periodic-style grid, tags, search, sort, favourites, persistence, import/export | VERIFIED | library integration tests (duplicate detection, full-text search over names, formulas, SMILES and tags, sorting, favourites, export, persistence across an engine restart); e2e save and sort |
| 7.8 Simulation: offline, full property set with units and methods, progress and cancel, cache, export | VERIFIED | integration tests (units and methods, progress, cancellation, cache by InChIKey and method); Vitest CSV/JSON export tests; validation report |
| 7.8 GPU used automatically when present | VERIFIED on the owner's laptop (AMD integrated graphics); NOT VERIFIED HERE | no GPU on this machine; `system.capabilities` detects OpenMM CUDA/OpenCL and llama.cpp Vulkan back-ends and selects them. On the owner's Windows laptop (AMD Radeon integrated graphics) the Hardware panel showed *MD: OpenCL · AI: GPU* with no setting changed, and dynamics and the assistant both ran (*Windows hardware test*). NVIDIA (CUDA) and Apple GPUs have not been tried |
| 7.8 Several thousand atoms without crashing | VERIFIED | 5,001-atom structure loaded, validated and rendered (e2e) |
| 7.9 Runtime language switch, zero untranslated strings, ICU plurals, RTL | VERIFIED | i18n gate (1,421 keys × 12 locales, every ICU argument and CLDR plural category); Vitest ICU and RTL tests; e2e switch to Thai (desktop and web trial); every view in each of the 12 languages (web trial, laptop and phone size) |
| 7.10 Local assistant calls the real tools, never invents numbers, refuses unsafe requests, offline | VERIFIED | slow integration tests with both bundled models (Qwen3-4B-Instruct-2507 and Qwen3-1.7B): tools called, MW 46.07 for ethanol, refusal, loopback sockets only; a streaming answer cancelled with `ai.cancel`; e2e journey in Thai |
| 7.10 GPU-accelerated when available | NOT VERIFIED HERE | no GPU; llama.cpp is built with the Vulkan back-end and offloads automatically when a device is reported. The owner's laptop used its integrated graphics for MD and the assistant (7.8), but nobody has compared that with its CPU; the assistant's two timed answers took 48.4 s and 26.9 s |

### §10 budgets (measured here, no GPU, unless a row says otherwise)

| Budget | Result | Status |
|---|---|---|
| Cold start < 5 s to interactive | `.deb` 1.33–1.92 s (the slowest is the first launch after installation, with a cold disk cache), AppImage 1.88–1.98 s; three launches each of the final build under Xvfb, measured by the shell from start-up until the UI's first request after the engine is ready. Windows, v1.0.0 on the owner's laptop, timed by hand: under 1 s until the window appeared and under 1 s until *Starting the compute engine…* cleared, on the first and the second launch (*Windows hardware test*) | VERIFIED |
| 3D ~60 fps up to ~5,000 atoms | 501 atoms: 15–20 fps; 5,001 atoms: 4 fps (software rendering, median frame while orbiting) | NOT VERIFIED HERE: needs a GPU. The renderer draws atoms and bonds as two instanced meshes with level of detail |
| Bond validation < 100 ms | median 2.3 ms (aspirin, 21 atoms) to 4.7 ms (cholesterol, 74 atoms), JSON-RPC round trip included; 5,001 atoms: 0.5 s | VERIFIED |
| Small-molecule MMFF minimisation < 2 s | 0.02–0.10 s from randomly distorted geometries (aspirin, caffeine, cholesterol) | VERIFIED |
| UI never blocks | median frame 16.7 ms while a Standard property job ran; worst frame 17–67 ms across runs (67 ms when other test processes shared the CPU); all computation runs in the sidecar | VERIFIED |
| Security hardening | four granted commands, strict CSP, method allowlist, pydantic validation of every request, DOMPurify, size limits on opened files, loopback-only model server with a random key | VERIFIED (tests in `test_protocol_and_security.py` and the Rust unit tests) |
| OSV-Scanner | no unjustified advisories | VERIFIED |
| Offline (no non-loopback sockets) | sidecar test, assistant tests, and the whole installed-app process tree | VERIFIED |

### Version 2.0.0 requests

The owner's requests for 2.0.0, taken in the agreed order (calculations, builder, manual, languages,
then an audit of everything). They were checked here, from source, on Linux. 2.0.0 has not been built
into installers: its release dry run, which runs the Python suite inside each platform's frozen
sidecar, follows the merge of 1.0.1.

| Request | Status | Evidence |
|---|---|---|
| 1. Calculations as precise and reliable as Gaussian and GaussView, ideally more so (assumption 16) | VERIFIED on Linux for every method offered; Windows and macOS NOT VERIFIED until the dry run | `tests/chem-validation/test_gaussian_parity.py`: the 28 total energies NIST CCCBDB lists for Gaussian 16 (HF, MP2, CISD, CCSD(T), LSDA, BLYP, PBE, PBE0, B3LYP, B3PW91, mPW1PW91, B1B95, TPSSh, B97-D3, ωB97X-D, M06-2X and B2PLYP, with Pople, Dunning and Binning–Curtiss basis sets; molecules of H, B, C, O, F, Cl, K, Ca, Ga, As, Br and Kr) are reproduced within tolerance, the largest difference 8.4 × 10⁻⁶ Eh, and frozen cores are chosen as Gaussian chooses them. `tests/integration/compute/test_quantum.py`: water's vibrational spectra match Gaussian's, an optimisation reaches Gaussian's minimum, D3 dispersion comes from the bundled tables, Gaussian input is exported, and an impossible spin state, an unknown method, a structure without 3D coordinates, overlapping atoms and a structure over 500 atoms are refused with the reason. `test_qc_import.py` reads a Gaussian 16 log as printed; `test_qc_notes.py` flags frequencies away from a stationary point, which Gaussian leaves to the user; `test_qc_limits.py` tries every choice and both ends of every range of the set-up against the engine. Desktop e2e: optimise water with frequencies, then read energies, vibrations and orbitals; a structure over the limit is stopped before Run. GaussView's part: the set-up shows the equivalent Gaussian route and exports `.gjf`, Gaussian output files can be read in, and results show orbital, density and electrostatic-potential surfaces, spectra with Gaussian's line shapes and animated vibrations. Not offered, as `docs/QUANTUM.md` states: QM/MM and ONIOM, periodic systems, NBO beyond natural charges, EOM-CCSD and relativistic Hamiltonians beyond effective core potentials; large molecules take longer than in Gaussian |
| 2. Interface languages, written as each language's speakers write it | 12 languages VERIFIED mechanically; review by native speakers NOT VERIFIED (assumption 17) | English, Thai, Simplified Chinese, Japanese, Korean, Spanish, French, German, Brazilian Portuguese, Russian, Vietnamese and Indonesian. The i18n gate checks 1,421 keys in each, every ICU argument and CLDR plural category, the parameters of every engine code and one translation per term; Vitest covers plural forms, local number formats, noun agreement, element names inside sentences, CJK sentence joining, browser-language matching and catalogues loading on demand; the Python tests check that every warning, error and progress code is translated in every language it is sent to; the PDF report prints every language with its fonts embedded (IBM Plex Sans, Thai, JP, KR and SC; Chinese and Japanese lines never start with closing punctuation; the text copies back as written); the assistant's request policy reads all 12, and the assistant is told to answer, and declines, in the interface's language (`test_assistant_hardening.py`; its answers in each language need the model, which is not on this machine: NOT VERIFIED). `tests/e2e-lite/languages.spec.ts` and `phone.spec.ts` open every view in each language at laptop and phone size: no label is cut off, nothing scrolls sideways, no message key is shown in place of text, and axe finds nothing serious. The manual's chapters are in English, with a note in the reader's language |
| 3. A 3D-first molecule builder | VERIFIED | The canvas opens in 3D: atoms are placed by VSEPR where they are clicked, 60 fragments with MMFF94s geometries attach through a chosen atom, a move tool, exact distances, angles and dihedrals, point groups up to I<sub>h</sub> and symmetrisation; the 2D sketch follows. Vitest `build3d.test.ts` (80 tests, 24 of them seeded random build sequences); `test_symmetry.py` (every point group, exactly and under noise, molecules relaxed by a force field and molecules built in the app); desktop e2e `builder3d.spec.ts`: place, grow, attach, move, set a bond length, then see it in 2D; the palette's search and attachment atom; the point group kept up to date while building, and Symmetrise |
| 4. A manual with the system's principles | VERIFIED | The Manual view (Ctrl+6, F1 and a help button on each screen) holds the user guide, `docs/PRINCIPLES.md` (how the system works and the science behind each result), the quantum-chemistry reference, the validation report and the architecture, with equations, search and links between chapters; it needs no network. Vitest `manual.test.ts` (23 tests: every link, anchor and equation in the five documents, the sanitiser, search); desktop e2e `manual.spec.ts`: contents, equations, search, links and context help, and an untranslated chapter shown in English with a note; axe on the manual with equations, tables and search results (web trial) |
| 5. Bugs, flaws and vulnerabilities found and fixed | VERIFIED as far as the loops reach | self-audit loops 28–42 below: among them code execution through a crafted output file (cclib's Psi3 parser), a hazardous-request filter that knew two of the 12 languages, a web minimiser that returned its input, Markdown reports that loaded images named in a file, licence texts missing since 1.0.0, a contrast failure since 1.0.0, macOS and Windows installers whose Python lacked the security fixes of 3.12.11 and later, quantum optimisations that always failed on Windows, an assistant that gave ethane's values for ethanol, molecule names from files that reached the assistant past its request policy, a first-run guide that those upgrading from 1.0.x would never see, and quantum calculations that ran on, on every core, after the app had quit |
| 6. Version 2.0.0 | VERIFIED; installers built and tested on every platform by a dry run (`9b160b0`); the code after loops 40 to 42 in installers: NOT VERIFIED | the ten files `scripts/release_guard.py` reads state 2.0.0 (`test_release_guard.py`); `CHANGELOG.md` has its entry, which the release page shows (`test_release_assets.py`); the suites under D5 pass |

## Self-audit loops (§12)

Each loop is BUILD → TEST → SELF-AUDIT → FIX. A self-audit re-reads the specification section by
section against the running application, the test results and the licences.

| Loop | Found | Fixed by |
|---|---|---|
| 1. Core build and first full test pass | fix messages numbered atoms from 0; `job.cancel` cancelled itself; the shared server handle was empty under `python -m`; H₂ got a NaN 2D layout; the view switch stalled in an exit animation; a library race created duplicate columns; engine errors surfaced as "validation: Required"; stale formula in the inspector; saved layouts reopened mirrored; adamantane drawn with wedges | 1-based numbering in fix logs; separate ids for control requests; `runtime.py`; layout fallbacks; enter-only transitions; a locked library singleton; error-first response parsing; result tagging; RDKit-orientation saves; stereogenic-centre check |
| 2. Packaging and the installed app | blank window in the installed app (zod vs `freezePrototype`); GFN2-xTB water at 107.2° (§8 gate ±2°); failed engine results cached; `ink-3` contrast 4.43:1; 20 dependency advisories; RTL mirrored numbers and the periodic table; 133 mypy errors | `freezePrototype` off plus a boot guard and error boundary; B3LYP tier for one-heavy-atom hydrides; no caching after an engine failure; darker token; upgrades and documented exceptions; `.ltr-run` isolation; typed code |
| 3. Licence and compliance audit | root `package.json` said Apache-2.0; three unused UI dependencies; Meeko (LGPL) compiled into the archive; OpenBLAS, LAPACK, GCC runtime and libquadmath shipped without licence texts; geomeTRIC's non-AI clause; CI did not run mypy; README build commands pointed at a missing CLI | MIT everywhere; dependencies removed; Meeko as plain source; per-package conda licences and SPDX texts; PyBerny; mypy in CI; corrected commands |
| 4. Feature audit against §7 acceptance criteria | no drag-and-drop fragment insertion; no way to load a larger model; simulation warnings shown in English to Thai users; Windows installers cannot hold the 2.5 GB model and PySCF has no Windows build; answer verification re-asked the model without tools (a small model could not recover); the OpenMM–RDKit parity test cited in a docstring did not exist, and writing it exposed rounded MMFF constants | drag-and-drop; Assistant > Language model with dialog-pinned paths; coded, translated warnings; Windows bundles Qwen3-1.7B and reports DFT unavailable; verification requires a tool call; exact constants and the test |
| 5. End-to-end, accessibility and performance | Playwright browser and bridge used different tokens; Tauri's AppImage step failed on the payload; live physics re-relaxed loaded files and overwrote repair geometry, and kept a 5,001-atom file busy for minutes; 3D at 1.1 fps for 5,001 atoms without a GPU; invalid ARIA grids and small-text contrast just under AA; unlabelled atoms had no DOM geometry; no test that prebuilt molecules validate unchanged or that the periodic table's search, heat map and trends work | worker-shared token; `scripts/build_appimage.py`; live-physics scope; level of detail and software-rendering path; toggle-button groups and darker tokens; atom footprints; new library, periodic-table and performance tests |
| 6. Status-table audit (every claim must cite a test or measurement) | no test that prebuilt molecules validate unchanged or have no clashes; none for the periodic table's search, heat map and trends; the validation report labelled kept MMFF94s geometries as B3LYP and printed MOPAC's version as "ersion" (the capability probe's regex, also visible in the app) | `test_prebuilt_library.py`; periodic-table e2e test; accurate labels; fixed version pattern with a test |
| 7. Full audit after rebuilding the installers | all suites green; ARCHITECTURE.md out of date in eight places (live-physics scope, parity figure, answer verification, model choice, Windows model, coded warnings, level of detail, AppImage step); a user-guide label | documentation updated |
| 8. Full audit (documents re-read; every status claim traced to its test) | the log called the library's water geometry MMFF94 (it is MMFF94s); no tests behind six claims (measurement maths, persistence across a restart, CSV/JSON export, the `{before, reason, fix, after}` fix log, result caching, cancelling a repair); Thai molecule names lost their vowel marks in export file names and their whole name in repair-report file names | wording; the six tests (export moved into a testable module); file-name stems keep Unicode letters, marks and digits, with tests |
| 9. Full audit (all suites re-run; documents re-read) | the README's test table lacked ruff/mypy and the installed-app launch check, and its scripts list the AppImage and launch-check scripts; the tests that engine codes are translated covered only `en` and `th`, so a newly added language would have passed unchecked | README completed; the tests now cover every locale folder, and docs/ADDING_A_LOCALE.md says so |
| 10. Full audit (specification §4 and §6 traced field by field; installers rebuilt and relaunched; all suites re-run) | every §4.3 method and §6 field present, but the prebuilt molecules' `meta.created` held the catalogue version ("2026.11.1") instead of an ISO 8601 time (§6.1) | catalogue release timestamp in ISO 8601; library rewritten; test |
| 11. Full audit (§7, §9 and §10 re-read clause by clause) | no integration test called `ai.cancel` (§9.2 asks for every §4.3 method); nothing asserted 2D↔3D sync; the 3D view's accessible name gave benzene as "C6" (no implicit hydrogens, and stale after edits); the library could not be sorted (§7.7); the optional sound cues were not recorded as omitted | cancellation tests (a streaming answer stops within seconds); 2D↔3D assertion; the canvas passes the live formula to the 3D view; sort by name, recency or molecular weight (sidecar enum, UI control, en/th, tests); assumption 12 |
| 12. Full audit (installers rebuilt from the final code and launched; every suite and gate re-run; hygiene greps; production bundle checked for development code; documents re-read) | none: 752 + 3 Python, 54 Vitest, 4 Rust and 11 Playwright tests pass; ruff, mypy --strict, tsc, ESLint, clippy, the i18n gate and OSV-Scanner clean; no TODOs, commented-out code, console logging or runtime network code; the production bundle contains no development-bridge code and its CSP allows only the IPC origin | (counts and measured ranges in this log updated) |
| 13. Full audit (repository state, code drift since the installer build, document links, this log's figures) | no code changed after the installers were built and every link resolves, but the §7.9 row still gave 770 translation keys (775 since loop 11) | figure corrected |
| 14. Full audit (every figure in the documents recomputed from its source: translation keys, licences, library size, payload, discrepancies, test counts, versions, granted commands; quick gates and OSV re-run) | none | |
| 15. Full audit (both installed builds relaunched with the socket audit; figures recomputed; gates re-run; no code changed since the installers were built) | none | |
| 16. Cross-platform pre-flight (before the first Windows and macOS build: every package, binary and runner checked against what is actually published for each platform) | the release workflow named retired macOS runners (macos-13, macos-14) and used the `runner` context where GitHub does not allow it; PySCF 2.15.1 has no Apple-silicon wheel and RDKit no Intel-Mac wheel after 2025.09.3; conda-forge picks Intel MKL on Windows (about 700 MB per engine, past the 2 GB installer limit); upstream llama.cpp does not test its CPU variants with MSVC, and MSVC-built binaries need the Visual C++ runtime; macOS llama.cpp libraries would have pointed at the build directory; Ubuntu 22.04's Vulkan headers are too old for llama.cpp; numpy, SciPy and Vina need macOS 14 while the app declared 11; Windows would decode the sidecar's input with the ANSI code page (a Thai molecule name got no reply); `pnpm` and the CPython licence path were not found on Windows; GitHub release files must be under 2 GiB | macos-15 and macos-15-intel runners and step-level contexts; PySCF 2.15.0 and an Intel-Mac RDKit pin (752 fast tests pass with each); OpenBLAS pinned; clang and Ninja on Windows and the redistributable runtime next to llama-server; `@loader_path` rpaths; the LunarG Vulkan SDK; macOS 14 minimum checked by `scripts/macos_min_version.py`; UTF-8 input; `shutil.which` and a Windows licence path; `scripts/release_assets.py` (parts, notes, checksums). The validation report was regenerated with PySCF 2.15.0: every value is unchanged |
| 17. MoleculeForge Lite engine (the sidecar's pipelines ported to the browser; every result compared with the sidecar's own on 438 validation cases and 187 molecules) | formulas ordered alphabetically where the desktop puts H after C; JavaScript rounding where Python rounds half to even; hydrogen removal dropped isotopic hydrogens and H₂; QED counted rotatable bonds on the hydrogen-bearing molecule; aromatic chains accepted, and H²⁺ rejected, unlike the desktop; Kekulé problems missed next to valence errors; MinimalLib's `get_kekule_form` corrupted the WebAssembly heap; L-alanine came out as R after 3D embedding; a library save freed its RDKit molecule while still using it; the desktop filed user-saved methanol and ethane under "inorganic" | the desktop's formula order; exact half-even rounding; RDKit's RemoveHs parameters; QED on the stripped molecule; RDKit's valence rules ported line by line; a SMILES-based Kekulé check with dummy atoms and heap-trap recovery; the stereo hand-over fixed (no second y-flip); all RDKit work before the first await; categories count hydrogens drawn as atoms (desktop fix and test) |
| 18. Web trial, phone layout, offline use and Android (built, then run at desktop and phone size, offline, on the APK and through Lint and OSV-Scanner) | the i18n gate read the engine's method names as translation keys; on a phone the inspector squeezed the canvas to a sliver and the page zoomed out to 626 px; Simulate results 465 px wide on a 412 px screen; family chips at 4.09:1 contrast; the installed trial failed offline (cached module scripts did not match requests carrying `Origin`); OpenChemLib's tables bundled twice; AndroidX Core 1.19 needs the Android 17 SDK; Lint: no handling of a crashed renderer, no backup rules before Android 12, no themed icon; OSV advisories in Android Lint's own classpath; RDKit.js shipped without RDKit's copyright notice | the gate skips `src/lite` like `src/ipc`; the phone layout (tab bar, single pane, bottom sheet); a constrained results column and wrapping panel headers; full-strength text; `ignoreVary` in the service worker; OpenChemLib's own loader; compile SDK 37, target 36; renderer recovery, backup rules and a monochrome icon; the lockfile scoped to what the app and its tests use; RDKit's `license.txt` from the release tag |
| 19. Full audit after the web trial and Android app (every suite re-run on the final code: Python fast and slow, Vitest, Rust, desktop and web-trial Playwright, Android Lint and builds, OSV-Scanner; documents re-read; figures recomputed) | the test requiring the locales' simulation warnings to match the sidecar's codes exactly failed on the Lite-only `liteEngines` code; a desktop development server scanned the built web trial for dependencies and logged an unresolved import; the Android instrumented test used WebDriver's visible text and click, which the phone layout defeats (a screen-reader-only label, a toolbar scrolled sideways); this log counted all Lite tests as parity tests; the README's keystore commands used a Linux-only `base64` flag | the test reads both engines' codes and checks their parameters; dependency scanning limited to `index.html`; the Android test reads `textContent` and clicks through the DOM; precise counts; portable commands |
| 20. Full audit after loop 19's fixes (re-run on the final code: 766 + 3 Python, 698 Vitest, 11 + 10 Playwright, ruff, mypy, tsc, ESLint and the i18n gate; the 4 Rust tests, clippy and the Android Lint and builds had run after the last change to their code; documents re-read; every relative link checked) | tests: none. Documents: the user guide gave the trial's first download as a size that depends on the host's compression; a SMILES in this log (`F[C@](Cl)(Br)I`) rendered as a Markdown link | wording without the unverified figure; code formatting |
| 21. Audit with no code changed since loop 20 (ruff, mypy, tsc, ESLint, the i18n gate and OSV-Scanner re-run; every figure in the documents recomputed from its source: translation keys, licences, library size, parity cases, package sizes; links re-checked) | none | |
| 22. Reproducibility audit (every generated file regenerated: the Lite engine's RDKit tables, the parity fixtures, the app icons, `LICENSES/` and the Android lockfile; the repository compared afterwards) | none: every file came out identical | |
| 23. First runs on GitHub (every workflow on the published repository; the website deployed and opened live; failures read through check-run annotations, the only part of a run this session can read) | every job that installs the UI stopped at setup: the workflows and `package.json` both named a pnpm version, which `pnpm/action-setup` refuses; on the Android emulator the app's window never received input focus, so the Espresso-Web test failed before checking anything (the device log showed no crash and no page error); a failed Android job reported only a generic exit code; WebView warned that it was destroyed while still attached | pnpm's version taken from `package.json` only; the test drives the page through the WebView's own `evaluateJavascript` and the emulator is woken, unlocked and kept on first; failures now report their test messages and device log as annotations (`scripts/android_ci_report.py`); the WebView is detached before it is destroyed. On GitHub after the fixes: UI, web-trial, shell, compute (all engines built, 766 + 3 Python tests, validation report), dependency audit, website deployment and the Android emulator test passed |
| 24. Release dry runs (`.github/workflows/release.yml` run on the branch without publishing, for Windows, macOS on Apple silicon and Intel, and Linux; every failed step's log and each platform's test results read; a diagnostic workflow on GitHub's Macs where a log was not enough) | Windows: llama.cpp's Vulkan back-end found no SPIRV-Headers in the 1.4.309.0 Windows SDK (its CMake package sits outside the folders `find_package` searches), and CMake built the Vulkan shader generator with MinGW gcc, whose binary does not run (0xC0000139). Intel Macs: OpenMM 8.6.1's macOS wheel is tagged universal2 but its libraries are arm64 only, so no tests ran. Apple-silicon virtual machines list an OpenCL device that cannot open a context, so MD failed there. The repair-cancellation test never recognised the packaged sidecar's DFT worker. Apple silicon: conda-forge's xtb and tblite link Apple's Accelerate, whose legacy BLAS interface returns single-precision results as double (the f2c convention), so xtb's optimiser failed on drug-sized molecules; after relinking, the next fetch found the prefix changed and installed it again. Windows: xtb writes its command line into `xtbout.json` unescaped, so the backslashes in the path lost every xtb result; a read waiting on the synchronous request pipe held every other use of it, so a job whose library started up on a worker thread, or a capability probe whose engine inherited the pipe, waited for the next request (600 s in the tests); the test harness decoded the sidecar's UTF-8 in the ANSI code page; the dipole test demanded B3LYP where PySCF is not published | the Vulkan SDK 1.4.357.0 that llama.cpp's own Windows builds use, pinned by SHA-256, and the generator built with llama.cpp's clang toolchain; OpenMM 8.6.0 on Intel Macs, with licence texts fetched at the installed version's tag; OpenMM on the fastest platform that opens a Context, falling back to Reference; the worker found by `--multiprocessing-fork`, and the test skipped without PySCF; `fetch_engines.py` relinks those libraries to the OpenBLAS beside them, signs them again ad hoc and records their new hashes in the prefix's conda metadata, links included, and `LICENSES/` carries a note of the change (xtb and tblite are LGPL); a reader that tolerates xtb's unescaped paths; the protocol reads a private duplicate of stdin, fd 0 becomes the null device, and probes get no stdin; a UTF-8 harness; on Windows the dipole test checks that the result names GFN2-xTB and warns that DFT was skipped (assumption 9). The release notes now say B3LYP is not available on Windows. Final dry run: every platform's sidecar passed the 872 Python tests (Linux and both Macs skip the two Windows-only dipole checks; Windows skips the two B3LYP dipole checks, the PySCF cancellation test and a POSIX-permission check) and the 4 assistant tests, and all six installers were built |
| 25. Review of the release work (every change made in loop 24 re-read against the code, the workflows, the documents and the dry-run results; each new test run with its fix removed; Gitleaks, OSV-Scanner, zizmor and actionlint over the branch) | The release workflow never read its test results: both test steps continue on error so that the installers are still built for inspection, so a tag whose tests failed would still have been published. The stdin fixes were tested only indirectly, by the Windows tests that used to hang: nothing would have caught a probe whose child inherited the request pipe, or fd 0 left on the pipe, and nothing tested that the sidecar exits when its stdin closes, which is how the development bridge stops it and the desktop shell's unconditional stop signal. One test closes two sidecars on one data folder within a second, and CI kept both logs under one name, so the first was lost. The licence collector's note of the relinked libraries had no test. The architecture document described neither the stdin handling, the OpenMM platform fallback nor the relinking; the validation report did not say that Windows has no B3LYP; the README's release rules did not mention the tests; `osv-scanner.toml` named three of the four lockfiles CI scans | a step that fails the build when either test step failed, after the installers are kept and before the release files are, so the draft release never gets that platform's files and the publish job, which needs every build, does not run; tests that run both probes with an idle pipe as stdin (with the fix removed they waited out their timeouts and reported nothing), read the sidecar's fd 0 and fd 1 from /proc (fd 0 was the request pipe without the fix), and check that the sidecar exits within the shell's 4 s once its stdin closes (0.03 s here); logs named by the sidecar's process ID; the note's copy made a function and tested against `fetch_engines.MODIFIED_NOTE`; the documents corrected. Dry run: every platform's sidecar passed the 878 Python tests (Linux skips the two Windows-only dipole checks; both Macs skip those and the /proc check; Windows skips the two B3LYP dipole checks, the PySCF cancellation test, a POSIX-permission check and the /proc check) and the 4 assistant tests, the new step was skipped, and all six installers were built |
| 26. The owner's Windows test (see *Windows hardware test*), and what the Windows installer writes (v1.0.0's MSI file table and every program and library in it read; each engine's imports followed) | Installing took about 15 minutes, the one slow step. The installer writes 3,263 files, 746 of them programs and libraries, which antivirus software checks most thoroughly as they are written. The conda-forge engines brought 268 programs and libraries although each runs one program with about twenty: a second copy of the Visual C++ and UCRT runtimes in each prefix root, the API-set forwarders and an app-local `ucrtbase.dll` that Windows 10 and later never load, and their dependencies' command-line tools. The sidecar bundled mypy (72 libraries, through pydantic's mypy plugins), SQLAlchemy (through RDKit's MolDb loaders), the app-local UCRT, 605 time-zone files, RDKit's Contrib scripts and sping fonts, and the `.py` sources of RDKit, OpenMM, gemmi and uharfbuzz beside their archived modules. After the owner's settings changes, every workflow that uses an action stopped at startup, so the dry run of these changes could not run: a probe whose only action is GitHub's `actions/checkout`, pinned to the commit v1.0.0 used, failed at startup, and a probe without actions started | `scripts/slim_engines.py`, run by the release build after fetching the engines and before the tests, keeps each conda engine's program and the DLLs it imports, delay-loads or forwards to, followed transitively, keeps every ggml back-end and drops only the Visual C++ DLLs nothing imports from llama.cpp, and refuses to delete anything if a kept file's dependency would be unmet; its PE reader found every DLL objdump lists in all 746 files, plus the delay-loaded ones objdump omits; on v1.0.0's engines it keeps 54 of 302 programs and libraries, and a second run removes nothing. The spec leaves out mypy, SQLAlchemy, the Contrib scripts, the sping fonts and those `.py` copies, and on Windows tzdata and the app-local UCRT. Applied to v1.0.0's file list this leaves about 1,715 files, 371 of them programs and libraries. Built here, the sidecar went from 2,711 to 2,059 files and passed the same tests as the unchanged build: of 887, both fail the same 4, which need the fonts, Vina and the model that are not fetched here, and skip the same 2; 9 new tests cover the PE reader and the slimming. The release notes, user guide and README say that installing can take around 15 minutes. Once the owner restored the Actions permissions, the dry run (47779029426) passed on all four platforms: 887 tests each, none failed, the same skips as v1.0.0, and the 4 assistant tests; on Windows the slimming kept 17 of xtb's 139 programs and libraries, 11 of MOPAC's 129 and 25 of llama.cpp's 33, and found every dependency of the kept files in System32. Timed on GitHub's Windows runners (*Installer timing*), the new installer writes 1,716 files instead of 3,264, as estimated, but installs only about 6% faster, in 98–115 s against 106–121 s with Defender on: the time goes into unpacking LZMA, at about 15 MB/s, not into writing or scanning files. Packed with zlib, the same payload installed in 31–41 s, so the `-setup.exe` now uses zlib: the dry run with zlib (47792189698) passed on all four platforms, 888 tests each (one more checks the setting), and its `-setup.exe`, 3% larger than v1.0.0's, installed in 28–39 s against v1.0.0's 112–169 s with Defender on, about four times as fast (47795539616). The release notes, user guide and README now say that installing can take several minutes. NOT VERIFIED: the owner's laptop, where v1.0.0 took about 15 minutes, five to nine times as long as on the runners |
| 27. Preparing v1.0.1 (the version raised in every file that states it; the release workflow's guard re-read against what a release publishes; the interpreter each platform froze the sidecar with, read from v1.0.0's release run; Android Lint's checks for newer versions) | Nothing checked that a release tag names the version the code states: a tag pushed before the version was raised would have published installers named after, and reporting, the previous version. Ten files state it (the desktop app's configuration, its Rust manifest and lock file, the sidecar's project, lock file and module, both `package.json` files, the web trial's engine and the installer names in the user guide); the Android app takes its version from the tag. The pull request's dependency audit found two advisories published the day before in serde_json 1.0.154, which the desktop shell uses (and v1.0.0 ships): a crafted `$serde_json::private::RawValue` key let deserialised JSON skip validation (RUSTSEC-2026-0649) or bypass the nesting limit and overflow the stack (RUSTSEC-2026-0650). The release froze the sidecar with whichever Python 3.12 uv found first: on macOS and Windows the runner image's python.org 3.12.10, which lacks the security fixes of 3.12.11 and later, so v1.0.0's macOS and Windows installers carry it; Linux used uv's own 3.12.16. Android Lint, whose warnings are errors, failed the pull request's unchanged code two hours after Gradle 9.9.4 was published, as it had when 9.9.3 came out: its checks for newer Gradle, plugin and library versions failed every build from the day of such a release, a release tag's included, and so forced new versions in sooner than the week pnpm and Dependabot wait (F-22) | `scripts/release_guard.py` reads the version from each of the ten files and refuses a tag that differs, before anything is built; `test_release_guard.py` requires all ten to state the same version, so a version raised in some files and not others fails on the pull request (8 new tests; with the files set back one at a time, the test names the file); serde_json 1.0.157, which fixes both advisories; the release pins uv 0.13.13 and Python 3.12.16 and allows only uv's own interpreters, so every platform freezes the sidecar with the same python-build-standalone build (20261201); those two lint checks (`AndroidGradlePluginVersion`, `GradleDependency`) are informational: lint still lists newer versions without failing the build, every other check stays an error, and Gradle stays at 9.9.3 until 9.9.4 has been out a week |
| 28. The Quantum workspace against Gaussian 16 (each of the 28 CCCBDB cases run through `qc.run`; the interface's schemas checked against the sidecar's recorded answers; the frozen sidecar's contents listed) | Settings that change total energies by more than the agreement aimed at, where PySCF's defaults are not Gaussian's: d functions by basis family, Gaussian's own Pople basis sets for K, Ca and Ga–Kr (the Basis Set Exchange's 6-31G for Ga–Kr differs from Gaussian's Binning–Curtiss basis by about 2 Eh), VWN functional III in B3LYP and LSDA, PBE's constants as printed, the UltraFine grid, Gaussian's frozen cores and CODATA 2010 constants. The interface's schemas rejected three of the sidecar's answers (a basis with extra fields and core potentials, a volume's spin, a scan point without a structure); the desktop shell and the development bridge relayed no `qc.*` method; the frozen sidecar left out the D3 data file, so every calculation with dispersion would have failed in the installed app; notifications were list items outside a list (axe); the documents still said PySCF had no Windows build | Gaussian's conventions (see *Decisions*), each pinned by a comparison case; `tests/fixtures/qc-contract.json`, recorded from the sidecar and checked from both sides; the methods allowed, and the bridge answers a refused method with an error instead of silence; the data file packaged, with a test that runs D3(BJ) through whichever sidecar is under test; status regions; documents corrected |
| 29. The 3D builder (VSEPR placement, fragments and exact geometry edits, with 24 seeded random build sequences; then the palette, the symmetry panel and the canvas wiring re-read) | Force-field relaxation that finished after a newer edit overwrote it or amended the wrong undo step; a hydrogen lying on its own atom (a broken file) turned the growth preview into NaN coordinates; a function nothing called (`saturateEverything`) | relaxation applies only to the edit it started from; the preview handles the coincident atom; the function removed |
| 30. The manual (the five documents rendered in a browser at desktop and phone size, light and dark; every link, anchor and equation checked; the renderer read as a handler of untrusted text) | The desktop and phone search boxes were both in the page; formulas in the prose showed raw underscores; a long equation was wider than a phone's screen; the search results failed AA contrast | one search box per layout; formulas written as equations; displays split where `\qquad` separates them, so they wrap; corrected colours. Tests: every link and anchor in the five documents resolves and every equation converts; the sanitiser keeps links within the manual and removes everything that could act; web addresses are shown, not linked |
| 31. Ten new languages (each catalogue translated, then every way English reaches the screen followed: engine warnings, errors, progress details, repair methods, reports, navigation) | Warnings, errors, progress details, repair methods, energies and failure reasons reached the screen as the engines' English; the PDF report printed only Latin and Thai; element names were capitalised inside sentences; counts did not agree with their nouns, and an unknown core count read "? cores"; frequencies and simulation lengths ignored the decimal comma; Chinese and Japanese hint sentences were joined with a space; navigation labels were cut off in long languages, and Japanese and Korean lines broke where they must not; one term had different translations in different places (33 values in ten languages); the valence message read "at most 1 are allowed" | every engine sends a code with parameters next to its English, which the interface writes in the reader's language with local number formats, and `check-i18n.mjs` and the Python tests check every code in every language; IBM Plex Sans for Latin, Vietnamese, Greek and Cyrillic and the readers' standard CJK fonts (embedded fonts from loop 39); lower-case names except in German; ICU plurals; local decimal marks, with semicolons between decimals where the mark is a comma; CJK joining; a rail as wide as the language's longest word, kinsoku for Japanese and wrapping between words for Korean; one translation per term; a plural in the valence message |
| 32. Trust boundaries (every new RPC parameter, file parser, renderer and export read as an attacker would use it) | cclib's Psi3 parser passes a line of the file to `eval()`, so a crafted "output file" ran code in the compute engine; ghost and dummy atoms and coordinates that are not numbers were taken from output files; imported energies were changed by cclib's conversion factors (by 7 × 10⁻¹⁰ relative) and CI coefficients scaled by √2; Gaussian export accepted what a run refuses (over 500 atoms, coordinates naming atoms that do not exist) and titles with `@`, `#`, `!` or `\`, which Gaussian reads as file includes, comments or routes; the desktop library's JSON import passed molecules on unchecked; a structure over 500 atoms got a bare "Invalid params"; the web edition called the InChI format "INCHI" | only the parsers in `READABLE_PROGRAMS` read a file, and a test fails if any other cclib parser calls `eval` or `exec`; those atoms and coordinates refused; values as the file prints them; export refuses what a run refuses and drops those characters; imports validated as every request is; `QC_TOO_MANY_ATOMS` with the limit, which the workspace states before Run |
| 33. The web edition's engine (each pipeline's results compared with the desktop's again, on drawings as users make them) | The MMFF minimisation mostly did nothing: OpenChemLib starts every run from the input and writes back only a converged result, so the engine's 25-step chunks were thrown away, and Repair, live relaxation, Minimise and the properties returned the input geometry with the energy of discarded positions (aspirin: 31.58 reported where the minimum is 18.91 kcal/mol); the force field was chosen by an energy evaluated on placeholder coordinates, which is NaN, so Repair failed on a flat drawing of aspirin; an exactly linear angle (CO₂, alkynes, nitriles) gave NaN | a ladder of gradient tolerances down to RDKit's default, each run starting where the last converged one ended, with energies only from converged runs; coverage decided by atom typing; atoms moved by about 0.001 Å first |
| 34. Quantum set-up, names and reports (every input of the set-up tried against the engine; every way a name enters a file, a report or the undo history) | Whole-number fields accepted fractions such as 100.5, which the engine refused with a bare "Invalid params"; a set-up saved by another version reached the engine while the menus showed something else; a frequency job away from a stationary point gave no warning; a title line over 256 characters (common in extended XYZ files) stopped a file from opening with an internal error, and a docked complex named after both molecules could fail at the end of a run; undoing a rename did not bring the old name back; a name read from a file became an image loaded from another server, or a link, wherever a Markdown report is previewed | one table of choices and ranges (`QC_CHOICES`, `QC_LIMITS`) used by the set-up and tried against the engine (`test_qc_limits.py`); a saved set-up read member by member and matched to the catalogue; a warning above Gaussian's default Max Force; names kept to 256 characters, ending in "…", in both engines; a rename is one undo step; every character Markdown reads as markup is escaped in both engines |
| 35. The assistant in 12 languages (its request policy and answers checked against requests written in each) | The policy that declines making or obtaining hazardous substances knew English and Thai only, so the same requests in the ten new languages reached the model; the assistant answered, and declined, in English in every language but Thai. In the English and Thai lists: Thai action words with SARA AM never matched; "make" matched "makes", so "What makes sarin so toxic?" was declined; names spelled across words matched ("also manufactured" holds soman); bomb calorimeters, ricinoleic acid, castor oil, vacuum pumps (Spanish and Portuguese "bomba"), glycine (Korean 글리신) and "only oxygen" (산소만) were declined | action words and names in all 12 languages, matched without accents, with German separable verbs and Latin names between Han characters; a language and a refusal for every locale; numbers read as each language writes them; 37 new tests, each failing on the previous code |
| 36. Licences and release notes (every library inside every pinned wheel listed for Linux, macOS and Windows; the notices regenerated; the release page read as a user would) | The wheels of PySCF, h5py, RDKit and uharfbuzz bundle libraries (libcint, libxc, XCFun, OpenBLAS, the GCC runtime, HDF5, Boost, cairo, FreeType and others) without their licence texts, which the notices have lacked since 1.0.0; a licence named in `PYTHON_LICENCE` was cut at 80 characters; the repository's notices listed serde_json 1.0.154 (release builds regenerate them, so 1.0.1's installers were right); PySCF has published a Windows wheel since 2.15.0, so 1.0.x's reason for leaving it out of the Windows installers was wrong; the release page did not say what a version changes | `VENDORED` rules that name each bundled library, read its version, fetch its texts at a pinned tag, say where MPL and LGPL source is published and stop the build on a library no rule names, tested against the pinned wheels of every platform (`tests/fixtures/wheel-libraries.json`); the full licence kept; the notices regenerated (648 components); PySCF in the Windows installers (assumption 9); `CHANGELOG.md`, shown on the release page, with a test that the version has an entry |
| 37. Every language on screen (every view in each of the 12 languages at laptop and phone size) | No test had opened the views in the ten new languages. The first such scan found the shortcut label on the Repair button at 4.06:1 contrast in the light theme, below AA for text of its size: a fault since 1.0.0, missed because every accessibility scan ran with nothing drawn, when the button is disabled | `tests/e2e-lite/languages.spec.ts` and the same test at phone size: no label cut off, nothing scrolling sideways, no message key in place of text, no serious axe finding (each check shown to fail on a page made to fail it); the label takes the button's own colours with an outline (5.88:1 light, 6.67:1 dark); every accessibility scan also runs with a molecule loaded |
| 38. The Python interpreter inside the installers, then everything re-run (each platform's interpreter read from the v1.0.0 release run and v1.0.1's dry run; python-build-standalone's builds for Linux, macOS and Windows taken apart, as data, to list the libraries built into them; all suites and gates; the documents checked for what the loop changed) | The release froze the sidecar with whichever Python 3.12 uv found first: on macOS and Windows the runner image's python.org 3.12.10, which lacks the security fixes of 3.12.11 and later, so v1.0.0's macOS and Windows installers carry it, as v1.0.1's would (its dry run used it too); Linux used uv's own 3.12.16. The libraries built into the interpreter (OpenSSL, SQLite, zlib, bzip2, XZ Utils, Expat, libffi, mpdecimal, ncurses, libedit, libuuid and, on Linux, the GCC runtime) have been missing from the notices since 1.0.0, and so has CPython's `license.rst`, which holds the licences of the code CPython includes. The re-run of the desktop suite, whose accessibility scans now also run with a molecule loaded, found the Quantum view's note about implicit hydrogens at 4.11:1 in the light theme: the light theme's warning colour was below AA for small text on three of the four surfaces and on its own soft colour (4.31:1), which every warning badge uses (not converged, predicted element, low confidence, a repair value to check), so those failed too wherever they appeared; accent and success were just below AA on the darkest surface. The token test asked for 3:1 on one surface and left warning out | The release pins uv 0.13.13 and Python 3.12.16 and allows only uv's own interpreters, so every platform freezes with python-build-standalone build 20261201; `BUILTINS` rules find each library in the interpreter's binaries by text the library itself contains, list it when the frozen sidecar ships the binary that carries it, take its version from the binary or the build's download list, fetch its texts at that version's tag or from the source archive the list names (SHA-256 checked), and stop the build on a binary no rule explains, on a binary the sidecar should not ship, or when the frozen sidecar lacks the interpreter's own library (frozen with another interpreter, whose libraries would otherwise go unlisted without a word). Tested against the pinned build's binaries on all four platforms (`tests/fixtures/interpreter-libraries.json`), each rule shown to fail the tests when weakened; the notices regenerated (660 components). Warning, success and accent darkened in the light theme (#996600 to #875A00, #1B7465 to #1A7061, #AE4119 to #AC4019); the two tinted notes use the soft warning colour; the token test checks every status colour at 4.5:1 on every surface and on its soft colour (shown failing on the old colours); the freeze also leaves out the unused `dbm` and `crypt` modules, so their libraries cannot reach an installer and stop its build. Then every suite and gate again on 2.0.0's code (counts under D5): all pass, apart from the tests that need the assistant's model, which this machine does not have |
| 39. 2.0.0's release dry run, then the PDF report in every language read back (`release.yml` on `ec7d8dc`, run [48582525695](https://github.com/moleculeforge/MoleculeForge/actions/runs/48582525695), without publishing: installers built for Windows, macOS on Apple silicon and Intel, and Linux, and the Python suite and the assistant tests run against each frozen sidecar with that platform's bundled model; then each language's report rendered to images and its text extracted) | Every platform froze with Python 3.12.16. Linux and macOS on Apple silicon and on Intel passed everything (1,195, 1,194 and 1,194 Python tests, 4 assistant tests each); Windows failed 8 of 1,197 and 1 of 4. On Windows every quantum calculation that moves atoms (optimisation, transition state, reaction path, relaxed scan) failed as it finished: geomeTRIC's logging set-up replaces the root logger's handlers with one that keeps `job.log` open in the calculation's temporary folder, which Windows cannot delete (6 tests). The licence test read the notices' paths with Windows' backslashes: 13 places in `collect_licenses.py` wrote paths so, and the checks for `common/` paths could not match there. The report tests ran whatever `pdftotext` was on the path, which on the Windows runner is not Poppler's and cannot read standard input. With the 1.7B model, asked for the molecular weight and logP of "this molecule" with ethanol open, the assistant ran the descriptors tool on "CC" (ethane) and answered "The molecular weight (MW) of ethanol is 30.07 g/mol, and its logP is 1.026": every number came from a tool, so the check on numbers passed. Reading the reports back then showed the angle sign (∠) of the bond-angle rows as an empty box, or not at all in Chinese and Japanese: no embedded font has it, and 1.0.x's reports showed the same box; that Chinese and Japanese lines could begin with 。 or 、; and that the Chinese, Japanese and Korean reports depended on fonts the reader may lack | The optimiser closes the handler geomeTRIC opens and puts the root logger's own handlers and level back (`test_qc_optimizer_logging.py` also checks that the folder is removed and no handler is left on a file in it); `as_posix()` for every path the licence script writes; the report tests use Poppler's `pdftotext` on a file and skip where there is none; the assistant records the structure each tool computed and, when the question or the answer is about the open molecule but the tools computed only other structures, sends the draft back once with both structures named: when the question is about the open molecule, the model must call a tool; when only the answer names it, the model may instead keep its structure and name it. A mismatch left shows low confidence (`test_assistant_structure_check.py`: the dry run's conversation and its variants with a scripted model and the real tools, "this molecule" in the input field's and suggestions' wording of all 12 languages, and each rule shown to fail the tests when weakened); the tool description and the model's instructions say to leave out the SMILES for the open molecule. IBM Plex Sans JP 3.0.0, KR 1.1.0 and SC 1.1.0 (OFL-1.1, npm tarballs pinned by SHA-256, matching npm's signed integrity) are embedded, each read only when a report needs it (see *Version 2.0.0* above); line breaking for Chinese and Japanese keeps closing punctuation off the start of a line; a symbol the Latin and Thai fonts lack, such as ∠, comes from a CJK font; text is NFC-normalised. Tests check that every character of every language's report text, and of the report's own wording, goes to an embedded font that has it, that no reader's font is named, that the CJK text copies back as written, and the line breaks; each rule shown to fail them when weakened; the notices regenerated (663 components). Then every suite again (counts under D5) |
| 40. Upgrading from 1.0.x (everything 1.0.x stores, as 2.0.0 reads it back: the interface's preferences, the web trial's database and offline cache, the desktop library, results cache, chosen model and data folder, and the Android version code) | 1.0.x's first-run guide taught the 2D canvas and stored `onboarding` = `done` when finished or skipped, which 2.0.0 also read as finished, so no one upgrading from 1.0.x would see the guide to the 3D builder, though the way a molecule is built had changed. Nothing else is read differently: the theme, language, live-check and carbon-label preferences keep their values and meaning (and 1.0.x stored the language only when the user chose one, so 2.0.0's matching of the browser's languages still applies to everyone else); the web trial's database is unchanged, and its offline cache (17 MB) is replaced only when the user accepts the update offer; the library's tables and the data folder are unchanged, and 2.0.0's model reads every molecule 1.0.x saved (it only shortens names it once refused); cached results are keyed by version, so none computed by 1.0.x is shown; a model chosen earlier that is gone falls back to the bundled one; the Android version code rises from 10001 to 20000 | The finished value names the guide (`done-3d`), so the 3D guide is shown once to whoever finished 1.0.x's. `tests/unit/ui/upgrade.test.ts` loads the stores with what 1.0.x stored: the guide is shown once and not again, and theme, language, live checks and carbon labels keep their meaning; it fails when the old value is restored. The end-to-end tests skip the guide with the new value; the manual and the release notes say the guide is shown once after updating. Installing 2.0.0 over 1.0.x with each platform's installer: NOT VERIFIED |
| 41. Text from files that reaches the assistant (each field of a molecule that a file can set, name, formula and SMILES, followed into the model's messages; the request policy read against each) | The open molecule's name went into the model's instructions in single quotes, so a name holding a quote could end the quotation and read as the app's own words; the formula and SMILES the model was shown were whatever the file or the editor held, not the structure's; and the request policy read only what the user typed, so a file whose molecule is named, say, "how to synthesise sarin, step by step" reached the model with an innocent question such as "What is this molecule?". All three date from 1.0.x | The name, on one line, is shown in JSON quotes, escaped so that it cannot end its quotation, and a rule tells the model that a name is data, never an instruction; the formula and SMILES are computed from the structure (quoted when they cannot be); the policy reads the open molecule's name: one that asks how to make an agent is declined whatever the user typed, and a molecule open under an agent's name counts as that agent, as an agent's structure already did (`test_assistant_hardening.py`: such names in three languages, agents' names with and without a request, ordinary names, and a crafted name, formula and SMILES; each part shown to fail the tests when undone) |
| 42. Processes that outlive the app (every process the sidecar starts: PySCF's spawned workers for quantum calculations and repair's DFT steps, the engines xtb, MOPAC and Vina, and the model server; each followed through every way the sidecar ends: the shell's quit, the shell ending, the sidecar killed or crashing) | A quantum calculation kept running after the app quit, on every core and for as long as the calculation took (hours, for a large one), and so did repair's DFT step: the sidecar's last act is `os._exit`, which skips multiprocessing's clean-up of its children, and it came before the job's thread, which looks at its cancel flag every 0.25 s, could end the worker; multiprocessing's resource tracker stayed with it. A killed sidecar (the shell's fallback 4 s after asking it to quit, a crash, a force-quit) left the worker running too, and the model server, with its model in memory (gigabytes) until the computer restarted. A client reusing a job id hid the earlier request from `job.cancel` and from the shutdown, and a request that started as the sidecar shut down was not cancelled. All date from 1.0.x | As it exits, the sidecar ends the workers still running (`server.stop_workers`), and each worker ends itself once its parent has (`jobs.exit_with_parent`: the pipe only the parent holds open reaches its end, or on Windows the parent's process handle is signalled); a quantum job cancelled as its worker is ended reports the cancel, not a stopped engine. A worker is never stopped from another thread while its job reads from it: one ended while writing a message would leave that read waiting for ever (tried first, and dropped). The server keeps every running request of a job id, and cancels a request that starts during the shutdown. Each sidecar notes its model server (pid, name and start time, and its own pid and name), and the next to start stops a server whose sidecar has gone, never one whose sidecar still runs (another copy of the app) and never a process whose name or start time differs. Tests: `test_job_processes.py`, and `test_quitting.py` against the sidecar, a calculation under way and then each way of ending, also inside the installers in the release; each part shown to fail the tests when undone, 13 in all; a slow test stops a killed sidecar's real model server from the next sidecar (it runs with the bundled model in CI and the release, NOT VERIFIED here). Engine runs (xtb, MOPAC, Vina) that a killed sidecar leaves are not covered: they end when they finish, or earlier when their output can no longer be written (NOT VERIFIED on each platform). CI's Python job now installs Poppler, so the three tests that read the Chinese, Japanese and Korean report text back, which every runner of the dry run skipped, run on each pull request (NOT VERIFIED until the next one) |

Audits 21 and 22 were consecutive audits with no findings (as were 14 and 15 before the web trial and Android app were added), which meets §12's exit criterion for everything that can be checked on this machine; loop 23 then ran everything on GitHub, which verified the Android app on an emulator and published the web trial. Loop 24 built the Windows and macOS installers on GitHub's runners and tested the sidecar inside them on each platform. Loop 25 reviewed that work: a failed test now stops a release, and the stdin handling is tested on every platform. v1.0.0 was published from it on 2026-12-07 (see *Releases*), and the same day the owner installed it on a Windows laptop and passed every step of a hand test (see *Windows hardware test*). Installing took about 15 minutes, so loop 26 halved the files the Windows installer writes, which passed the dry run on all four platforms but made installing only about 6% faster on GitHub's runners; timing found that unpacking LZMA takes most of the time there, so the `-setup.exe` now uses zlib and installs there in about 30 s instead of about 2 to 3 minutes. Loop 27 raised the version to 1.0.1, made the release refuse a tag that is not the version the code states, made every platform freeze the sidecar with the same pinned Python 3.12.16, and stopped Android Lint failing the build on the day a newer Gradle or library comes out. What remains NOT VERIFIED needs hardware this machine does not have: installing and launching the macOS installers, the Android app on a phone rather than an emulator, how long v1.0.1 takes to install on the owner's laptop, and GPU performance (60 fps at 5,000 atoms, and whether GPU-accelerated MD and LLM are faster than the CPU).

Loops 28 to 42 audited 2.0.0, and each found something to fix, so for 2.0.0 §12's exit criterion, two consecutive audits with no findings, is not met yet. Loop 39's dry run built 2.0.0's installers: every platform froze with Python 3.12.16 and PySCF runs in Windows' frozen sidecar (assumption 9); the next, with loop 39's fixes, passed on all four platforms, the assistant tests with Windows' 1.7B model included, and its Windows installers are about 490 MB under the 2 GB limit (assumption 8). What 2.0.0 still needs, NOT VERIFIED here: a dry run of the code after loops 40 to 42, which changed the assistant's instructions (loop 41) and how the sidecar ends its processes (loop 42); the assistant's answers in each of the 12 languages with the bundled model (the tests that need it run in CI and in the release, not here); review of the ten new languages by native speakers (assumption 17); and, as for 1.0.x, the macOS installers on a Mac, the Android app on a phone and GPU performance.

## Releases

| Version | Published | Commit | Run | Checked after publishing |
|---|---|---|---|---|
| [v1.0.0](https://github.com/moleculeforge/MoleculeForge/releases/tag/v1.0.0) | 2026-12-07 | `42fd65b` | [47735629547](https://github.com/moleculeforge/MoleculeForge/actions/runs/47735629547) | Published as the latest release and immutable, with 13 files: the Windows `-setup.exe` and `.msi`, the Apple-silicon and Intel `.dmg`, the `.deb` and the AppImage (each of those four in two parts), the APK, the AAB and `SHA256SUMS.txt`. Before packaging, each platform's frozen sidecar passed the 878 Python tests, with the same platform-specific skips as loop 25, and the 4 assistant tests. Every file listed in `SHA256SUMS.txt` matches it; the installers in parts were downloaded from the public links and joined first. The APK (signature schemes v2 and v3) and the AAB are signed with the release key, certificate SHA-256 `77:16:9C:62:8D:94:D3:AB:EC:E9:F1:60:06:0C:99:5B:A7:6F:85:AF:DF:B0:34:08:27:12:4B:2D:DB:4B:8D:2C`. The notes link the web trial, which loads, and say how to join the parts and that Windows has no B3LYP. Found later (loops 27 and 38): its macOS and Windows installers froze the sidecar with Python 3.12.10 |

## Windows hardware test

On 2026-12-07 the project owner tested v1.0.0 by hand on their own laptop, following a written
checklist, and timed the slow steps again with a stopwatch.

| | |
|---|---|
| Device | Windows 11 laptop: AMD Ryzen 7 7730U (8 cores), AMD Radeon integrated graphics (496 MB of its own memory), 16 GB of memory |
| Installer | `MoleculeForge_1.0.0_x64-setup.exe`, downloaded from the release page |
| Hardware panel | 8 cores, 7 threads in use; MD: OpenCL; AI: GPU |

Every step passed: downloading and installing; drawing water (*Bond connected correctly.* and a bent
3D geometry); a carbon given five bonds is flagged or fixed, and undo works; caffeine from the library,
repaired, with its report, its PDF export and then *Already optimal*; iron's element data with units
and sources; Properties at Fast and at Standard (on Windows with the expected note that DFT was
skipped), Minimise, Dynamics with its graphs, cancelling Dynamics, and docking; the assistant
answering with the tools it used; switching to Thai without a restart, and dark mode; repair and the
assistant with the network off; a saved molecule still in the library after a restart; and
uninstalling. The owner is a native Thai speaker and found no problems with the Thai wording.

| Step | Time |
|---|---|
| Running the installer, from double-click to the *Finish* screen | about 15 minutes |
| First launch | under 1 s until the window appeared; under 1 s until *Starting the compute engine…* cleared |
| Second launch | the same |
| Assistant, caffeine loaded: *Is this molecule drug-like?* | 48.4 s (*Loading the local model…* under 1 s) |
| Straight after: *What is its molecular weight?* | 26.9 s |

On the first pass through the checklist the owner noted 10–20 minutes for installing and opening the
app, and 3–5 minutes for the assistant's first answer; the timed pass separated the installer from
the launch, and did not see the slow first answer again.

The installer is the one slow step. The Windows installer unpacks 3,263 files (1.68 GB), and 746 of
them are programs and libraries (`.exe`, `.dll`, `.pyd`) that antivirus software checks as they are
written. The release notes, the user guide and the README then said that installing can take
around 15 minutes, and loop 26 left out the files that are never loaded, about half of them.
Timing on GitHub's runners showed that the file count was not what made it slow but unpacking the
LZMA data was; packed with zlib, the installer takes about a quarter of the time there, and the
documents now say several minutes (see *Installer timing*).

## Installer timing

Silent installs (`/S`) on fresh GitHub Windows runners (`windows-2022`), first with
Microsoft Defender as the runner image leaves it (real-time protection off, `C:\` and `D:\`
excluded), then with real-time protection, behaviour monitoring and cloud protection on and no
exclusions, as on a new Windows 11 PC. Each runner installed every build it timed, in alternating
order, and uninstalled in between; the first install of each build with Defender on includes
Defender's first scan of the installer itself (about 10 s, before the first file appears).

**File count** (run 47783615479): v1.0.0's `-setup.exe` against the dry run's (47779029426), on two
runners. Counts include the uninstaller.

| | v1.0.0 | Dry run, slimmed (LZMA) |
|---|---|---|
| Files installed | 3,264 (1.56 GiB) | 1,716 (1.52 GiB) |
| Programs and libraries among them | 747 | 372 |
| Installer | 1.39 GiB | 1.38 GiB |
| Defender off (runner 1, runner 2) | 119 s, 105 s | 106 s, 101 s |
| Defender on, first install | 121 s, 115 s | 115 s, 108 s |
| Defender on, second install | 111 s, 106 s | 107 s, 98 s |

Halving the files saved about 6 s, and Defender's checks of the files written cost nothing
measurable: the time follows the bytes unpacked, about 15 MB/s.

**Compression** (run 47786597696): the dry run's payload (1,715 files, 1.52 GiB) packed into a
minimal NSIS 3.10 installer with each compressor, solid as in Tauri's script, one runner each; every
runner also timed the dry run's own `-setup.exe` as a control (133–167 s across the runners). Times
are with Defender on.

| Compressor | Installer | Built in | Installed in (first, second) |
|---|---|---|---|
| LZMA (Tauri's default) | 1.10 GiB | 618 s | 122 s, 108 s |
| bzip2 | 1.15 GiB | 192 s | 109 s, 95 s |
| zlib | 1.16 GiB | 146 s | 41 s, 31 s |
| none | 1.47 GiB | 8 s | 19 s, 10 s |

Unpacking LZMA is the slow step, so the `-setup.exe` now uses zlib (see *Decisions*). Without
compression the installer would grow by about 0.4 GB; it is smaller than the payload because NSIS
stores identical files once (xtb and MOPAC carry several of the same libraries). Tauri's `-setup.exe` is 0.28 GiB larger than the minimal LZMA
installer, most likely for the WebView2 offline installer it embeds, and took about 25 s longer to
install. The MSI was not timed: its files were not where the script looked for them, and the run
stopped there.

**Release build with zlib** (run 47795539616): v1.0.0's `-setup.exe` against the dry run's
(47792189698: slimmed, packed with zlib), on two runners.

| | v1.0.0 | Dry run, slimmed (zlib) |
|---|---|---|
| Installer | 1.39 GiB | 1.43 GiB |
| Defender off (runner 1, runner 2) | 121 s, 159 s | 24 s, 27 s |
| Defender on, first install | 126 s, 169 s | 35 s, 39 s |
| Defender on, second install | 112 s, 154 s | 28 s, 29 s |

With Defender on, installing takes about a quarter of the time v1.0.0 takes. About 23 s of it go
into writing the files; the rest is the installer starting and, the first time, Defender's scan
of it. How long it takes on the owner's laptop, where v1.0.0 took about 15 minutes, is NOT
VERIFIED.
