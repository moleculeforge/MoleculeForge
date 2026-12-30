# MoleculeForge

An offline desktop workbench for building, validating and simulating molecules. You build in 3D, with a
2D sketch kept in step; every bond is checked as you build, and geometry repair takes one click. It
includes a sourced periodic table of all 118 elements, a library of more than 180 prebuilt molecules,
real property calculations (force fields, GFN2-xTB, PM7 and B3LYP, molecular dynamics and docking) and
a quantum-chemistry workspace that runs Gaussian-style calculations: Hartree–Fock, 35 functionals, MP2
and coupled cluster; optimisations, transition states, reaction paths and scans; IR, Raman, NMR and
UV-Vis spectra. With the same method and basis set its energies agree with Gaussian 16's to within
10⁻⁵ hartree on 28 reference cases. A built-in manual explains how to use it and the science behind
it, and a local AI assistant answers by calling the same tools. It runs entirely on your computer,
with no network access at runtime, in 12 languages.

* **Try it first:** MoleculeForge Lite, a free trial, runs in your browser at
  **https://moleculeforge.github.io** and on Android; see
  [below](#try-it-moleculeforge-lite-web-and-android).
* **For users:** see [docs/USER_GUIDE.md](docs/USER_GUIDE.md).
* **For developers:** see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [BUILD_LOG.md](BUILD_LOG.md).
* **Scientific validation:** see [docs/VALIDATION_REPORT.md](docs/VALIDATION_REPORT.md).
* **The game:** Molecular Alchemy Lab, a chemistry game on the same simulator, in Thai and English;
  see [below](#the-game-molecular-alchemy-lab).
* **What changed in each version:** see [CHANGELOG.md](CHANGELOG.md).
* **Licences:** MoleculeForge is MIT-licensed. Bundled third-party components keep their own licences; see [LICENSES/THIRD_PARTY_NOTICES.md](LICENSES/THIRD_PARTY_NOTICES.md).
  One of them, geomeTRIC (the Quantum workspace's geometry optimiser), adds to its BSD licence a
  condition that it may not be included in datasets for training AI or machine-learning models;
  whoever redistributes the installers passes that condition on.

## Install

Download the installer for your system from the GitHub **Releases** page: the `-setup.exe` (or
`.msi`) for Windows, the `.dmg` for macOS (Apple silicon or Intel, macOS 14 or later), the `.deb` or
`.AppImage` for Linux. Each installer already contains the calculation engines, the data and the
language model; there is nothing else to set up and the app never goes online. The macOS and Linux
installers are larger than GitHub's 2 GB limit per file, so they are published in two parts that are
joined with one command before installing. The installers are not code-signed, so Windows and macOS
ask for confirmation on first launch. On Windows, installing can take several minutes. Windows
installers cannot exceed 2 GB, so they bundle a smaller model. The
[user guide](docs/USER_GUIDE.md#installing) covers all of this step by step.

## Try it: MoleculeForge Lite (web and Android)

MoleculeForge Lite is the trial edition: the same interface running on a chemistry engine compiled to
WebAssembly (RDKit, the same release as the desktop app, plus OpenChemLib's MMFF94), entirely on the
device. It draws, validates and repairs structures live, computes descriptors, MMFF94 geometries,
shape and surface areas, and includes the periodic table and the molecule library (saved molecules
stay in the browser or app). Molecular dynamics, docking, quantum chemistry (GFN2-xTB, PM7, DFT and the Quantum workspace),
the AI assistant, PDF reports and InChI/XYZ/PDB import are desktop-only; the trial shows where each
one would be and links to the download. It works on phones (touch drawing, pinch zoom).

* **Web:** published by [.github/workflows/pages.yml](.github/workflows/pages.yml) to the
  repository's GitHub Pages site (`https://<owner>.github.io/<repository>/`; one-time setup:
  *Settings > Pages > Source: GitHub Actions*). It can be installed from the browser and then works
  offline. The page requests nothing from any other site. A shared link shows the app's name,
  description and icon, and the short address `https://<owner>.github.io` forwards to it (see
  [Short address](#short-address)).
* **Android 8.0 or newer:** the `.apk` on the Releases page (and the `.aab` for Google Play). The app
  has no internet permission at all.

## The game: Molecular Alchemy Lab

A chemistry game in the workbench's own 3D editor, in Thai and English. You build a molecule atom by
atom; the game checks it by the 15 rules of its own chemistry core, settles it into shape and asks
for one calculation about it (molar mass, formal charge, polarity, unsaturation or bond enthalpies),
as a puzzle or as a formula. Then it scores it: every molecule is worth between 1 and 1000 points (water
30, caffeine 584), attempts that do not hold together, hints and a skipped calculation cost a few per
cent each, and a formula that is right the first time adds some. There are five ways to play: a
sandbox that never counts for the monthly table, a story clinic with twelve visitors, a daily mystery
with six clues, eight sticker albums and a monthly ranked arena. The Codex keeps what you have found
of its 167 molecules, and each of them can stand in a small 3D lab that you furnish yourself.

* **Alone, with no server:** press *Play* (Ctrl+7). All five ways to play work offline, on this
  device, and the desktop app, MoleculeForge Lite and the Android app still make no network requests
  whatsoever. There are no accounts, and you race against your own earlier months.
* **With other people:** someone hosts `server/`, which serves the built web app and announces its
  API in the page itself. Then there are accounts, monthly tables of chemists and schools, medals,
  certificates, tips from the best three and visits to other labs. The page never looks for a server
  that has not announced itself.

With Node.js 22.18 or newer and pnpm, this builds the page and starts the server, without any
configuration:

```
pnpm install && pnpm --dir ui build:lite && pnpm --dir server start
```

It listens on `http://127.0.0.1:8787` with an embedded SQLite database, the ranking in memory and
mail in a development outbox at `/api/dev/outbox` (which does not exist when `NODE_ENV=production`).
Environment variables switch it to PostgreSQL, Redis, real mail and sign-in with Google, Microsoft or
Apple; [.env.example](.env.example) lists them all. For development with the UI's own server, run
`pnpm --dir server start` and `pnpm --dir ui dev:game` side by side.

The game's rules, chemistry constants and scoring live in `shared/`, which the client and the server
import alike. The client sends a drawing and an answer. The server works out the score itself, and it
takes the elapsed time, the hints and the first try from its own record of the single-use challenge it
gave out, so a client cannot award itself anything.

The server keeps what the game needs and nothing else. For an account: the chemist name, the email
address, the school if one was given, a password hash (or the identity that Google, Microsoft or Apple
confirms), the settings, the lab and the results. For a guest: the results, under a random number, for
60 days. Network addresses only serve to limit requests and never reach the database. Whoever hosts a
server for others is responsible for this data, and for telling the players about it.

## Build from source

### Prerequisites

| Tool | Version | Used for |
|---|---|---|
| Rust | ≥ 1.90 | desktop shell (Tauri 2) |
| Node.js + pnpm | Node ≥ 20 (≥ 22.18 for the game server), pnpm ≥ 9 | UI, game server |
| uv | ≥ 0.13.13 (it downloads Python 3.12.16) | compute sidecar |
| CMake + a C++ compiler | CMake ≥ 3.24 | building `llama-server` |
| Linux only | `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev spirv-headers` (+ Vulkan headers for GPU builds) | Tauri / llama.cpp |

### Steps

```bash
pnpm install
```

The sidecar runs on uv's own build of CPython (python-build-standalone) at the version the release
pins, never on a Python the system has:

```bash
(cd compute && uv sync --all-groups --managed-python --python 3.12.16)
```

```bash
python3 scripts/fetch_engines.py
```

On Windows, then leave out the engine files that are never loaded (elsewhere this does nothing):

```bash
python3 scripts/slim_engines.py --platform windows-x64
```

```bash
(cd compute && uv run pyinstaller packaging/moleculeforge-compute.spec --noconfirm)
```

The licence notices come after the freeze: besides the bundled packages and engines, they list the
libraries built into the sidecar's Python interpreter that the frozen sidecar ships. The script
stops if the virtualenv's interpreter is not uv's CPython 3.12.

```bash
compute/.venv/bin/python scripts/collect_licenses.py
```

```bash
compute/.venv/bin/python scripts/stage_resources.py
```

```bash
pnpm tauri build
```

On Linux, build the `.deb` with `pnpm tauri build --bundles deb` and the AppImage with the script
below. Tauri's own AppImage step runs linuxdeploy over the bundled engines, which fails on
libraries that are only resolved at runtime. The script builds the AppImage without the payload,
adds the payload, and packs it again.

```bash
compute/.venv/bin/python scripts/build_appimage.py
```

`fetch_engines.py` downloads and verifies everything pinned in `scripts/engines.lock.json`: xtb,
MOPAC, Vina, llama.cpp (built from source), the model and the report fonts. To regenerate the data
sets, run `scripts/build_elements.py` (needs the `data` dependency group) and
`scripts/build_library.py`. Installers for all three operating systems are built by
`.github/workflows/release.yml`; pushing a tag such as `v1.0.0` also publishes them as a GitHub
release (`scripts/release_assets.py` splits files of 2 GB or more and writes the release notes).
Raise the version in every file that `scripts/release_guard.py` lists before tagging, or the
release stops before anything is built.
On Windows, llama.cpp is built with clang and Ninja (`choco install ninja llvm`) and needs the
Vulkan SDK version that the release workflow installs (older Windows SDKs keep SPIRV-Headers' CMake
package where CMake does not look); on macOS, set `MACOSX_DEPLOYMENT_TARGET=14.0`.

### Run in development

```bash
pnpm tauri dev
```

A debug build of the shell runs the sidecar from `compute/.venv`. To work on the UI in a browser,
start the development bridge and Vite. The bridge is a loopback WebSocket with a per-session token,
and production builds compile it out.

```bash
node ui/scripts/dev-bridge.mjs --port 8765
```

```bash
pnpm --dir ui dev
```

Then open the URL the bridge prints.

### MoleculeForge Lite (web trial and Android app)

```bash
pnpm --dir ui build:lite           # → ui/dist-lite (serve it with: pnpm --dir ui preview:lite)
pnpm --dir ui dev:lite             # development server on http://127.0.0.1:5174
```

The Android app wraps `ui/dist-lite` (build it first). With JDK 17 or newer and the Android SDK
(`ANDROID_HOME`), from `android/`:

```bash
./gradlew assembleRelease bundleRelease
```

The APK is signed when `MF_ANDROID_KEYSTORE`, `MF_ANDROID_KEYSTORE_PASSWORD`, `MF_ANDROID_KEY_ALIAS`
and `MF_ANDROID_KEY_PASSWORD` are set (local builds). In CI the build job never sees the key: it
builds unsigned files, and a separate signing job signs them with the repository secrets (see
[Security](#security) for creating the key). After changing an Android dependency, refresh the
lockfile with `./gradlew :app:dependencies --write-locks` and the checksums Gradle verifies every
download against with `GRADLE_USER_HOME="$(mktemp -d)" ./gradlew --write-verification-metadata sha256 :app:lintRelease :app:assembleRelease :app:bundleRelease :app:assembleDebug :app:assembleDebugAndroidTest`.
The empty Gradle home makes Gradle download everything, as a fresh CI machine does; with a warm
cache some files would be missing from the list. Review the new entries in
`android/gradle/verification-metadata.xml` before committing. The launcher and web-app icons come from
the desktop icon: `compute/.venv/bin/python scripts/gen_app_icons.py`.

#### Short address

`org-site/index.html` is the whole site at the organization's address, `https://moleculeforge.github.io`.
It forwards to the web trial at `/MoleculeForge/`. The same page at `moleculeforge/index.html`
catches the address typed in lower case, because GitHub Pages paths are case-sensitive. A shared
link shows the trial's name, description and icon. The page runs no scripts, because it shares the
trial's origin and so its browser storage. It is published from a separate repository,
`moleculeforge/moleculeforge.github.io`, which holds a copy of `org-site/` (`.nojekyll` makes
GitHub Pages publish the files exactly as they are). To set it up, create that repository with a
README, choose *Settings > Pages > Build and deployment > Source: Deploy from a branch*, branch
`main`, folder `/ (root)`, and copy the files of `org-site/` into it.
`tests/unit/ui/org-site.test.ts` checks the page.

## Tests

| Suite | Command |
|---|---|
| UI unit (Vitest) | `pnpm --dir ui test` |
| UI types, lint, i18n coverage | `pnpm --dir ui typecheck && pnpm --dir ui lint && pnpm --dir ui i18n:check` |
| Compute unit, integration, §8 chemistry validation (pytest) | `cd compute && uv run pytest -m "not slow"` |
| Compute lint and types | `cd compute && uv run ruff check mfcompute ../scripts ../tests && uv run mypy mfcompute` |
| Local assistant (slow, CPU) | `cd compute && uv run pytest -m slow` |
| Shell (Rust) | `cd app-shell/src-tauri && cargo test` |
| End to end (Playwright) + accessibility (axe) | `pnpm --dir ui e2e` |
| Lite engine: parity with the desktop engine (Vitest, part of the UI suite) | `pnpm --dir ui exec vitest run ../tests/unit/lite` |
| Lite end to end: desktop and phone sizes, offline, accessibility | `pnpm --dir ui build:lite && pnpm --dir ui e2e:lite` |
| Android: lint, build, instrumented test on a device or emulator | `cd android && ./gradlew lintRelease assembleRelease connectedDebugAndroidTest` |
| Game rules and server: chemistry, scoring, accounts, seasons, adapters, red team (Vitest) | `pnpm --dir server test` |
| Game screens, bridge, sound and effects (Vitest, part of the UI suite) | `pnpm --dir ui exec vitest run ../tests/game-ui` |
| Game in a browser: a first visit, every place on two phones, the sizes between a phone and a wide screen, all eight screens in three themes and two languages, sound, and the red-team vectors only a browser can answer | `pnpm --dir ui e2e:game` |
| All 35 red-team vectors and the 15 precision rules, in one run | `node scripts/redteam.mjs` |
| Dependency audit | `osv-scanner scan source --config osv-scanner.toml --lockfile compute/uv.lock --lockfile pnpm-lock.yaml --lockfile app-shell/src-tauri/Cargo.lock --lockfile android/app/gradle.lockfile` |
| Validation report | `compute/.venv/bin/python scripts/validation_report.py` |
| Installed app: cold start and offline socket audit | `xvfb-run -a compute/.venv/bin/python scripts/launch_check.py --binary /usr/bin/moleculeforge` |

## Security

The desktop app, the web trial and the Android app have no accounts and make no network requests at
run time; the game played on them is offline too. Accounts and global rankings exist only where
somebody hosts `server/` and serves the page from it. Every edition treats opened files and the
language model's output as untrusted. A summary of the protections:

- **Desktop:** the web view can call four commands (and set its own zoom) and only reaches files
  through native dialogs.
  The compute engine accepts an allowlist of methods with schema-checked, size-limited
  parameters. The window can only show the app itself. The local model server listens on
  `127.0.0.1`, needs a per-session key that never appears on a command line, and has no web UI or
  slots endpoint. The data folder is private to the user.
- **Web trial and Android:** a strict Content Security Policy, no network access in the Android
  app, a message bridge limited to the app's own origin, and no running inside another site's
  frame.
- **Game server:** passwords are hashed with Argon2id. Access tokens last 15 minutes; the refresh
  token lives in an HttpOnly cookie, is replaced at every use, and ends the whole session when an old
  one turns up again. The code in the sign-up mail works only in the browser that asked for it.
  Scores, times, hints and first tries come from the server's own single-use challenges, never from
  the client. Guest passes and certificates are signed, and signatures are compared with
  `crypto.timingSafeEqual`. Every route is limited per network address (IPv6: per /64), sign-ins per
  account and mail per address. In production the server refuses to start without its three secrets
  and an `https://` address, and the development outbox does not exist. Thirty-five red-team vectors
  (`node scripts/redteam.mjs`) run in CI, the server's on SQLite, PostgreSQL and Redis.
- **CI/CD:** read-only tokens for everything that runs third-party code, every Action pinned to
  a commit, the Android key used only in a signing job that runs no third-party code, and
  checksums for every downloaded tool, engine and model.
- **Bundled engines:** every third-party file that ships in an installer is pinned. Vina and
  micromamba are pinned by SHA-256, llama.cpp by commit (`scripts/engines.lock.json`), and the
  conda packages of xtb and MOPAC by exact URL and SHA-256 (`scripts/conda-lock/`). Release builds
  fetch and check all of these every time and cache only the compiled llama.cpp, keyed by its
  pinned commit. Other builds check whatever is already on disk against the pins. After changing an engine
  version, run `python3 scripts/lock_conda_engines.py --micromamba engines/.tools/micromamba` and
  update the hashes in the lock file. Android dependencies are checksum-verified by Gradle.
- **Releases:** a tag is released only if it is `vX.Y.Z`, points to a commit on `main`, is newer
  than every published release, has not been published before and is the version that every file
  of the code states (`scripts/release_guard.py`), and only once the tests have passed on every
  platform against the sidecar its installers contain.
  Published files are never replaced; to fix a release, publish a new version.
- **Assistant:** requests to make, obtain or weaponise hazardous substances are declined before
  the model sees them, in each of the 12 interface languages, in any wording or word order, also when split over
  two messages, when the substance is only open as a structure or under its name, or when the open
  molecule's name itself asks for it. A name from a file reaches the model as quoted data, never as
  instructions. An answer runs at most eight tools, with docking at most once.

### Android signing key

Create the key **on your own computer**, never in a cloud workspace or a chat, and keep the
file and password somewhere safe (a password manager). Every future update must be signed with
it. `keytool` is part of every Java JDK and of Android Studio:

```bash
keytool -genkeypair -keystore moleculeforge-release.jks -alias moleculeforge -keyalg RSA -keysize 4096 -validity 10000
```

Then store it as four repository secrets with the GitHub CLI (or in *Settings > Secrets and
variables > Actions*). The password is the one keytool asked for; PKCS12 keystores use the same
password for the key:

```bash
base64 < moleculeforge-release.jks | gh secret set ANDROID_KEYSTORE_BASE64
```

```bash
gh secret set ANDROID_KEYSTORE_PASSWORD
```

```bash
gh secret set ANDROID_KEY_PASSWORD
```

```bash
gh secret set ANDROID_KEY_ALIAS --body moleculeforge
```

Without these secrets each build is signed with a key made for that build alone, so installed
copies cannot be updated in place. The signing job refuses any key listed in
`android/signing/compromised-certificates.txt`, including the one created during development
in a chat session (security review F-01). If a key is ever exposed, add its certificate's
SHA-256 fingerprint there (`keytool -list -v -keystore <file>`) and create a new key.

### Running the security checks

CI runs all of these on every push (`.github/workflows/ci.yml`, job `dependency-audit`):

| Check | Command |
|---|---|
| Known vulnerabilities in every lockfile | `osv-scanner scan source --config osv-scanner.toml --lockfile compute/uv.lock --lockfile pnpm-lock.yaml --lockfile app-shell/src-tauri/Cargo.lock --lockfile android/app/gradle.lockfile` |
| Secrets in the repository and its history | `gitleaks git --no-banner --redact --log-opts="--full-history HEAD" .` |
| GitHub Actions workflows | `uvx zizmor==1.33.1 --offline .github/workflows` |
| npm and Python advisories | `pnpm audit` and `cd compute && uv export --frozen --no-hashes --all-extras --no-emit-project > /tmp/req.txt && uvx pip-audit -r /tmp/req.txt --no-deps --disable-pip` |
| Python static analysis | `uvx bandit -r compute/mfcompute scripts -x '*/tests/*'` |

Security regression tests are part of the normal suites: `tests/unit/compute/test_security_hardening.py`,
`test_signing_guard.py`, `test_engine_pins.py`, `test_release_guard.py`, `test_format_injection.py`
and `test_assistant_hardening.py` (all in `tests/unit/compute/`), `tests/unit/ui/security.test.ts`,
`redteam.test.ts` and `org-site.test.ts`, `tests/e2e-lite/framing.spec.ts`, the import and export tests in
`tests/unit/lite/server.test.ts`, and the Rust tests in `app-shell/src-tauri/src/{navigation,files,sidecar}.rs`.

### Repository settings (only the owner can apply these)

The workflows guard every release made from now on, but older commits carry older workflow
files, and anyone who can push can still run those. These settings close that gap:

1. *Settings → Rules → Rulesets → New tag ruleset*: target `v*`; restrict creations, updates
   and deletions to repository admins; block force pushes.
2. *Settings → Rules → Rulesets → New branch ruleset* for `main`: require a pull request and the
   CI checks before merging.
3. *Settings → Actions → General*: allow only actions pinned to a full commit SHA. The current
   workflows already comply, and older commits that use version tags can then no longer run.
4. *Settings → General → Releases*: turn on release immutability where it is offered, so a
   published release can never be changed.
5. *Settings → Environments → github-pages*: optionally add yourself as a required reviewer, so
   no push publishes the web trial without your approval.

### Things to know

- **Language models:** a `.gguf` file is parsed by native code (llama.cpp). Load only models from
  sources you trust; the bundled model's checksum is verified at build time.
- **Web trial origin:** the trial is served from `<owner>.github.io`. Every GitHub Pages site of
  the account or organization that owns the repository shares that origin, including its browser
  storage. Keep that owner for MoleculeForge alone: the only other site on it should be the
  [short address](#short-address), which runs no scripts. Or serve the trial from its own domain
  (*Settings > Pages > Custom domain*).
- **Reporting a vulnerability:** use the repository's *Security > Report a vulnerability* page
  (private vulnerability reporting), not a public issue.

## Repository layout

```
app-shell/   Tauri 2 shell (Rust): window, IPC allowlist, sidecar lifecycle, file dialogs
ui/          React + TypeScript UI: design system, features, locales (ICU), typed IPC client;
             ui/src/lite: MoleculeForge Lite's WebAssembly engine (same JSON-RPC methods, Web Worker)
android/     Android app (Kotlin): a WebView around the Lite build, no network permission
compute/     Python sidecar (mfcompute): chem/, sim/, data/, ai/, JSON-RPC server, PyInstaller spec
data/        elements.json (118), molecules/ (prebuilt library), knowledge/ (assistant references)
scripts/     engine fetching, data builds, licence collection, staging, AppImage assembly,
             validation report, installed-app launch check
shared/      the game's chemistry constants, precision rules, scoring and API types, and its molecule
             catalogue (shared/data/catalog.json), imported by the client and the server alike
server/      the game server (Node, no framework): accounts, scoring, seasons, rankings, medals,
             certificates; SQLite or PostgreSQL, an in-process ranking or Redis
tests/       unit/ (lite/: parity with the desktop engine), integration/, chem-validation/, e2e/, e2e-lite/,
             game/ and chem-precision/ (the game's rules), game-ui/, redteam/, e2e-game/
docs/        architecture, user guide, validation report, adding a locale, the game's specification
org-site/    the short address https://moleculeforge.github.io: one page that forwards to the web trial
LICENSES/    third-party licence texts (generated by scripts/collect_licenses.py)
```
