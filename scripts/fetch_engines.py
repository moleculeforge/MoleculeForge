#!/usr/bin/env python3
"""Fetch, build and verify the third-party engines that MoleculeForge bundles.

Everything pinned in ``scripts/engines.lock.json`` is materialised under
``engines/<platform>/`` (and the language model under ``data/models/``) so the
packaged application never touches the network at runtime.

Usage::

    python3 scripts/fetch_engines.py                # all components
    python3 scripts/fetch_engines.py --only model   # one component
    python3 scripts/fetch_engines.py --only xtb mopac vina llama
    python3 scripts/fetch_engines.py --only fonts   # report fonts (WOFF -> TTF)

Only the Python standard library is used so this runs before any virtualenv
exists (CI bootstrap, fresh clones).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCK = json.loads((ROOT / "scripts" / "engines.lock.json").read_text(encoding="utf-8"))


def platform_key() -> str:
    system = platform.system().lower()
    machine = platform.machine().lower()
    arch = "arm64" if machine in ("arm64", "aarch64") else "x64"
    if system == "linux":
        return f"linux-{arch}"
    if system == "darwin":
        return f"macos-{arch}"
    if system == "windows":
        return f"windows-{arch}"
    raise SystemExit(f"unsupported platform: {system}/{machine}")


CONDA_SUBDIR = {
    "linux-x64": "linux-64",
    "linux-arm64": "linux-aarch64",
    "macos-x64": "osx-64",
    "macos-arm64": "osx-arm64",
    "windows-x64": "win-64",
}


def log(msg: str) -> None:
    print(f"[fetch-engines] {msg}", flush=True)


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


# Security review F-25: every third-party file that ends up in the installers, or that runs while
# they are built, is pinned in engines.lock.json (SHA-256, llama.cpp commit) or scripts/conda-lock
# (exact conda packages with their SHA-256). Downloads are checked before use, and what is already
# on disk (a previous run, a CI cache) is checked again on every run.


def verify_sha256(path: Path, expected: str, what: str) -> None:
    """Fail unless ``path`` has the SHA-256 pinned for it."""
    actual = sha256_of(path)
    if actual != expected:
        raise SystemExit(f"{what}: SHA-256 is {actual}, but {expected} is pinned; refusing to use it")


def conda_lock_file(name: str, plat: str) -> Path:
    return ROOT / "scripts" / "conda-lock" / f"{name}-{CONDA_SUBDIR[plat]}.txt"


def read_conda_lock(path: Path) -> dict[str, str]:
    """``url -> sha256`` of every package in an explicit environment written by lock_conda_engines.py."""
    pins: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith(("#", "@")):
            continue
        url, sep, digest = line.partition("#sha256:")
        if not sep or len(digest) != 64 or not url.startswith("https://conda.anaconda.org/"):
            raise SystemExit(f"{path.name}: not a pinned conda-forge package: {line!r}")
        pins[url] = digest
    if not pins:
        raise SystemExit(f"{path.name}: no packages")
    return pins


def conda_prefix_problems(prefix: Path, pins: dict[str, str]) -> list[str]:
    """How an installed conda prefix differs from its lock (empty when it matches exactly).

    The package records in conda-meta could be rewritten together with a file, so release builds
    do not rely on this: they install the conda engines afresh from the lock (release.yml caches
    only the compiled llama.cpp)."""
    installed: dict[str, str] = {}
    files_changed: list[str] = []
    for record_path in sorted((prefix / "conda-meta").glob("*.json")):
        record = json.loads(record_path.read_text(encoding="utf-8"))
        installed[str(record.get("url") or record_path.name)] = str(record.get("sha256") or "")
        # Every installed file against its package record (files trimmed after install are skipped).
        for entry in record.get("paths_data", {}).get("paths", []):
            path = prefix / str(entry.get("_path", ""))
            expected = entry.get("sha256_in_prefix") or entry.get("sha256")
            if expected and path.is_file() and sha256_of(path) != expected:
                files_changed.append(f"file differs from its package: {entry['_path']}")
    problems = [f"not in the lock: {url}" for url in sorted(set(installed) - set(pins))]
    problems += [f"missing: {url}" for url in sorted(set(pins) - set(installed))]
    problems += [f"SHA-256 differs: {url}" for url in sorted(set(pins) & set(installed)) if pins[url] != installed[url]]
    return problems + files_changed


def git_head(src: Path) -> str:
    return subprocess.run(["git", "-C", str(src), "rev-parse", "HEAD"], capture_output=True, text=True,
                          check=True).stdout.strip()


def download(url: str, dest: Path, expected_size: int | None = None, attempts: int = 5) -> None:
    """Resumable download with retries and exponential backoff."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(1, attempts + 1):
        try:
            have = part.stat().st_size if part.exists() else 0
            request = urllib.request.Request(url, headers={"User-Agent": "moleculeforge-build"})
            if have:
                request.add_header("Range", f"bytes={have}-")
            with urllib.request.urlopen(request, timeout=60) as resp:
                mode = "ab" if have and resp.status == 206 else "wb"
                with part.open(mode) as fh:
                    shutil.copyfileobj(resp, fh, length=1 << 20)
            if expected_size is not None and part.stat().st_size != expected_size:
                raise OSError(f"size mismatch {part.stat().st_size} != {expected_size}")
            part.replace(dest)
            return
        except Exception as exc:
            wait = 2 ** attempt
            log(f"download attempt {attempt} failed ({exc}); retrying in {wait}s")
            time.sleep(wait)
    raise SystemExit(f"failed to download {url}")


def model_spec(plat: str) -> dict[str, object]:
    """The model bundled for a platform: the default, unless engines.lock.json overrides it."""
    return {**LOCK["model"], **LOCK.get("modelByPlatform", {}).get(plat, {})}


def fetch_model(plat: str) -> None:
    spec = model_spec(plat)
    dest = ROOT / "data" / "models" / spec["file"]
    if dest.exists() and dest.stat().st_size == spec["size"] and sha256_of(dest) == spec["sha256"]:
        log(f"model already present and verified: {dest.name}")
        return
    url = f"https://huggingface.co/{spec['repo']}/resolve/{spec['revision']}/{spec['file']}"
    log(f"downloading model {spec['file']} ({spec['size'] / 1e9:.2f} GB)")
    download(url, dest, expected_size=spec["size"])
    actual = sha256_of(dest)
    if actual != spec["sha256"]:
        dest.unlink()
        raise SystemExit(f"model sha256 mismatch: {actual}")
    log("model verified")


def woff_to_ttf(woff: bytes) -> bytes:
    """Convert a WOFF 1.0 font to a plain sfnt (TTF) using only the standard library."""
    signature, flavor, _length, num_tables = struct.unpack(">4sIIH", woff[:14])
    if signature != b"wOFF":
        raise ValueError("not a WOFF 1.0 font")
    tables = []
    for i in range(num_tables):
        tag, offset, comp_len, orig_len, checksum = struct.unpack(">4sIIII", woff[44 + 20 * i: 64 + 20 * i])
        raw = woff[offset: offset + comp_len]
        data = zlib.decompress(raw) if comp_len < orig_len else raw
        if len(data) != orig_len:
            raise ValueError(f"table {tag!r} has the wrong length")
        tables.append((tag, checksum, data))
    tables.sort(key=lambda t: t[0])
    entry_selector = max(0, num_tables.bit_length() - 1)
    search_range = (1 << entry_selector) * 16
    header = struct.pack(">IHHHH", flavor, num_tables, search_range, entry_selector, num_tables * 16 - search_range)
    offset = 12 + 16 * num_tables
    directory, body, head_offset = b"", b"", None
    for tag, checksum, data in tables:
        if tag == b"head":
            head_offset = offset + 8  # checkSumAdjustment
        directory += struct.pack(">4sIII", tag, checksum, offset, len(data))
        padded = data + b"\0" * (-len(data) % 4)
        body += padded
        offset += len(padded)
    font = bytearray(header + directory + body)
    if head_offset is not None:
        font[head_offset:head_offset + 4] = b"\0\0\0\0"
        total = sum(struct.unpack(f">{len(font) // 4}I", bytes(font))) & 0xFFFFFFFF
        font[head_offset:head_offset + 4] = struct.pack(">I", (0xB1B0AFBA - total) & 0xFFFFFFFF)
    return bytes(font)


def fetch_fonts() -> None:
    """PDF report fonts (OFL-1.1): IBM Plex Sans for Latin (Vietnamese included), Greek and Cyrillic,
    IBM Plex Sans Thai for Thai, and IBM Plex Sans JP, KR and SC for Japanese, Korean and Chinese
    (Han characters in each language's forms)."""
    dest = ROOT / "data" / "fonts"
    for spec in LOCK["fonts"]:
        if all((dest / name).exists() for name in spec["files"]) and (dest / "OFL.txt").exists():
            log(f"{spec['name']} already present")
            continue
        with tempfile.TemporaryDirectory() as tmp:
            tarball = Path(tmp) / "fonts.tgz"
            download(spec["tarball"], tarball)
            actual = sha256_of(tarball)
            if actual != spec["sha256"]:
                raise SystemExit(f"{spec['name']} package sha256 mismatch: {actual}")
            dest.mkdir(parents=True, exist_ok=True)
            with tarfile.open(tarball) as tar:
                for ttf_name, member in spec["files"].items():
                    extracted = tar.extractfile(member)
                    if extracted is None:
                        raise SystemExit(f"{member} missing from the {spec['name']} package")
                    (dest / ttf_name).write_bytes(woff_to_ttf(extracted.read()))
                license_file = tar.extractfile(spec["licenseFile"])
                if license_file is None:
                    raise SystemExit(f"licence missing from the {spec['name']} package")
                text = license_file.read()
            # Every IBM Plex family ships the same OFL text; one copy serves them all, but a family
            # with a different licence must not silently share it.
            licence = dest / "OFL.txt"
            if licence.exists() and licence.read_bytes() != text:
                raise SystemExit(f"{spec['name']} has a licence text that differs from data/fonts/OFL.txt")
            licence.write_bytes(text)
        log(f"{spec['name']} written to {dest.relative_to(ROOT)}")


def micromamba(plat: str) -> Path:
    tools = ROOT / "engines" / ".tools"
    exe = tools / ("micromamba.exe" if plat.startswith("windows") else "micromamba")
    subdir = CONDA_SUBDIR[plat]
    spec = LOCK["micromamba"]
    if exe.exists():
        if sha256_of(exe) == spec["binary_sha256"][subdir]:
            return exe
        log("micromamba does not match its pinned SHA-256; fetching it again")
        exe.unlink()
    url = spec["source"].format(subdir=subdir)
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "micromamba.tar.bz2"
        download(url, archive)
        verify_sha256(archive, spec["sha256"][subdir], f"micromamba {subdir} archive")
        with tarfile.open(archive) as tar:
            member_name = "Library/bin/micromamba.exe" if plat.startswith("windows") else "bin/micromamba"
            member = tar.getmember(member_name)
            member.name = exe.name
            tools.mkdir(parents=True, exist_ok=True)
            tar.extract(member, tools, filter="data")
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    verify_sha256(exe, spec["binary_sha256"][subdir], f"micromamba {subdir}")
    return exe


# conda-forge's Apple-silicon builds of xtb 6.8.0 and tblite 0.8.0 link Apple's Accelerate framework
# instead of the OpenBLAS their packages depend on (their Intel-Mac builds, MOPAC and the other
# libraries in the prefix use OpenBLAS). Accelerate's legacy Fortran interface returns single-precision
# function results as doubles, the f2c convention, where gfortran-compiled code expects a float. xtb's
# geometry optimiser works partly in single precision, so it takes wrong steps and fails for drug-sized
# molecules. Those libraries are pointed at the prefix's OpenBLAS instead, which exports the same
# BLAS and LAPACK routines.
ACCELERATE = "/System/Library/Frameworks/Accelerate.framework/Versions/A/Accelerate"
PREFIX_LAPACK = "@rpath/liblapack.3.dylib"
MODIFIED_NOTE = Path("share") / "licenses" / "MODIFIED-BY-MOLECULEFORGE.txt"


def run_tool(cmd: list[str]) -> str:
    """Run a developer tool, keeping its output out of the log unless it fails."""
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"{cmd[0]} failed on {cmd[-1]}: {(result.stderr or result.stdout).strip()}")
    return result.stdout


def linked_libraries(path: Path) -> list[str]:
    """The install names a Mach-O file loads (``otool -L``; a library's own name comes first)."""
    lines = run_tool(["otool", "-L", str(path)]).splitlines()[1:]
    return [line.strip().rsplit(" (compatibility version", 1)[0] for line in lines if line.strip()]


def is_macho(path: Path) -> bool:
    with path.open("rb") as fh:
        return fh.read(4) in (b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")  # 64-bit, universal


def relink_accelerate(prefix: Path) -> list[str]:
    """Point the files in a macOS prefix that link Accelerate at the prefix's OpenBLAS instead.

    Only the library they load changes. Each file is signed again ad hoc, as micromamba does after it
    edits a binary, and conda-meta records the result as the file's sha256_in_prefix, as micromamba
    records its own edits, so conda_prefix_problems still checks every file. The libraries are LGPL,
    so the change is described in share/licenses for the third-party notices. Returns the relinked
    paths, relative to the prefix; a prefix that was already relinked returns none."""
    candidates = sorted((prefix / "lib").glob("*.dylib")) + sorted((prefix / "bin").glob("*"))
    targets = [p for p in candidates if p.is_file() and not p.is_symlink() and is_macho(p)
               and ACCELERATE in linked_libraries(p)]
    if not targets:
        return []
    if not (prefix / "lib" / "liblapack.3.dylib").exists():
        raise SystemExit(f"{targets[0].name} links Accelerate, but {prefix} has no OpenBLAS to link it to")
    for path in targets:
        # Edited as a copy: an installed file can be a hard link into micromamba's package cache.
        work = path.with_name(path.name + ".relinking")
        shutil.copy2(path, work)
        run_tool(["install_name_tool", "-change", ACCELERATE, PREFIX_LAPACK, str(work)])
        os.replace(work, path)
        run_tool(["codesign", "--force", "--sign", "-", str(path)])
        if ACCELERATE in linked_libraries(path):
            raise SystemExit(f"{path} still links Accelerate after install_name_tool")
    relinked = {p.relative_to(prefix).as_posix(): sha256_of(p) for p in targets}
    by_file = {p.resolve(): relinked[p.relative_to(prefix).as_posix()] for p in targets}
    origins: dict[str, str] = {}
    for record_path in sorted((prefix / "conda-meta").glob("*.json")):
        record = json.loads(record_path.read_text(encoding="utf-8"))
        changed = False
        for entry in record.get("paths_data", {}).get("paths", []):
            # A relinked library, or a symbolic link to one (libxtb.dylib -> libxtb.6.dylib), whose
            # recorded hash is that of the file it points to.
            path = prefix / str(entry.get("_path", ""))
            if path.is_file() and path.resolve() in by_file:
                entry["sha256_in_prefix"] = by_file[path.resolve()]
                changed = True
                if entry["_path"] in relinked:
                    origins[entry["_path"]] = f"conda-forge {record['name']} {record['version']} ({record.get('build', '?')})"
        if changed:
            record_path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    if unrecorded := sorted(set(relinked) - set(origins)):
        raise SystemExit(f"relinked files that no package in {prefix} installed: {unrecorded}")
    note = prefix / MODIFIED_NOTE
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text(
        f"MoleculeForge changed these files on {time.strftime('%Y-%m-%d', time.gmtime())}, with scripts/fetch_engines.py:\n\n"
        + "".join(f"- {path}, from {origins[path]}\n" for path in sorted(relinked))
        + f"\nEach now loads {PREFIX_LAPACK}, the OpenBLAS library installed beside it, in place of\n"
        f"Apple's Accelerate framework ({ACCELERATE}), and was signed again\n"
        "ad hoc. Nothing else in them changed: the original files are in the conda-forge packages named\n"
        "above, and the change is made by running install_name_tool -change on them.\n",
        encoding="utf-8")
    return sorted(relinked)


def fetch_conda_engine(plat: str, name: str) -> None:
    """Install a conda-forge packaged engine (xtb, mopac) into engines/<plat>/<name> from its lock.

    The packages are exactly those listed, with their SHA-256, in scripts/conda-lock: micromamba
    refuses any other bytes, and a prefix that is already there (from a previous run or a CI cache)
    is compared with the lock and installed again if it differs. On macOS, libraries that link
    Apple's Accelerate are then relinked to the prefix's OpenBLAS (relink_accelerate)."""
    lock_file = conda_lock_file(name, plat)
    if not lock_file.is_file():
        raise SystemExit(f"no conda lock for {name} on {plat}: run scripts/lock_conda_engines.py")
    pins = read_conda_lock(lock_file)
    prefix = ROOT / "engines" / plat / name
    exe = micromamba(plat)
    env = dict(os.environ, MAMBA_ROOT_PREFIX=str(ROOT / "engines" / ".mamba-root"))
    if (prefix / "conda-meta").is_dir():
        problems = conda_prefix_problems(prefix, pins)
        if not problems:
            log(f"{name} prefix present and matches {lock_file.name}")
        else:
            log(f"{name} prefix differs from {lock_file.name} ({problems[0]}); installing it again")
            shutil.rmtree(prefix)
    if not (prefix / "conda-meta").is_dir():
        cmd = [str(exe), "create", "--yes", "--prefix", str(prefix), "--file", str(lock_file)]
        log(f"creating {name} prefix from {lock_file.name}")
        subprocess.run(cmd, check=True, env=env)
        # Trim headers, static archives, import libraries and docs that are never used at runtime
        # (Windows prefixes keep them under Library/).
        for base in (prefix, prefix / "Library"):
            for sub in ("include", "lib/cmake", "lib/pkgconfig", "share/man", "share/doc", "share/info"):
                target = base / sub
                if target.is_dir():
                    shutil.rmtree(target, ignore_errors=True)
        history = prefix / "conda-meta" / "history"
        if history.is_file():
            history.unlink()
        for pattern in ("*.a", "*.lib") if plat.startswith("windows") else ("*.a",):
            for static in prefix.rglob(pattern):
                static.unlink()
        problems = conda_prefix_problems(prefix, pins)
        if problems:
            raise SystemExit(f"{name}: the installed prefix does not match {lock_file.name}: {problems[:3]}")
    if plat.startswith("macos"):
        for path in relink_accelerate(prefix):
            log(f"{name}: {path} relinked from Apple's Accelerate to the prefix's OpenBLAS")
    bundle_conda_licences(exe, prefix, env)


def bundle_conda_licences(exe: Path, prefix: Path, env: dict[str, str]) -> None:
    """Copy each installed package's licence files into <prefix>/share/licenses/conda/<package>/.

    conda keeps them in the package's info/licenses, which is not part of an installed prefix, so
    each package is fetched again (verified against the sha256 recorded in conda-meta) and only its
    info/ directory is read. This is what puts the OpenBLAS, LAPACK and GCC runtime licences next to
    the libraries that ship with the engine.
    """
    for record_path in sorted((prefix / "conda-meta").glob("*.json")):
        record = json.loads(record_path.read_text(encoding="utf-8"))
        dest = prefix / "share" / "licenses" / "conda" / record["name"]
        if dest.is_dir():
            continue
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / record["url"].rsplit("/", 1)[-1]
            download(record["url"], archive)
            if sha256_of(archive) != record["sha256"]:
                raise SystemExit(f"checksum mismatch for {archive.name}")
            unpacked = Path(tmp) / "unpacked"
            subprocess.run([str(exe), "package", "extract", str(archive), str(unpacked)], check=True, env=env,
                           stdout=subprocess.DEVNULL)
            licences = unpacked / "info" / "licenses"
            dest.mkdir(parents=True)
            if licences.is_dir():
                shutil.copytree(licences, dest, dirs_exist_ok=True)
        shipped = sum(1 for p in dest.rglob("*") if p.is_file())
        note = f"{shipped} file(s)" if shipped else "none in the package; collect_licenses.py adds the SPDX text"
        log(f"licences for {record['name']} {record['version']} ({record.get('license', '?')}): {note}")


def fetch_vina(plat: str) -> None:
    url = LOCK["vina"]["assets"].get(plat)
    if url is None:
        log(f"no prebuilt Vina for {plat}; docking will report as unavailable on this platform")
        return
    expected = LOCK["vina"]["sha256"][plat]
    dest = ROOT / "engines" / plat / "vina" / ("vina.exe" if plat.startswith("windows") else "vina")
    if dest.exists():
        if sha256_of(dest) == expected:
            log("vina present and matches its pinned SHA-256")
            return
        log("vina does not match its pinned SHA-256; downloading it again")
        dest.unlink()
    fetched = dest.with_name(dest.name + ".download")
    download(url, fetched)
    verify_sha256(fetched, expected, f"Vina {LOCK['vina']['version']} for {plat}")
    fetched.replace(dest)
    dest.chmod(dest.stat().st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)
    log(f"vina downloaded to {dest} and verified")


def llama_config_digest(plat: str) -> str:
    """SHA-256 of everything that shapes the llama.cpp build besides its source."""
    spec = LOCK["llama_cpp"]
    config = [*spec["cmake_common"], *spec["cmake_platform"].get(plat, []), f"cpu_only={os.environ.get('MF_LLAMA_CPU_ONLY') == '1'}"]
    return hashlib.sha256(json.dumps(config).encode("utf-8")).hexdigest()


def fetch_llama(plat: str, jobs: int) -> None:
    spec = LOCK["llama_cpp"]
    out = ROOT / "engines" / plat / "llama"
    server = out / ("llama-server.exe" if plat.startswith("windows") else "llama-server")
    marker = out / "SOURCE_COMMIT"
    # The marker names the commit and the build configuration, so changing either rebuilds.
    built_from = f"{spec['commit']}\n{llama_config_digest(plat)}\n"
    if server.exists():
        if marker.is_file() and marker.read_text(encoding="utf-8") == built_from:
            log(f"llama-server already built from {spec['tag']} ({spec['commit'][:12]}) with this configuration")
            return
        log("llama-server was not built from the pinned commit and configuration; building it again")
        shutil.rmtree(out)
    src = ROOT / "engines" / ".src" / f"llama.cpp-{spec['tag']}"
    if src.exists() and git_head(src) != spec["commit"]:
        log("llama.cpp source is not the pinned commit; cloning it again")
        shutil.rmtree(src)
    if not src.exists():
        src.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "-c", "core.longpaths=true", "clone", "--depth", "1", "--branch", spec["tag"],
                        spec["repo"], str(src)], check=True)
    # A tag can be moved upstream; the commit cannot (security review F-25).
    head = git_head(src)
    if head != spec["commit"]:
        raise SystemExit(f"llama.cpp {spec['tag']} is commit {head}, not the pinned {spec['commit']}: "
                         "the tag was moved upstream; refusing to build it")
    # MF_LLAMA_BUILD_DIR puts the build tree on a short path (Windows MSBuild paths are limited).
    build = Path(os.environ.get("MF_LLAMA_BUILD_DIR") or src / "build")
    extra = [a.replace("{src}", src.as_posix()) for a in spec["cmake_platform"].get(plat, [])]
    args = ["cmake", "-S", str(src), "-B", str(build), *spec["cmake_common"], *extra]
    if os.environ.get("MF_LLAMA_CPU_ONLY") == "1":
        args = [a for a in args if "VULKAN" not in a and "METAL=ON" not in a]
    log("configuring llama.cpp: " + " ".join(args[1:]))
    subprocess.run(args, check=True)
    subprocess.run(["cmake", "--build", str(build), "--config", "Release", "--target", "llama-server", "-j", str(jobs)], check=True)
    out.mkdir(parents=True, exist_ok=True)
    bin_dir = build / "bin"
    if (bin_dir / "Release").is_dir():
        bin_dir = bin_dir / "Release"
    patterns = ("llama-server", "llama-server.exe", "*.so", "*.dylib", "*.dll", "*.metal", "*.metallib")
    copied = 0
    for pattern in patterns:
        for item in bin_dir.glob(pattern):
            target = out / item.name
            if target.exists() or target.is_symlink():
                target.unlink()
            shutil.copy2(item, target, follow_symlinks=False)  # keep soname symlinks as symlinks
            copied += 1
    for lib in build.rglob("*.so*"):
        target = out / lib.name
        if not target.exists() and not target.is_symlink():
            shutil.copy2(lib, target, follow_symlinks=False)
    if not server.exists():
        raise SystemExit("llama-server binary not produced")
    if plat.startswith("windows"):
        copied += copy_vc_runtime(out)
    marker.write_text(built_from, encoding="utf-8")
    log(f"llama.cpp {spec['tag']} ({spec['commit'][:12]}) built ({copied} files copied to {out})")


def copy_vc_runtime(dest: Path) -> int:
    """Put the Visual C++ runtime (and its OpenMP library) next to binaries built with MSVC.

    llama-server and the ggml back-ends link vcruntime140, msvcp140 and vcomp140 dynamically. These
    are Microsoft's redistributable files, deployed app-locally from the same Visual Studio
    installation that compiled the binaries, so the app runs on PCs without the VC++ redistributable.
    """
    program_files = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
    vswhere = Path(program_files) / "Microsoft Visual Studio" / "Installer" / "vswhere.exe"
    install = subprocess.run([str(vswhere), "-latest", "-products", "*", "-requires",
                              "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
                             capture_output=True, text=True, check=True).stdout.strip()

    def version_key(path: Path) -> tuple[int, ...]:
        parts = path.parent.name.split(".")
        return tuple(int(p) for p in parts) if all(p.isdigit() for p in parts) else (0,)

    crt_dirs = sorted((Path(install) / "VC" / "Redist" / "MSVC").glob("*/x64/Microsoft.VC14*.CRT"),
                      key=lambda p: version_key(p.parent))
    if not crt_dirs:
        raise SystemExit(f"no Visual C++ redistributable found under {install}")
    crt = crt_dirs[-1]
    dlls = [*crt.glob("*.dll"), *crt.parent.glob("Microsoft.VC14*.OpenMP/*.dll")]
    for dll in dlls:
        shutil.copy2(dll, dest / dll.name)
    log(f"Visual C++ runtime {crt.parent.parent.name}: {', '.join(sorted(d.name for d in dlls))}")
    return len(dlls)


def write_manifest(plat: str) -> None:
    manifest = {
        "platform": plat,
        "xtb": LOCK["xtb"]["version"],
        "mopac": LOCK["mopac"]["version"],
        "vina": LOCK["vina"]["version"],
        "llama_cpp": LOCK["llama_cpp"]["tag"],
        "llama_cpp_commit": LOCK["llama_cpp"]["commit"],
        "model": {k: model_spec(plat)[k] for k in ("name", "quantization", "file", "sha256", "license")},
    }
    target = ROOT / "engines" / plat / "manifest.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", nargs="*", choices=["model", "xtb", "mopac", "vina", "llama", "fonts"], default=None)
    parser.add_argument("--platform", default=None, help="override platform key (e.g. linux-x64)")
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 2)
    opts = parser.parse_args()
    plat = opts.platform or platform_key()
    wanted = set(opts.only or ["model", "xtb", "mopac", "vina", "llama", "fonts"])
    for conda_engine in ("xtb", "mopac"):
        if conda_engine in wanted:
            fetch_conda_engine(plat, conda_engine)
    if "vina" in wanted:
        fetch_vina(plat)
    if "llama" in wanted:
        fetch_llama(plat, opts.jobs)
    if "model" in wanted:
        fetch_model(plat)
    if "fonts" in wanted:
        fetch_fonts()
    write_manifest(plat)
    log("done")


if __name__ == "__main__":
    sys.exit(main())
