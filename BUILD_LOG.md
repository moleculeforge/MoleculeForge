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
| DFT | [PySCF](https://github.com/pyscf/pyscf) | 2.15.0 | Apache-2.0 | Psi4 rejected: distributed through conda only, which makes freezing it into the sidecar impractical. PySCF has no Windows build; on Windows, DFT is reported unavailable |
| DFT geometry optimiser | [PyBerny](https://github.com/jhrmnn/pyberny) (+ [MolSym](https://github.com/NASymmetry/MolSym)) | 0.7.0 (1.3.1) | MPL-2.0 (MIT) | [geomeTRIC](https://github.com/leeping/geomeTRIC) used first, then removed: its licence adds a clause forbidding use in AI-training datasets to BSD-3-Clause, a field-of-use restriction every redistributor would inherit |
| Docking | [AutoDock Vina](https://github.com/ccsb-scripps/AutoDock-Vina) + [Meeko](https://github.com/forlilab/Meeko) (+ gemmi) | 1.2.7 / 0.8.0 (0.7.5) | Apache-2.0 / LGPL-2.1 (MPL-2.0) | Vina is a separate executable; Meeko ships as plain, replaceable Python source in the frozen sidecar (`_internal/meeko/`) |
| Numerics | NumPy, SciPy | 2.5.5 / 1.18.1 | BSD-3-Clause | |
| Element data | [mendeleev](https://github.com/lmmentel/mendeleev) (build time only) | 1.4.0 | MIT | [Periodic-Table-JSON](https://github.com/Bowserinator/Periodic-Table-JSON) used only as an independent cross-check, not shipped (results below) |
| i18n | i18next + i18next-icu + FormatJS intl-messageformat | 27.2.6 / 2.7.1 / 10.7.18 | MIT / MIT / BSD-3-Clause | |
| Local LLM runtime | [llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` | b12650 | MIT | Ollama rejected: a second always-on service with its own model store, harder to bundle offline |
| Local model | Qwen3-4B-Instruct-2507, Q4_K_M GGUF (macOS, Linux); Qwen3-1.7B, Q4_K_M (Windows) | HF revisions a06e946 / d7f544e | Apache-2.0 | reliable tool calling at 2.5 GB; Windows bundles the 1.1 GB model because Windows installers cannot exceed 2 GB. Any GGUF can be loaded from the assistant |
| In-process ML | none | | | transformers.js and onnxruntime not needed: retrieval is BM25 over curated notes |
| Local database | SQLite through Python `sqlite3` (FTS5) | | public domain | better-sqlite3 rejected: Tauri has no Node runtime |
| Validation | Zod / pydantic | 4.6.7 / 2.14.4 | MIT | |
| HTML sanitising | DOMPurify (+ marked) | 3.5.0 (15.0.12) | Apache-2.0 or MPL-2.0 (MIT) | assistant Markdown is sanitised before rendering |
| PDF reports | ReportLab + uharfbuzz, IBM Plex Sans Thai | 5.1.0 / 0.57.0 / 1.1.0 | BSD / Apache-2.0 / OFL-1.1 | HarfBuzz shaping for correct Thai |
| Sidecar packaging | PyInstaller | 6.22.3 | GPL-2.0 with the bootloader exception | only the bootloader ships; the exception allows this |
| Dependency audit | [OSV-Scanner](https://github.com/google/osv-scanner) | 2.2.4 | Apache-2.0 | |
| Tests | pytest, Vitest, Playwright + axe-core; AndroidX Test (Android) | 9.2 / 5.1.1 / 1.65.1 + 4.11.0; 1.7.0 | MIT / MIT / Apache-2.0 + MPL-2.0; Apache-2.0 | Espresso-Web dropped for the Android test: it needs the window to hold input focus, which CI emulators do not guarantee |

`LICENSES/` holds the licence text of every bundled component (625 components, generated by
`scripts/collect_licenses.py`; `THIRD_PARTY_NOTICES.md` is the index). `LICENSES/lite/THIRD_PARTY_LICENSES.txt`
holds every text MoleculeForge Lite ships (the UI's npm packages, RDKit.js with RDKit's own licence,
OpenChemLib, and the Android libraries); the trial shows it under **About**. No GPL code is linked into a
MoleculeForge binary: the GCC runtime libraries inside the engines carry the GCC Runtime Library
Exception, and the PyInstaller bootloader its own exception. LGPL components (xtb and its
libraries, Meeko, libquadmath, OpenMM's GPU platforms) are separate processes or replaceable files.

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
    molecules, compared field by field (625 tests; with the engine's smoke and server tests, 644). Two documented differences remain: 16 of the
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
9. **PySCF on Windows.** PySCF publishes no Windows build. There DFT steps report themselves
   unavailable, dipoles come from GFN2-xTB, and one-heavy-atom hydrides keep their MMFF94 geometry,
   which is within 1.5° of experiment for H₂O, NH₃, H₂S and PH₃ (GFN2-xTB would open water to 107°).
   §8's ±0.3 D dipole tolerance is met by the B3LYP dipole. GFN2-xTB gives water 2.22 D and ammonia
   1.78 D (experiment 1.85 and 1.47), so on Windows that check is skipped, and the test checks instead
   that the result names GFN2-xTB and warns that DFT was skipped.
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

### §13 deliverables

| Item | Status | Evidence |
|---|---|---|
| D1 Source repository matching §4.4 | VERIFIED | layout as §4.4, with the documented `compute/mfcompute` package |
| D2 Installers | Linux `.deb` and AppImage: VERIFIED. Android `.apk`/`.aab`: built and signed here and on GitHub, and run on GitHub's Android 15 emulator, VERIFIED. Windows `.msi`/`.exe` and macOS `.dmg` (Apple silicon and Intel): built on GitHub's runners, with the sidecar they contain tested on each platform, VERIFIED. Windows `-setup.exe` installed, launched and used on the owner's laptop: VERIFIED (*Windows hardware test*). Installing and launching the `.dmg` files: NOT VERIFIED | Both Linux installers were built, installed or run, and launched under Xvfb (cold start and socket audit below). The Android packages were built, signed, linted and inspected here, and `.github/workflows/android.yml` ran them on an emulator (see *Web trial and Android app*). `.github/workflows/release.yml` built the Windows and macOS installers on GitHub's runners without publishing them (loop 24), then published every installer in v1.0.0 (see *Releases*): the MSI (1.56 GB) and the NSIS installer (1.50 GB) are under Windows' 2 GB limit, and the `.dmg` files (2.8 GB for Apple silicon, 2.9 GB for Intel) are published in two parts. Before packaging, each platform's frozen sidecar passed the Python suite and the assistant tests on that platform. They are unsigned (the macOS app is signed ad hoc). The owner installed the Windows `-setup.exe` on their laptop and passed every step of a hand test, although installing took about 15 minutes (see *Windows hardware test*), and the next release's installs about four times as fast on GitHub's runners (see *Installer timing*); nobody has yet installed and launched the macOS `.dmg` files |
| D3 Engines, data and model bundled | VERIFIED (Linux) | a 3.27 GB payload (frozen sidecar, xtb, MOPAC, Vina, llama-server, data, licences and the 2.5 GB model) inside both installers; the installed app runs with no network |
| D4 Docs | VERIFIED | README, docs/ARCHITECTURE.md, docs/USER_GUIDE.md, docs/ADDING_A_LOCALE.md, this file |
| D5 Green test suite | VERIFIED | 878 Python tests (unit, IPC integration, §8 chemistry validation), run against the frozen sidecar on all four desktop platforms (loops 24 and 25); 4 slow assistant tests (tool use, refusal, cancellation, and the model server's key kept off its command line), run with each platform's bundled model; 746 Vitest (96 UI, 650 MoleculeForge Lite); 11 Rust; 11 Playwright on the desktop app (journey, drag-and-drop, periodic table, library sorting, axe in three theme/locale combinations, four performance tests) and 13 on the web trial (journey, library persistence, link previews, offline use, licences, periodic table and axe in two combinations at desktop size; touch drawing, layout and axe at phone size; refusing to run inside another site's frame, and starting normally when opened directly); Android Lint with warnings as errors; ruff, mypy --strict, tsc --strict, ESLint, clippy, the i18n gate and OSV-Scanner (four lockfiles) all clean |
| D6 Validation report | VERIFIED | docs/VALIDATION_REPORT.md, generated by `scripts/validation_report.py` (two fresh-process runs) |
| D7 Licences | VERIFIED | `LICENSES/`: 625 components, each with its licence text; GPL/LGPL handling described above; `LICENSES/lite/THIRD_PARTY_LICENSES.txt` ships inside the web trial and the APK |

### Web trial and Android app (MoleculeForge Lite)

| Item | Status | Evidence |
|---|---|---|
| Same results as the desktop engine | VERIFIED | 625 parity tests against the sidecar's own outputs (438 validation cases and the 187 library molecules), plus 19 smoke and JSON-RPC server tests; the two documented differences are under Decisions |
| Web trial: journey, library persistence, periodic table, About and licences | VERIFIED | `tests/e2e-lite/lite.spec.ts` on the production build, served under a sub-path as GitHub Pages serves it |
| Phones: touch drawing, pinch zoom, inspector sheet, every view within the screen width | VERIFIED | `tests/e2e-lite/phone.spec.ts` (Pixel 7 emulation, real touch events) |
| Installable and offline after the first visit | VERIFIED | manifest with a maskable icon; the offline test reloads with the network off, then draws and runs properties |
| No request to any other origin | VERIFIED | the Lite e2e journeys fail on any request to another origin |
| Accessibility | VERIFIED | axe (WCAG 2 A/AA) on every view at desktop size (light/English, dark/Thai) and at phone size: no serious or critical findings |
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
| 7.1 a11y (AA contrast, keyboard, labels) | VERIFIED | axe (WCAG 2 A/AA) on all four views plus element detail, command palette and assistant, in light, dark and Thai: no serious or critical findings |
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
| 7.9 Runtime language switch, zero untranslated strings, ICU plurals, RTL | VERIFIED | i18n gate (813 keys × 2 locales); Vitest ICU and RTL tests; e2e switch to Thai (desktop and web trial) |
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

Audits 21 and 22 were consecutive audits with no findings (as were 14 and 15 before the web trial and Android app were added), which meets §12's exit criterion for everything that can be checked on this machine; loop 23 then ran everything on GitHub, which verified the Android app on an emulator and published the web trial. Loop 24 built the Windows and macOS installers on GitHub's runners and tested the sidecar inside them on each platform. Loop 25 reviewed that work: a failed test now stops a release, and the stdin handling is tested on every platform. v1.0.0 was published from it on 2026-12-07 (see *Releases*), and the same day the owner installed it on a Windows laptop and passed every step of a hand test (see *Windows hardware test*). Installing took about 15 minutes, so loop 26 halved the files the Windows installer writes, which passed the dry run on all four platforms but made installing only about 6% faster on GitHub's runners; timing found that unpacking LZMA takes most of the time there, so the `-setup.exe` now uses zlib and installs there in about 30 s instead of about 2 to 3 minutes. Loop 27 raised the version to 1.0.1, made the release refuse a tag that is not the version the code states, made every platform freeze the sidecar with the same pinned Python 3.12.16, and stopped Android Lint failing the build on the day a newer Gradle or library comes out. What remains NOT VERIFIED needs hardware this machine does not have: installing and launching the macOS installers, the Android app on a phone rather than an emulator, how long v1.0.1 takes to install on the owner's laptop, and GPU performance (60 fps at 5,000 atoms, and whether GPU-accelerated MD and LLM are faster than the CPU).

## Releases

| Version | Published | Commit | Run | Checked after publishing |
|---|---|---|---|---|
| [v1.0.0](https://github.com/moleculeforge/MoleculeForge/releases/tag/v1.0.0) | 2026-12-07 | `42fd65b` | [47735629547](https://github.com/moleculeforge/MoleculeForge/actions/runs/47735629547) | Published as the latest release and immutable, with 13 files: the Windows `-setup.exe` and `.msi`, the Apple-silicon and Intel `.dmg`, the `.deb` and the AppImage (each of those four in two parts), the APK, the AAB and `SHA256SUMS.txt`. Before packaging, each platform's frozen sidecar passed the 878 Python tests, with the same platform-specific skips as loop 25, and the 4 assistant tests. Every file listed in `SHA256SUMS.txt` matches it; the installers in parts were downloaded from the public links and joined first. The APK (signature schemes v2 and v3) and the AAB are signed with the release key, certificate SHA-256 `77:16:9C:62:8D:94:D3:AB:EC:E9:F1:60:06:0C:99:5B:A7:6F:85:AF:DF:B0:34:08:27:12:4B:2D:DB:4B:8D:2C`. The notes link the web trial, which loads, and say how to join the parts and that Windows has no B3LYP. Found later (loop 27): its macOS and Windows installers froze the sidecar with Python 3.12.10 |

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
