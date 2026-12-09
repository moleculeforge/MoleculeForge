#!/usr/bin/env python3
"""Collect the licence texts of everything MoleculeForge ships into LICENSES/.

Sources (build time only; the application never fetches anything at runtime):

* Python runtime dependencies of the compute sidecar (from the virtualenv's dist-info), plus
  the CPython interpreter and the PyInstaller bootloader that the frozen sidecar contains;
* libraries that those packages' wheels bundle without a licence text (VENDORED; texts fetched from each
  project at a pinned tag). A bundled library that no rule names stops the collection;
* npm production dependencies of the UI (from node_modules);
* Rust crates linked into the desktop shell (from ``cargo metadata`` and the registry sources);
* bundled engines, fonts and the language model (texts fetched from their pinned release tags);
* the Android app's runtime libraries (android/app/gradle.lockfile; licences from their Maven POMs).

Output: ``LICENSES/<group>/<name>-<version>/<files>`` and ``LICENSES/THIRD_PARTY_NOTICES.md``, an
index with name, version, SPDX licence and where the text came from, plus
``LICENSES/lite/THIRD_PARTY_LICENSES.txt``: every licence text of what MoleculeForge Lite (the web
trial and the Android app) ships, in one file the app shows. Run from the repository root:

    compute/.venv/bin/python scripts/collect_licenses.py
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from importlib import metadata
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "LICENSES"
LICENSE_NAME = re.compile(r"^(licen[cs]e|copying|notice|copyright|authors|unlicense)([._-].*)?$", re.I)

# Engines, fonts and the model: licence texts at the exact pinned versions (see engines.lock.json).
FETCHED = [
    ("engines", "xtb", "6.8.0", "LGPL-3.0-or-later", [
        "https://raw.githubusercontent.com/grimme-lab/xtb/v6.8.0/COPYING",
        "https://raw.githubusercontent.com/grimme-lab/xtb/v6.8.0/COPYING.LESSER"]),
    ("engines", "mopac", "23.2.5", "Apache-2.0", [
        "https://raw.githubusercontent.com/openmopac/mopac/v23.2.5/LICENSE"]),
    ("engines", "autodock-vina", "1.2.7", "Apache-2.0", [
        "https://raw.githubusercontent.com/ccsb-scripps/AutoDock-Vina/v1.2.7/LICENSE"]),
    ("engines", "llama.cpp", "b12650", "MIT", [
        "https://raw.githubusercontent.com/ggml-org/llama.cpp/b12650/LICENSE"]),
]
# Data and code that MoleculeForge's own sources carry from other projects: licence texts at the exact
# version each was taken from, and what it provides (scripts/build_d3_data.py, mfcompute/qc/).
ADAPTED = [
    ("s-dftd3", "1.7.0", "LGPL-3.0-or-later",
     "Grimme's D3 reference data (C6 references, radii, damping parameters) in `mfcompute/qc/data/d3.npz`, "
     "a separate, replaceable data file built by `scripts/build_d3_data.py`", [
         "https://raw.githubusercontent.com/dftd3/simple-dftd3/v1.7.0/COPYING",
         "https://raw.githubusercontent.com/dftd3/simple-dftd3/v1.7.0/COPYING.LESSER"]),
    ("mctc-lib", "0.7.0", "Apache-2.0", "covalent radii in `mfcompute/qc/data/d3.npz`", [
        "https://raw.githubusercontent.com/grimme-lab/mctc-lib/v0.7.0/LICENSE"]),
    ("pyscf-properties", "4eee5a4", "Apache-2.0",
     "GIAO NMR shielding code adapted in `mfcompute/qc/nmr.py` (from `pyscf/prop/nmr/rhf.py` and `rks.py`)", [
         "https://raw.githubusercontent.com/pyscf/properties/4eee5a430fb47eca5962f36fdcaf75c2b87e7ede/LICENSE"]),
    ("basis_set_exchange", "0.12", "BSD-3-Clause",
     "Binning–Curtiss 641 basis set data in `mfcompute/qc/gaussian_basis.py`", [
         "https://raw.githubusercontent.com/MolSSI-BSE/basis_set_exchange/v0.12/LICENSE"]),
]
# The OpenMM wheel ships no licence file; these are the texts in its source tree at the tag of the
# installed version ({version}: Intel Macs ship an older OpenMM than the other platforms).
PYTHON_EXTRA = {
    "openmm": ["https://raw.githubusercontent.com/openmm/openmm/{version}/docs-source/licenses/Licenses.txt",
               "https://raw.githubusercontent.com/openmm/openmm/{version}/docs-source/licenses/LGPL.txt"],
}
# Licences that a package's metadata does not name. geomeTRIC 1.1 adds a fourth condition to BSD-3-Clause:
# its code may not be put in datasets for training machine-learning models (LICENSES/python/geometric-*).
PYTHON_LICENCE = {"geometric": "LicenseRef-BSD-3-Clause-Non-AI (BSD-3-Clause plus a ban on use in AI training data)"}
# RDKit's WebAssembly build (MoleculeForge Lite) ships no licence file in its npm package; it is
# built from the RDKit release of the same version, whose licence carries the copyright notice.
NPM_EXTRA = {
    "@rdkit/rdkit": ["https://raw.githubusercontent.com/rdkit/rdkit/Release_{major}_{minor:02d}_{patch}/license.txt"],
}
# Canonical texts for SPDX ids used by components that do not ship their own licence file.
SPDX_TEXT = "https://raw.githubusercontent.com/spdx/license-list-data/v3.26.0/text/{id}.txt"
# conda-forge's libgcc package also carries libquadmath, which upstream GCC licenses under the LGPL
# (shipped as a replaceable shared library).
CONDA_EXTRA_LICENCE = {"libgcc": " AND LGPL-2.1-or-later (libquadmath)"}


@dataclass(frozen=True)
class Vendored:
    """A library that the sidecar's Python wheels carry without its licence text (see VENDORED)."""

    name: str
    pattern: str  # the file name without the wheel builders' hashes, version suffixes and extension
    license: str
    urls: tuple[str, ...]
    version: str = ""  # where the library does not state it: the version in the wheel named by `checked`
    detect: str = ""  # a pattern whose first matching group is the version, in the file's name or bytes
    source: str = ""  # where the source code is published (MPL and LGPL code)
    checked: tuple[str, str] = ("", "")  # the package and version that `version` was read from


GCC = "https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-16.2.0/"
CAIRO = "https://gitlab.freedesktop.org/cairo/cairo/-/raw/1.18.6/"
FREETYPE = "https://gitlab.freedesktop.org/freetype/freetype/-/raw/VER-2-14-3/"
# Libraries inside the sidecar's Python wheels that the wheels carry no licence text for. Wheel builders copy
# the shared libraries a package links into the wheel (auditwheel and delvewheel into <package>.libs/,
# delocate into .dylibs/), PySCF and h5py keep theirs next to their own, and Boost's iostreams library and
# uharfbuzz's module contain others, linked statically. numpy, SciPy and Pillow append the texts of what they
# bundle to their own licence files (COVERS_ITS_BUNDLE); PySCF, h5py, RDKit and uharfbuzz do not, so the
# texts come from each project, at the version that the wheels pinned in compute/uv.lock hold (read from
# their Linux, macOS and Windows wheels). Rules match file names, so each platform's notices list what its
# own wheels hold; the version shown is the one the library states, where it states one.
VENDORED = [
    Vendored("libcint", r"(lib)?cint", "BSD-2-Clause", ("https://raw.githubusercontent.com/sunqm/libcint/v6.2.0/LICENSE",),
             version="6.2.0", checked=("pyscf", "2.15.0")),
    Vendored("libxc", r"(lib)?xc", "MPL-2.0", ("https://gitlab.com/libxc/libxc/-/raw/7.1.2/COPYING",), version="7.1.2",
             source="https://gitlab.com/libxc/libxc/-/tree/7.1.2", checked=("pyscf", "2.15.0")),
    Vendored("XCFun", r"(lib)?xcfun", "MPL-2.0", ("https://raw.githubusercontent.com/dftlibs/xcfun/a89b783/LICENSE.md",),
             version="a89b783", checked=("pyscf", "2.15.0"),
             source="https://github.com/dftlibs/xcfun/tree/a89b783, with PySCF's patch "
                    "(https://github.com/pyscf/pyscf/blob/v2.15.0/pyscf/lib/libxcfun.patch)"),
    Vendored("OpenBLAS", r"(lib)?openblas(-r\d+)?", "BSD-3-Clause",
             ("https://raw.githubusercontent.com/OpenMathLib/OpenBLAS/v0.3.34/LICENSE",),
             detect=r"OpenBLAS (\d+\.\d+\.\d+)|openblas-r(\d+\.\d+\.\d+)"),
    Vendored("GCC runtime libraries", r"(lib)?(gfortran|gomp|quadmath|gcc_s(_seh)?|stdc\+\+)",
             "GPL-3.0-or-later WITH GCC-exception-3.1 AND LGPL-2.1-or-later (libquadmath)",
             (GCC + "COPYING3", GCC + "COPYING.RUNTIME", GCC + "COPYING.LIB"),
             detect=r"GCC: \([^)]*\) (\d+\.\d+\.\d+)", source="https://gcc.gnu.org/"),
    Vendored("winpthreads (MinGW-w64)", r"(lib)?winpthread", "MIT AND BSD-3-Clause",
             ("https://raw.githubusercontent.com/mingw-w64/mingw-w64/v13.0.0/mingw-w64-libraries/winpthreads/COPYING",)),
    Vendored("HDF5", r"(lib)?hdf5(_hl)?", "BSD-3-Clause", ("https://raw.githubusercontent.com/HDFGroup/hdf5/2.0.0/LICENSE",),
             detect=r"HDF5 library version: (\d+\.\d+\.\d+)"),
    Vendored("libaec", r"(lib)?(aec|sz)", "BSD-2-Clause",
             ("https://raw.githubusercontent.com/MathisRosenhauer/libaec/v1.1.4/LICENSE.txt",), detect=r"libaec-v(\d+\.\d+\.\d+)"),
    Vendored("zlib", r"(lib)?z|zlib1?", "Zlib", ("https://raw.githubusercontent.com/madler/zlib/v1.3.2/LICENSE",),
             detect=r"deflate (\d+\.\d+\.\d+)"),
    Vendored("bzip2", r"(lib)?bz2", "bzip2-1.0.6",
             ("https://sourceware.org/git/?p=bzip2.git;a=blob_plain;f=LICENSE;hb=bzip2-1.0.8",),
             detect=r"(\d+\.\d+\.\d+), \d{1,2}-[A-Z][a-z]{2}-\d{4}"),
    Vendored("Boost", r"(lib)?boost_\w+", "BSL-1.0",
             ("https://raw.githubusercontent.com/boostorg/boost/boost-1.85.0/LICENSE_1_0.txt",), detect=r"\.so\.(\d+\.\d+\.\d+)$"),
    Vendored("Brotli", r"(lib)?brotli(common|dec|enc)", "MIT", ("https://raw.githubusercontent.com/google/brotli/v1.2.0/LICENSE",)),
    Vendored("cairo", r"(lib)?cairo", "LGPL-2.1-only OR MPL-1.1", (CAIRO + "COPYING", CAIRO + "COPYING-LGPL-2.1", CAIRO + "COPYING-MPL-1.1"),
             version="1.18.6", source="https://gitlab.freedesktop.org/cairo/cairo/-/tree/1.18.6", checked=("rdkit", "2026.9.2")),
    Vendored("Fontconfig", r"(lib)?fontconfig", "HPND-sell-variant",
             ("https://gitlab.freedesktop.org/fontconfig/fontconfig/-/raw/2.17.1/COPYING",)),
    Vendored("FreeType", r"(lib)?freetype", "FTL OR GPL-2.0-or-later", (FREETYPE + "LICENSE.TXT", FREETYPE + "docs/FTL.TXT"),
             version="2.14.3", checked=("rdkit", "2026.9.2")),
    Vendored("Expat", r"(lib)?expat", "MIT", ("https://raw.githubusercontent.com/libexpat/libexpat/R_2_9_0/expat/COPYING",),
             detect=r"expat_(\d+\.\d+\.\d+)"),
    Vendored("libpng", r"(lib)?png(16)?", "libpng-2.0", ("https://raw.githubusercontent.com/pnggroup/libpng/v1.6.59/LICENSE",),
             detect=r"libpng version (\d+\.\d+\.\d+)"),
    Vendored("pixman", r"(lib)?pixman", "MIT", ("https://gitlab.freedesktop.org/pixman/pixman/-/raw/pixman-0.46.4/COPYING",),
             version="0.46.4", checked=("rdkit", "2026.9.2")),
    # Its text is the one conda-forge ships with vc14_runtime, as for the copy next to llama-server.
    Vendored("Microsoft Visual C++ runtime", r"(msvcp|vcruntime|vcomp|concrt)\d+(_\w+)?",
             "LicenseRef-MicrosoftVisualCpp2015-2022Runtime", ()),
    Vendored("HarfBuzz", r"_harfbuzz", "MIT-Modern-Variant", ("https://raw.githubusercontent.com/harfbuzz/harfbuzz/15.0.0/COPYING",),
             version="15.0.0", checked=("uharfbuzz", "0.57.0")),
]
# Libraries that contain others, linked statically: Boost's iostreams library carries bzip2 and zlib.
CONTAINS = {r"(lib)?boost_iostreams": ("bzip2", "zlib")}
# Packages whose own licence files carry the texts of the libraries they bundle.
COVERS_ITS_BUNDLE = {"numpy", "scipy", "pillow"}
# A package's own shared libraries, as opposed to the ones it bundles from other projects.
OWN_LIBRARIES = {"pyscf": r"(lib)?(agf2|ao2mo|cc|ccsdt|cgto|cvhf|dft|fci|mcscf|mp|np_helper|pbc|pdft|ri|solvent|xc_itrf|xcfun_itrf)",
                 "rdkit": r"(lib)?RDKit\w*", "openmm": r"(lib)?OpenMM\w*"}
# Packages that keep the libraries they bundle next to their own, rather than in a wheel builder's folder.
BUNDLES_IN_PLACE = {"pyscf", "h5py"}
SHARED_LIBRARY = re.compile(r"\.(dll|dylib|pyd)$|\.so(\.\d+)*$", re.I)
EXTENSION_MODULE = re.compile(r"\.(cpython-|abi3|pypy)|\.pyd$", re.I)
BUILDER_HASH = re.compile(r"-(?:[0-9a-f]{32}|[0-9a-f]{8})(?=[.-])")


def fetch(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not dest.exists():
        with urllib.request.urlopen(url, timeout=60) as response:
            dest.write_bytes(response.read())


@dataclass
class Entry:
    group: str
    name: str
    version: str
    license: str
    files: list[str] = field(default_factory=list)
    source: str = ""
    use: str = ""  # what it provides, for data and code adapted into MoleculeForge's own sources


def safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._+-]+", "_", name)


def copy_texts(entry: Entry, paths: list[Path]) -> None:
    target = OUT / entry.group / f"{safe(entry.name)}-{safe(entry.version)}"
    for path in paths:
        if path.is_file() and path.stat().st_size < 2_000_000:
            target.mkdir(parents=True, exist_ok=True)
            dest = target / path.name
            if not dest.exists():
                shutil.copyfile(path, dest)
            entry.files.append(str(dest.relative_to(OUT)))


def runtime_distributions() -> list[metadata.Distribution]:
    """Runtime requirements of moleculeforge-compute, resolved recursively."""
    seen: dict[str, metadata.Distribution] = {}
    queue = ["moleculeforge-compute"]
    while queue:
        name = queue.pop()
        key = re.sub(r"[-_.]+", "-", name).lower()
        if key in seen:
            continue
        try:
            dist = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            continue
        seen[key] = dist
        for requirement in dist.requires or []:
            if "extra ==" in requirement:
                continue
            queue.append(re.split(r"[ ;<>=!~\[(]", requirement, maxsplit=1)[0])
    seen.pop("moleculeforge-compute", None)
    return sorted(seen.values(), key=lambda d: d.metadata["Name"].lower())


def library_stem(filename: str) -> str:
    """A library's name without the wheel builders' hashes, its version suffixes and its extension:
    libgfortran-040039e1.so.5.0.0, cairo-2-<32 hex digits>.dll and libz.1.3.2.dylib give libgfortran,
    cairo and libz."""
    return re.sub(r"(-\d+)+$", "", BUILDER_HASH.sub("", filename).split(".", 1)[0])


def bundled_libraries(package: str, files: list[str]) -> tuple[dict[str, list[str]], list[str]]:
    """The VENDORED components among a package's files (component -> paths), and the libraries it bundles
    that no rule names. ``files`` are paths inside site-packages, as the package's RECORD lists them."""
    package = package.lower()
    if package in COVERS_ITS_BUNDLE:
        return {}, []
    own = OWN_LIBRARIES.get(package)
    found: dict[str, list[str]] = {}
    unknown: list[str] = []
    for path in (f.replace("\\", "/") for f in files):
        name = path.rsplit("/", 1)[-1]
        if not SHARED_LIBRARY.search(name):
            continue
        stem = library_stem(name)
        components = [rule.name for rule in VENDORED if re.fullmatch(rule.pattern, stem, re.I)]
        components += [c for pattern, inside in CONTAINS.items() if re.fullmatch(pattern, stem, re.I) for c in inside]
        for component in components:
            found.setdefault(component, []).append(path)
        bundled = "/.dylibs/" in f"/{path}" or re.search(r"(^|/)[^/]+\.libs/", path) or package in BUNDLES_IN_PLACE
        if (bundled and not components and not EXTENSION_MODULE.search(name)
                and not (own and re.fullmatch(own, stem, re.I))):
            unknown.append(path)
    return found, unknown


def library_version(rule: Vendored, path: Path) -> str:
    """The version a library states (``rule.detect``) in its file name or, failing that, its bytes."""
    if not rule.detect:
        return ""
    for text in (lambda: BUILDER_HASH.sub("", path.name), lambda: path.read_bytes().decode("latin-1")):
        match = re.search(rule.detect, text())
        if match:
            return next(group for group in match.groups() if group)
    return ""


def text_name(url: str) -> str:
    """The file name a licence text is saved under: the path's last part, or a git web view's f= field."""
    field_ = re.search(r"[?;]f=([^;]+)", url)
    return (field_.group(1) if field_ else url).rsplit("/", 1)[-1]


def vendored_entries(dists: list[metadata.Distribution]) -> list[Entry]:
    rules = {rule.name: rule for rule in VENDORED}
    entries = []
    for dist in dists:
        package = dist.metadata["Name"]
        found, _ = bundled_libraries(package, [str(f) for f in dist.files or []])
        for component, paths in sorted(found.items()):
            rule = rules[component]
            versions = sorted({library_version(rule, Path(str(dist.locate_file(p)))) for p in paths} - {""})
            names = sorted({library_stem(p.rsplit("/", 1)[-1]) for p in paths})
            use = f"in {package} {dist.version} ({', '.join(names)})" + (f"; source: {rule.source}" if rule.source else "")
            entry = Entry("bundled", rule.name, ", ".join(versions) or rule.version or "not stated in the library",
                          rule.license, source=", ".join(rule.urls), use=use)
            target = OUT / "bundled" / safe(rule.name)
            for url in rule.urls:
                dest = target / text_name(url)
                fetch(url, dest)
                entry.files.append(str(dest.relative_to(OUT)))
            if not rule.urls:  # the Microsoft runtime: conda-forge's vc14_runtime texts, in the Windows engines
                for path in sorted(p for p in (ROOT / "engines").glob("windows-*/*/share/licenses/conda/vc14_runtime/**/*")
                                   if p.is_file())[:5]:
                    dest = target / path.name
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(path, dest)
                    entry.files.append(str(dest.relative_to(OUT)))
            entries.append(entry)
    return entries


def python_entries(dists: list[metadata.Distribution]) -> list[Entry]:
    entries = []
    for dist in dists:
        lic = dist.metadata.get("License-Expression") or dist.metadata.get("License") or ""
        if not lic or len(lic) > 80:  # a whole licence text in the field: the classifiers name it instead
            classifiers = [c.split("::")[-1].strip() for c in dist.metadata.get_all("Classifier") or [] if c.startswith("License ::")]
            lic = " / ".join(classifiers) or (lic[:80] + "…" if lic else "see text")
        lic = PYTHON_LICENCE.get(dist.metadata["Name"].lower(), lic)
        entry = Entry("python", dist.metadata["Name"], dist.version, lic, source=f"{dist.metadata['Name']} {dist.version} (PyPI)")
        files = [Path(str(dist.locate_file(f))) for f in dist.files or [] if LICENSE_NAME.match(Path(str(f)).name)]
        copy_texts(entry, files)
        for template in PYTHON_EXTRA.get(dist.metadata["Name"].lower(), []):
            url = template.format(version=dist.version)
            dest = OUT / "python" / f"{safe(entry.name)}-{safe(entry.version)}" / url.rsplit("/", 1)[-1]
            fetch(url, dest)
            entry.files.append(str(dest.relative_to(OUT)))
            entry.license = "MIT AND LGPL-2.1 (CUDA/OpenCL platforms)" if dist.metadata["Name"].lower() == "openmm" else entry.license
        entries.append(entry)
    # The interpreter and the PyInstaller bootloader are part of the frozen sidecar. The licence file
    # sits in lib/pythonX.Y/ on Linux and macOS and at the top of the installation on Windows.
    base = Path(sys.base_prefix)
    version_dir = f"python{sys.version_info.major}.{sys.version_info.minor}"
    py = Entry("python", "CPython", sys.version.split()[0], "PSF-2.0", source="python.org")
    copy_texts(py, [next((c for c in (base / "lib" / version_dir / "LICENSE.txt", base / "LICENSE.txt",
                                      base / "Lib" / "LICENSE.txt") if c.is_file()), base / "LICENSE.txt")])
    entries.append(py)
    try:
        pyi = metadata.distribution("pyinstaller")
        entry = Entry("python", "PyInstaller-bootloader", pyi.version, "GPL-2.0-or-later WITH Bootloader-exception",
                      source="PyInstaller (only the bootloader is shipped; its exception permits this)")
        copy_texts(entry, [Path(str(pyi.locate_file(f))) for f in pyi.files or [] if LICENSE_NAME.match(Path(str(f)).name)])
        entries.append(entry)
    except metadata.PackageNotFoundError:
        pass
    return entries


def npm_entries() -> list[Entry]:
    # shutil.which finds pnpm.cmd on Windows, which CreateProcess will not resolve from a bare name.
    pnpm = shutil.which("pnpm") or "pnpm"
    out = subprocess.run([pnpm, "--dir", str(ROOT / "ui"), "list", "--prod", "--json", "--depth", "Infinity"],
                         capture_output=True, text=True, encoding="utf-8", check=True).stdout
    tree = json.loads(out)
    found: dict[tuple[str, str], Path] = {}

    def walk(deps: dict[str, Any]) -> None:
        for name, info in (deps or {}).items():
            key = (name, info.get("version", ""))
            if key not in found and info.get("path"):
                found[key] = Path(info["path"])
                walk(info.get("dependencies", {}))

    for project in tree:
        walk(project.get("dependencies", {}))
    entries = []
    for (name, version), path in sorted(found.items()):
        pkg = json.loads((path / "package.json").read_text(encoding="utf-8")) if (path / "package.json").exists() else {}
        lic = pkg.get("license") if isinstance(pkg.get("license"), str) else (pkg.get("license") or {}).get("type", "see text")
        entry = Entry("npm", name, version, lic or "see text", source=f"npm {name}@{version}")
        copy_texts(entry, [p for p in path.iterdir() if LICENSE_NAME.match(p.name)])
        if not entry.files and name in NPM_EXTRA:
            major, minor, patch = (int(x) for x in version.split(".")[:3])
            for url in NPM_EXTRA[name]:
                dest = OUT / "npm" / f"{safe(name)}-{safe(version)}" / url.rsplit("/", 1)[1]
                fetch(url.format(major=major, minor=minor, patch=patch), dest)
                entry.files.append(str(dest.relative_to(OUT)))
        entries.append(entry)
    return entries


MAVEN_REPOS = ["https://dl.google.com/dl/android/maven2", "https://repo.maven.apache.org/maven2"]
SPDX_BY_NAME = [
    (re.compile(r"apache.*2\.0|apache-2\.0", re.I), "Apache-2.0"),
    (re.compile(r"^mit\b|mit license", re.I), "MIT"),
    (re.compile(r"bsd.*3|3-clause", re.I), "BSD-3-Clause"),
]


def maven_pom(group: str, artifact: str, version: str) -> str:
    path = f"{group.replace('.', '/')}/{artifact}/{version}/{artifact}-{version}.pom"
    for repo in MAVEN_REPOS:
        for attempt in range(4):
            try:
                with urllib.request.urlopen(f"{repo}/{path}", timeout=60) as response:
                    return str(response.read().decode("utf-8", errors="replace"))
            except urllib.error.HTTPError as err:
                if err.code == 404:
                    break
                time.sleep(2 * (attempt + 1))  # 429/5xx: back off and retry
            except OSError:
                time.sleep(2 * (attempt + 1))
    raise OSError(f"no POM for {group}:{artifact}:{version}")


def maven_licences(group: str, artifact: str, version: str, depth: int = 0) -> list[str]:
    """Licence names from the POM, or from its parent POMs when the artifact inherits them."""
    pom = maven_pom(group, artifact, version)
    names = re.findall(r"<license>\s*<name>\s*([^<]+?)\s*</name>", pom, re.S)
    if names or depth >= 3:
        return names
    parent = re.search(r"<parent>(.*?)</parent>", pom, re.S)
    if not parent:
        return names
    block = parent.group(1)

    def field_of(tag: str) -> str:
        found = re.search(rf"<{tag}>\s*([^<]+?)\s*</{tag}>", block)
        return found.group(1) if found else ""

    return maven_licences(field_of("groupId"), field_of("artifactId"), field_of("version"), depth + 1)


def android_entries() -> list[Entry]:
    """Libraries inside the Android APK: the release runtime classpath pinned in gradle.lockfile."""
    lockfile = ROOT / "android" / "app" / "gradle.lockfile"
    entries = []
    for line in lockfile.read_text(encoding="utf-8").splitlines():
        coordinate, _, configurations = line.partition("=")
        if "releaseRuntimeClasspath" not in configurations.split(","):
            continue
        group, artifact, version = coordinate.split(":")
        names = maven_licences(group, artifact, version)
        spdx = []
        for name in names:
            spdx.append(next((sid for pattern, sid in SPDX_BY_NAME if pattern.search(name)), name))
        entries.append(Entry("android", f"{group}:{artifact}", version, " AND ".join(dict.fromkeys(spdx)) or "see source",
                             source=f"Maven {coordinate}"))
    return entries


def lite_licences(npm: list[Entry], android: list[Entry]) -> str:
    """One plain-text file with the full licence text of every component MoleculeForge Lite ships."""
    out = ["MoleculeForge Lite: third-party licences", "=" * 40, "",
           "MoleculeForge Lite (the web trial and the Android app) includes the open-source components",
           "below. The web build contains the user-interface packages (npm), among them RDKit's",
           "WebAssembly build (@rdkit/rdkit) and OpenChemLib (openchemlib); the Android app contains the",
           "same build plus the Android libraries listed last. Each component's licence text follows.", ""]
    shared: dict[str, list[str]] = {}
    for title, entries in (("User interface and chemistry engine (npm)", npm), ("Android app (Maven)", android)):
        out += [title, "-" * len(title), ""]
        for e in entries:
            out.append(f"{e.name} {e.version} ({e.license})")
            for rel in e.files:
                if rel.startswith("common/"):
                    shared.setdefault(rel, []).append(f"{e.name} {e.version}")
        out.append("")
    for title, entries in (("Licence texts: npm packages", npm), ("Licence texts: Android libraries", android)):
        own = [e for e in entries if any(not f.startswith("common/") for f in e.files)]
        if not own:
            continue
        out += ["", title, "=" * len(title)]
        for e in own:
            for rel in e.files:
                if rel.startswith("common/"):
                    continue
                out += ["", f"----- {e.name} {e.version}: {Path(rel).name} -----", "",
                        (OUT / rel).read_text(encoding="utf-8", errors="replace").strip()]
    for rel, users in sorted(shared.items()):
        out += ["", f"===== {Path(rel).stem} (canonical text) =====", "", "Applies to: " + ", ".join(users), "",
                (OUT / rel).read_text(encoding="utf-8", errors="replace").strip()]
    return "\n".join(out) + "\n"


def cargo_entries() -> list[Entry]:
    manifest = ROOT / "app-shell" / "src-tauri" / "Cargo.toml"
    meta = json.loads(subprocess.run(["cargo", "metadata", "--format-version", "1", "--manifest-path", str(manifest)],
                                     capture_output=True, text=True, encoding="utf-8", check=True).stdout)
    entries = []
    for package in sorted(meta["packages"], key=lambda p: (p["name"], p["version"])):
        if package["source"] is None:  # the shell itself
            continue
        entry = Entry("rust", package["name"], package["version"], package.get("license") or "see text",
                      source=f"crates.io {package['name']} {package['version']}")
        crate_dir = Path(package["manifest_path"]).parent
        copy_texts(entry, [p for p in crate_dir.iterdir() if LICENSE_NAME.match(p.name)])
        entries.append(entry)
    return entries


def model_entry() -> tuple[str, str, str, str, list[str]]:
    """The language model bundled for this platform (engines.lock.json, modelByPlatform)."""
    sys.path.insert(0, str(ROOT / "scripts"))
    from fetch_engines import model_spec, platform_key

    spec = model_spec(platform_key())
    return ("models", str(spec["name"]), f"{spec['quantization']} {str(spec['revision'])[:12]}", str(spec["license"]),
            [str(spec["licenseUrl"])])


def fetched_entries() -> list[Entry]:
    entries = []
    for group, name, version, lic, urls in [*FETCHED, model_entry()]:
        entry = Entry(group, name, version, lic, source=", ".join(urls))
        target = OUT / group / f"{safe(name)}-{safe(version)}"
        target.mkdir(parents=True, exist_ok=True)
        for url in urls:
            dest = target / url.rsplit("/", 1)[-1]
            fetch(url, dest)
            entry.files.append(str(dest.relative_to(OUT)))
        entries.append(entry)
    # Every conda package inside the conda-built engines, runtime libraries included, with the
    # licence files from its package metadata (fetch_engines.bundle_conda_licences puts them there).
    # Packages that ship no file get the canonical SPDX texts in main().
    for prefix in sorted(p for p in (ROOT / "engines").glob("*/*") if (p / "conda-meta").is_dir()):
        for record_path in sorted((prefix / "conda-meta").glob("*.json")):
            record = json.loads(record_path.read_text(encoding="utf-8"))
            if record["name"] == prefix.name:
                continue  # the engine itself is listed above, with the texts from its release tag
            lic = record.get("license") or "see text"
            lic += CONDA_EXTRA_LICENCE.get(record["name"], "")
            entry = Entry("engines", f"{prefix.name}/{record['name']}", record["version"], lic,
                          source=f"conda-forge {record['name']} {record['version']} {record.get('build', '')}".strip())
            texts = prefix / "share" / "licenses" / "conda" / record["name"]
            target = OUT / "engines" / safe(prefix.name) / f"{safe(record['name'])}-{safe(record['version'])}"
            for path in sorted(p for p in texts.rglob("*") if p.is_file()):
                dest = target / path.relative_to(texts)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(path, dest)
                entry.files.append(str(dest.relative_to(OUT)))
            entries.append(entry)
    # Windows: the Visual C++ runtime deployed next to llama-server (fetch_engines.copy_vc_runtime).
    # It is the same Microsoft redistributable that conda-forge ships as vc14_runtime, whose licence
    # text the conda-built engines already carry.
    for llama in sorted((ROOT / "engines").glob("windows-*/llama")):
        dlls = sorted(p.name for p in llama.glob("*.dll") if p.name.lower().startswith(("vcruntime", "msvcp", "vcomp", "concrt", "vccorlib")))
        if not dlls:
            continue
        entry = Entry("engines", "llama/Microsoft-Visual-C++-runtime", "14.x", "LicenseRef-MicrosoftVisualCpp2015-2022Runtime",
                      source="Visual Studio redistributable files, app-local next to llama-server: " + ", ".join(dlls))
        texts = sorted(p for p in (ROOT / "engines").glob(f"{llama.parent.name}/*/share/licenses/conda/vc14_runtime/**/*") if p.is_file())
        target = OUT / "engines" / "llama" / "Microsoft-Visual-C++-runtime"
        for path in texts[:5]:
            dest = target / path.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, dest)
            entry.files.append(str(dest.relative_to(OUT)))
        entries.append(entry)
    lock = json.loads((ROOT / "scripts" / "engines.lock.json").read_text(encoding="utf-8"))
    for spec in lock["fonts"]:
        package = spec["tarball"].split("/-/")[0].removeprefix("https://registry.npmjs.org/")
        font = Entry("fonts", spec["name"].replace(" ", "-"), spec["version"], spec["license"],
                     source=f"{package} {spec['version']} (PDF reports)")
        copy_texts(font, [ROOT / "data" / "fonts" / "OFL.txt"])
        entries.append(font)
    return entries


def adapted_entries() -> list[Entry]:
    entries = []
    for name, version, lic, use, urls in ADAPTED:
        entry = Entry("adapted", name, version, lic, source=", ".join(urls), use=use)
        target = OUT / "adapted" / f"{safe(name)}-{safe(version)}"
        for url in urls:
            dest = target / url.rsplit("/", 1)[-1]
            fetch(url, dest)
            entry.files.append(str(dest.relative_to(OUT)))
        entries.append(entry)
    return entries


def modification_notes(engines: Path, out: Path) -> list[str]:
    """Copy the note fetch_engines.py leaves in an engine whose libraries it relinked on this platform
    (relink_accelerate), saying what changed and from which package, to ``out/engines/<engine>/``.
    Returns the notices' lines pointing at each copy."""
    lines: list[str] = []
    for note in sorted(engines.glob("*/*/share/licenses/MODIFIED-BY-MOLECULEFORGE.txt")):
        engine = note.parents[2].name
        dest = out / "engines" / safe(engine) / note.name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(note, dest)
        lines += [f"MoleculeForge relinked some of the {engine} engine's libraries on this platform; "
                  f"`{dest.relative_to(out).as_posix()}` says which, and how.", ""]
    return lines


def main() -> int:
    dists = runtime_distributions()
    # Nothing ships without its licence text: a library a wheel bundles that no VENDORED rule names stops
    # the collection (and so the release) until a rule says what it is.
    unknown = [f"{d.metadata['Name']} {d.version}: {path}" for d in dists
               for path in bundled_libraries(d.metadata["Name"], [str(f) for f in d.files or []])[1]]
    if unknown:
        print("Libraries bundled in Python packages that no VENDORED rule in scripts/collect_licenses.py names:",
              *unknown, sep="\n  ", file=sys.stderr)
        return 1
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()
    npm = npm_entries()
    android = android_entries()
    groups = [("Compute sidecar (Python)", python_entries(dists)),
              ("Libraries inside the sidecar's Python packages", vendored_entries(dists)),
              ("User interface (npm)", npm),
              ("Desktop shell (Rust)", cargo_entries()), ("Engines, model and fonts", fetched_entries()),
              ("Data and code adapted into MoleculeForge's sources", adapted_entries()),
              ("Android app (Maven)", android)]
    lines = ["# Third-party notices", "",
             "MoleculeForge bundles the components below. Each directory holds the licence text(s) as",
             "published by the project at the shipped version; where a package ships none, the canonical",
             "SPDX text is in `common/`. GPL-licensed code is not linked into any MoleculeForge binary:",
             "the GCC runtime libraries used by the engines and by PySCF carry the GCC Runtime Library Exception",
             "and the PyInstaller bootloader its own exception. LGPL components (xtb with dftd4, s-dftd3 and",
             "tblite; Meeko; libquadmath; OpenMM's GPU platforms; s-dftd3's D3 data; cairo, in RDKit's Windows",
             "build) run as separate processes or ship as replaceable files: Meeko as plain Python source in the",
             "sidecar's `_internal/meeko/`, the D3 data as `_internal/mfcompute/qc/data/d3.npz`. Where the source",
             "of MPL- or LGPL-licensed code is published is stated next to it.", ""]
    lines += modification_notes(ROOT / "engines", OUT)
    # Components without their own file: attach the canonical SPDX text of every licence they name.
    for _, entries in groups:
        for e in entries:
            if e.files:
                continue
            for spdx in sorted(set(re.findall(r"[A-Za-z0-9.-]+", e.license.replace("/", " OR ")))):
                if spdx.upper() in ("OR", "AND", "WITH"):
                    continue
                dest = OUT / "common" / f"{spdx}.txt"
                try:
                    fetch(SPDX_TEXT.format(id=spdx), dest)
                    e.files.append(str(dest.relative_to(OUT)))
                except OSError:
                    pass
    missing = 0
    for title, entries in groups:
        with_use = any(e.use for e in entries)
        lines += [f"## {title}", "", "| Component | Version | Licence |" + (" Used for |" if with_use else "") + " Text |",
                  "|---|---|---|" + ("---|" if with_use else "") + "---|"]
        for e in entries:
            text = "<br>".join(e.files) if e.files else "not shipped by the project; see its source"
            missing += 0 if e.files else 1
            use = f" {e.use.replace('|', '/')} |" if with_use else ""
            lines.append(f"| {e.name} | {e.version} | {e.license.replace('|', '/')} |{use} {text} |")
        lines.append("")
    (OUT / "THIRD_PARTY_NOTICES.md").write_text("\n".join(lines), encoding="utf-8")
    (OUT / "lite").mkdir(exist_ok=True)
    (OUT / "lite" / "THIRD_PARTY_LICENSES.txt").write_text(lite_licences(npm, android), encoding="utf-8")
    total = sum(len(e) for _, e in groups)
    print(f"{total} components, {total - missing} with licence text files, {missing} without (listed by SPDX id)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
