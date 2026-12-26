#!/usr/bin/env python3
"""Collect the licence texts of everything MoleculeForge ships into LICENSES/.

Sources (build time only; the application never fetches anything at runtime):

* Python runtime dependencies of the compute sidecar (from the virtualenv's dist-info), plus
  the CPython interpreter and the PyInstaller bootloader that the frozen sidecar contains;
* libraries built into that interpreter, a python-build-standalone build (BUILTINS; versions from the
  build's download list, texts from each project at that version). A binary of the interpreter that no
  rule explains stops the collection;
* libraries that those packages' wheels bundle without a licence text (VENDORED; texts fetched from each
  project at a pinned tag). A bundled library that no rule names stops the collection;
* npm production dependencies of the UI, and of the game server, which is run by whoever hosts the
  game rather than shipped in an app (both from node_modules);
* Rust crates linked into the desktop shell (from ``cargo metadata`` and the registry sources);
* bundled engines, fonts and the language model (texts fetched from their pinned release tags);
* the Android app's runtime libraries (android/app/gradle.lockfile; licences from their Maven POMs).

Output: ``LICENSES/<group>/<name>-<version>/<files>`` and ``LICENSES/THIRD_PARTY_NOTICES.md``, an
index with name, version, SPDX licence and where the text came from, plus
``LICENSES/lite/THIRD_PARTY_LICENSES.txt``: every licence text of what MoleculeForge Lite (the web
trial and the Android app) ships, in one file the app shows. Run from the repository root, after
freezing the sidecar (the interpreter's libraries are listed as the frozen sidecar ships them):

    compute/.venv/bin/python scripts/collect_licenses.py

The virtualenv's interpreter must be uv's managed CPython, as in the release (``--python-home`` names
another installation of it, read as files and never run).
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import io
import json
import re
import shutil
import subprocess
import sys
import tarfile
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
    # The platform build of argon2 ships none; its text is the one of the repository it is built from.
    # (pg-types and pgpass publish no licence file at all, so they take the canonical MIT text below.)
    "@node-rs/argon2-linux-x64-gnu": ["https://raw.githubusercontent.com/napi-rs/node-rs/@node-rs/argon2@{major}.{minor}.{patch}/LICENSE"],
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

# The frozen sidecar's interpreter is uv's managed CPython, a python-build-standalone build that release.yml
# pins. Its Linux and macOS builds link the libraries below into libpython; its Windows builds ship them as
# DLLs and extension modules. python-build-standalone's download list at the build's tag (uv writes the tag
# to BUILD in the installation) gives each library's version and source archive. A library is listed when
# its own text (`evidence`) is in a binary of the interpreter that the frozen sidecar ships, so each platform
# lists what its build holds: macOS builds use the system's zlib, ncurses and libedit, and Windows builds
# compile CPython's own copies of Expat and libmpdec (CPython's license.rst carries their texts). The rules
# were checked against the CPython 3.12 builds for Linux, macOS and Windows
# (tests/fixtures/interpreter-libraries.json); other CPython versions need checking again.
PBS_LIST = "https://raw.githubusercontent.com/astral-sh/python-build-standalone/{tag}/pythonbuild/{name}"
CPYTHON_TEXTS = "https://raw.githubusercontent.com/python/cpython/v{version}/Doc/license.rst"
CHECKED_CPYTHON = "3.12"
GCC_RELEASE = "https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-{v}/"


@dataclass(frozen=True)
class Builtin:
    """A library inside the python-build-standalone interpreter (see BUILTINS)."""

    name: str
    key: str  # its entries in python-build-standalone's download list (a pattern); "" when it has none
    license: str
    evidence: str  # bytes that the binary carrying it holds; a group, where it matches, is the version it states
    texts: tuple[str, ...]  # URLs ({v}: version; {v_}: with underscores) or parts of the source archive (archive:,
    # a file; headers:, the licence headers of the C sources in a directory)
    files: str = ""  # Windows DLLs that carry it when the evidence is in the extension module that loads them
    cpython_copy: bool = False  # CPython's sources carry a copy, which a build may compile instead
    version: str = ""  # where neither the library nor the download list states one


BUILTINS = [
    Builtin("OpenSSL", r"openssl-\d.*", "Apache-2.0", r"OpenSSL (\d+\.\d+\.\d+[a-z]?) +\d{1,2} [A-Z][a-z]{2} \d{4}",
            ("https://raw.githubusercontent.com/openssl/openssl/openssl-{v}/LICENSE.txt",), files=r"lib(crypto|ssl)-\d[\w-]*\.dll"),
    Builtin("SQLite", "sqlite", "blessing", r"SQLite format 3\x00",
            ("https://raw.githubusercontent.com/sqlite/sqlite/version-{v}/LICENSE.md",)),
    Builtin("zlib", "zlib", "Zlib", r" deflate (\d+\.\d+(?:\.\d+)*) Copyright|incorrect header check\x00",
            ("https://raw.githubusercontent.com/madler/zlib/v{v}/LICENSE",)),
    Builtin("bzip2", "bzip2", "bzip2-1.0.6", r"(\d+\.\d+\.\d+), \d{1,2}-[A-Z][a-z]{2}-\d{4}",
            ("https://sourceware.org/git/?p=bzip2.git;a=blob_plain;f=LICENSE;hb=bzip2-{v}",)),
    # The evidence for liblzma and libffi is CPython's own message in the module that carries liblzma and
    # carries or loads libffi.
    Builtin("XZ Utils (liblzma)", "xz", "0BSD", r"Unrecognized error from liblzma",
            ("https://raw.githubusercontent.com/tukaani-project/xz/v{v}/COPYING",
             "https://raw.githubusercontent.com/tukaani-project/xz/v{v}/COPYING.0BSD")),
    Builtin("Expat", "expat", "MIT", r"expat_(\d+\.\d+\.\d+)",
            ("https://raw.githubusercontent.com/libexpat/libexpat/R_{v_}/expat/COPYING",), cpython_copy=True),
    Builtin("libffi", "libffi", "MIT", r"ffi_prep_cif failed",
            ("https://raw.githubusercontent.com/libffi/libffi/v{v}/LICENSE",), files=r"libffi-\d+\.dll"),
    Builtin("mpdecimal (libmpdec)", "mpdecimal", "BSD-2-Clause", r"libmpdec: internal error in ",
            ("archive:mpdecimal-{v}/COPYRIGHT.txt",), cpython_copy=True),
    Builtin("ncurses", "ncurses", "X11", r"ncurses (\d+\.\d+)\.\d{8}", ("archive:ncurses-{v}/COPYING",)),
    Builtin("libedit", "libedit", "BSD-3-Clause", r"EDITRC\x00", ("archive:libedit-{v}/COPYING",)),
    # libuuid's COPYING names the licence; the copyright notices are in its source files' headers.
    Builtin("libuuid", "uuid", "BSD-3-Clause", r"/var/lib/libuuid/clock\.txt",
            ("archive:libuuid-{v}/COPYING", "headers:libuuid-{v}/")),
    # GCC builds (Linux) link GCC's runtime code (libgcc; libatomic, for OpenSSL) into libpython.
    Builtin("GCC runtime libraries (libgcc, libatomic)", "", "GPL-3.0-or-later WITH GCC-exception-3.1",
            r"GCC: \([^)]*\) (\d+\.\d+\.\d+)", (GCC_RELEASE + "COPYING3", GCC_RELEASE + "COPYING.RUNTIME")),
    # Its text is the one conda-forge ships with vc14_runtime, as for the wheels' copies.
    Builtin("Microsoft Visual C++ runtime", "", "LicenseRef-MicrosoftVisualCpp2015-2022Runtime", "", (),
            files=r"vcruntime\d+(_\d+)?\.dll", version="14.x"),
]
# Binaries of the interpreter that the freeze leaves out: Tcl/Tk (tkinter is excluded, and Tcl's Windows build
# brings its own zlib1.dll), Berkeley DB (_dbm), crypt and CPython's test modules, which nothing imports. The
# collection stops if the frozen sidecar ships one.
LEFT_OUT = re.compile(r"^(_tkinter|_dbm|_gdbm|_crypt|_test\w*|_ctypes_test|xxlimited\w*|xxsubtype)\.|^(lib)?(tcl|tk|tix)\d|^zlib1\.dll$",
                      re.I)
# CPython's own binaries: libpython, pythonXY.dll and the extension modules.
CPYTHON_BINARY = re.compile(r"^(lib)?python3[\d.]*\.(dll|dylib|so(\.\d+)*)$|\.pyd$|\.cpython-[^/]*\.so$", re.I)
# The interpreter's own library (not the stable-ABI python3.dll or libpython3.so), which every freeze carries.
PYTHON_LIBRARY = re.compile(r"^python3\d+\.dll$|^libpython3\.\d+\.(dylib|so\.\d+(\.\d+)*)$", re.I)


def read_url(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as response:
        data: bytes = response.read()
    return data


def fetch(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not dest.exists():
        dest.write_bytes(read_url(url))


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
            entry.files.append(dest.relative_to(OUT).as_posix())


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
                entry.files.append(dest.relative_to(OUT).as_posix())
            if not rule.urls:  # the Microsoft runtime: conda-forge's vc14_runtime texts, in the Windows engines
                entry.files += vc_runtime_texts(target)
            entries.append(entry)
    return entries


def python_entries(dists: list[metadata.Distribution], cpython: Entry) -> list[Entry]:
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
            entry.files.append(dest.relative_to(OUT).as_posix())
            entry.license = "MIT AND LGPL-2.1 (CUDA/OpenCL platforms)" if dist.metadata["Name"].lower() == "openmm" else entry.license
        entries.append(entry)
    # The interpreter (interpreter_entries) and the PyInstaller bootloader are part of the frozen sidecar.
    entries.append(cpython)
    try:
        pyi = metadata.distribution("pyinstaller")
        entry = Entry("python", "PyInstaller-bootloader", pyi.version, "GPL-2.0-or-later WITH Bootloader-exception",
                      source="PyInstaller (only the bootloader is shipped; its exception permits this)")
        copy_texts(entry, [Path(str(pyi.locate_file(f))) for f in pyi.files or [] if LICENSE_NAME.match(Path(str(f)).name)])
        entries.append(entry)
    except metadata.PackageNotFoundError:
        pass
    return entries


@dataclass
class Found:
    """A BUILTINS library in the interpreter's binaries."""

    rule: Builtin
    version: str  # "" for CPython's own copy of a library that states no version
    cpython_copy: bool  # CPython's own copy rather than the release that the download list names
    binaries: list[str]  # the binaries that carry it
    download: dict[str, Any]  # the download list's entry for this version ({} if it has none)


@dataclass
class Interpreter:
    """The interpreter the sidecar is frozen with, and the libraries in what the frozen sidecar ships of it."""

    home: Path
    version: str
    build: str  # python-build-standalone's release tag
    found: list[Found]


def parse_downloads(name: str, text: str) -> dict[str, dict[str, Any]]:
    """python-build-standalone's download list: downloads.json, or the DOWNLOADS literal of downloads.py in
    releases before the JSON file."""
    if name.endswith(".json"):
        return dict(json.loads(text))
    for node in ast.parse(text).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "DOWNLOADS" for t in node.targets):
            return dict(ast.literal_eval(node.value))
    raise ValueError(f"{name}: no DOWNLOADS literal")


def pbs_downloads(tag: str) -> dict[str, dict[str, Any]]:
    for name in ("downloads.json", "downloads.py"):
        try:
            return parse_downloads(name, read_url(PBS_LIST.format(tag=tag, name=name)).decode("utf-8"))
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
    raise SystemExit(f"python-build-standalone {tag}: no download list in pythonbuild/")


def download_version(download: dict[str, Any]) -> str:
    """A download list entry's version, as the project's release tags spell it (SQLite: 3.54.1, not 3.54.1.0)."""
    version = str(download.get("actual_version") or download.get("version") or "")
    return re.sub(r"^(\d+\.\d+\.\d+)\.0$", r"\1", version)


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", version))


def interpreter_libraries(binaries: dict[str, bytes], downloads: dict[str, dict[str, Any]]) -> list[Found]:
    """The BUILTINS libraries in the given binaries (file name -> contents), with the version each states or,
    failing that, the download list's. A library whose sources CPython carries a copy of is that copy when the
    version it states is not the listed one or, if it states none, when its binaries lack the listed version."""
    found = []
    for rule in BUILTINS:
        holders: list[str] = []
        stated: set[str] = set()
        for name, data in binaries.items():
            groups = [m.groups() for m in re.finditer(rule.evidence.encode(), data)] if rule.evidence else []
            if groups or (rule.files and re.fullmatch(rule.files, name, re.I)):
                holders.append(name)
            stated |= {group.decode("ascii") for match in groups for group in match if group}
        if not holders:
            continue
        listed = [d for key, d in sorted(downloads.items()) if rule.key and re.fullmatch(rule.key, key)]
        if stated:
            version = max(stated, key=version_key)
        else:
            version = download_version(listed[0]) if len(listed) == 1 else rule.version
        download = next((d for d in listed if download_version(d) == version), {})
        if rule.cpython_copy and download and not stated and not any(version.encode() in binaries[n] for n in holders):
            download = {}
        copy = rule.cpython_copy and not download
        found.append(Found(rule, "" if copy and not stated else version, copy, sorted(holders), download))
    return found


def interpreter_binaries(home: Path) -> list[Path]:
    """The interpreter's shared libraries and extension modules: lib/ and lib-dynload/ (Linux, macOS), and the
    DLLs at the top and in DLLs/ (Windows)."""
    patterns = ("lib/*.so*", "lib/*.dylib", "lib/python3*/lib-dynload/*.so", "*.dll", "DLLs/*.pyd", "DLLs/*.dll")
    return sorted({p for pattern in patterns for p in home.glob(pattern) if p.is_file() and not p.is_symlink()})


def shipped_binaries(binaries: list[Path], frozen: Path | None) -> list[Path]:
    """The binaries that the frozen sidecar carries (by file name) or, before freezing, all but LEFT_OUT. Stops the
    collection if the frozen sidecar carries one of LEFT_OUT, or not the interpreter's own library."""
    if frozen is None or not frozen.is_dir():
        return [b for b in binaries if not LEFT_OUT.search(b.name)]
    names = {p.name.lower() for p in frozen.rglob("*") if p.is_file()}
    shipped = [b for b in binaries if b.name.lower() in names]
    left_out = [b.name for b in shipped if LEFT_OUT.search(b.name)]
    if left_out:
        raise SystemExit("The frozen sidecar carries interpreter binaries that the licence notices leave out (LEFT_OUT "
                         f"in scripts/collect_licenses.py): {', '.join(left_out)}")
    library = sorted(b.name for b in binaries if PYTHON_LIBRARY.search(b.name))
    if library and not any(PYTHON_LIBRARY.search(b.name) for b in shipped):
        # Matching by name would otherwise list none of the interpreter's libraries, and say nothing.
        raise SystemExit(f"The frozen sidecar at {frozen} carries no {' or '.join(library)}: it was frozen with another "
                         "interpreter, or the library was renamed. Collect the licences with the interpreter that froze "
                         "it (--python-home).")
    return shipped


def unexplained(binaries: dict[str, bytes], found: list[Found]) -> list[str]:
    """Binaries that are not CPython's own and carry no BUILTINS library: their contents would ship unnamed."""
    held = {name for f in found for name in f.binaries}
    return sorted(name for name in binaries if not CPYTHON_BINARY.search(name) and name not in held)


def cpython_version(home: Path) -> str:
    """The CPython version of an installation, from its patchlevel.h."""
    for header in sorted(home.glob("include/**/patchlevel.h")):
        match = re.search(r'#define\s+PY_VERSION\s+"([^"]+)"', header.read_text(encoding="utf-8", errors="replace"))
        if match:
            return match.group(1)
    raise SystemExit(f"{home}: no include/…/patchlevel.h, so not a CPython installation")


def interpreter(home: Path, frozen: Path | None) -> Interpreter:
    """The interpreter at `home`, read as files, and the BUILTINS libraries in what the frozen sidecar ships of it.
    Stops the collection for an interpreter that is not uv's managed CPython of the checked version, or that ships
    a binary no rule explains."""
    version = cpython_version(home)
    if not version.startswith(CHECKED_CPYTHON + "."):
        raise SystemExit(f"BUILTINS in scripts/collect_licenses.py were checked against python-build-standalone's "
                         f"CPython {CHECKED_CPYTHON} builds; check them against CPython {version}'s "
                         "(tests/fixtures/interpreter-libraries.json)")
    build_file = home / "BUILD"
    build = build_file.read_text(encoding="utf-8").strip() if build_file.is_file() else ""
    if not re.fullmatch(r"\d{8}", build):
        raise SystemExit(f"{home} is not uv's managed CPython: it has no BUILD file naming its python-build-standalone "
                         "release. The release freezes the sidecar with that interpreter (release.yml); --python-home "
                         "names an installation of it.")
    binaries = {p.name: p.read_bytes() for p in shipped_binaries(interpreter_binaries(home), frozen)}
    found = interpreter_libraries(binaries, pbs_downloads(build))
    left = unexplained(binaries, found)
    if left:
        raise SystemExit("Binaries of the interpreter that no BUILTINS rule in scripts/collect_licenses.py explains: "
                         + ", ".join(left))
    return Interpreter(home, version, build, found)


def source_archive(found: Found) -> tarfile.TarFile:
    """A library's source archive as the download list names it, checked against the list's SHA-256."""
    url = found.download.get("url")
    if not url:
        raise SystemExit(f"{found.rule.name} {found.version}: python-build-standalone's download list has no "
                         "source archive of this version")
    data = read_url(url)
    if hashlib.sha256(data).hexdigest() != found.download.get("sha256"):
        raise SystemExit(f"{url}: not the archive that python-build-standalone's download list names (SHA-256)")
    return tarfile.open(fileobj=io.BytesIO(data))


def archive_member(archive: tarfile.TarFile, name: str) -> bytes:
    try:
        handle = archive.extractfile(name)
    except KeyError:
        handle = None
    if handle is None:
        raise SystemExit(f"{name}: not a file in the source archive")
    return handle.read()


def source_headers(archive: tarfile.TarFile, directory: str) -> str:
    """The licence headers of the C sources directly in `directory` of an archive: each distinct leading comment
    that states a copyright or a dedication to the public domain, after the files that carry it."""
    headers: dict[str, list[str]] = {}
    for member in sorted(archive.getmembers(), key=lambda m: m.name):
        rest = member.name.removeprefix(directory)
        if not member.isfile() or rest == member.name or "/" in rest or not rest.endswith((".c", ".h")):
            continue
        comment = re.match(r"\s*/\*(.*?)\*/", archive_member(archive, member.name).decode("utf-8", "replace"), re.S)
        if comment and re.search(r"copyright|public domain", comment.group(1), re.I):
            body = "\n".join(re.sub(r"^\s*\* ?", "", line).rstrip() for line in comment.group(1).splitlines()).strip()
            headers.setdefault(body, []).append(rest)
    return "\n\n".join(f"{', '.join(files)}:\n\n{body}" for body, files in headers.items()) + "\n"


def vc_runtime_texts(target: Path) -> list[str]:
    """The Microsoft Visual C++ runtime's licence: conda-forge's vc14_runtime texts, from the Windows engines."""
    files = []
    for path in sorted(p for p in (ROOT / "engines").glob("windows-*/*/share/licenses/conda/vc14_runtime/**/*")
                       if p.is_file())[:5]:
        dest = target / path.name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, dest)
        files.append(dest.relative_to(OUT).as_posix())
    return files


def builtin_texts(found: Found, target: Path) -> list[str]:
    """A BUILTINS library's licence texts, saved in `target`: URLs at its version, or parts of the source archive
    that the download list names."""
    version, files = found.version, []
    archive: tarfile.TarFile | None = None
    for text in found.rule.texts:
        kind, _, part = text.partition(":") if text.startswith(("archive:", "headers:")) else ("url", "", text)
        if kind == "url":
            url = part.format(v=version, v_=version.replace(".", "_"))
            dest = target / text_name(url)
            fetch(url, dest)
        else:
            archive = archive or source_archive(found)
            member = part.format(v=version)
            dest = target / (member.rsplit("/", 1)[-1] if kind == "archive" else "source-headers.txt")
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(archive_member(archive, member) if kind == "archive" else source_headers(archive, member).encode())
        files.append(dest.relative_to(OUT).as_posix())
    if not found.rule.texts:
        files = vc_runtime_texts(target)
    return files


def interpreter_entries(interp: Interpreter) -> tuple[Entry, list[Entry]]:
    """CPython's entry, with its LICENSE.txt and license.rst (which also carries the licences of the code CPython
    includes from other projects), and one for each library built into the interpreter."""
    home, version = interp.home, interp.version
    minor = ".".join(version.split(".")[:2])
    cpython = Entry("python", "CPython", version, "PSF-2.0",
                    source=f"python.org; built by python-build-standalone {interp.build}")
    copy_texts(cpython, [next((c for c in (home / "lib" / f"python{minor}" / "LICENSE.txt", home / "LICENSE.txt",
                                           home / "Lib" / "LICENSE.txt") if c.is_file()), home / "LICENSE.txt")])
    notes = OUT / "python" / f"CPython-{safe(version)}" / "license.rst"
    fetch(CPYTHON_TEXTS.format(version=version), notes)
    cpython.files.append(notes.relative_to(OUT).as_posix())
    entries = []
    for found in interp.found:
        rule = found.rule
        use = f"in {', '.join(found.binaries)}" + (f"; CPython {version}'s own copy" if found.cpython_copy else "")
        entry = Entry("interpreter", rule.name, found.version or f"CPython {version}'s copy", rule.license,
                      source=found.download.get("url") or (f"CPython {version}" if found.cpython_copy else
                                                           f"python-build-standalone {interp.build}"), use=use)
        if found.version:
            entry.files = builtin_texts(found, OUT / "interpreter" / f"{safe(rule.name).strip('_')}-{safe(found.version)}")
        else:  # CPython's copy of a library that states no version: license.rst carries its text
            entry.files.append(notes.relative_to(OUT).as_posix())
        entries.append(entry)
    return cpython, entries


def npm_entries(package: str = "ui", group: str = "npm") -> list[Entry]:
    # shutil.which finds pnpm.cmd on Windows, which CreateProcess will not resolve from a bare name.
    pnpm = shutil.which("pnpm") or "pnpm"
    out = subprocess.run([pnpm, "--dir", str(ROOT / package), "list", "--prod", "--json", "--depth", "Infinity"],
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
        # An optional dependency for another platform is listed but not installed (e.g. @node-rs/argon2's
        # android build on Linux). Nothing of it is shipped from here, so there is nothing to collect.
        if not path.is_dir():
            continue
        pkg = json.loads((path / "package.json").read_text(encoding="utf-8")) if (path / "package.json").exists() else {}
        lic = pkg.get("license") if isinstance(pkg.get("license"), str) else (pkg.get("license") or {}).get("type", "see text")
        entry = Entry(group, name, version, lic or "see text", source=f"npm {name}@{version}")
        copy_texts(entry, [p for p in path.iterdir() if LICENSE_NAME.match(p.name)])
        if not entry.files and name in NPM_EXTRA:
            major, minor, patch = (int(x) for x in version.split(".")[:3])
            for url in NPM_EXTRA[name]:
                dest = OUT / group / f"{safe(name)}-{safe(version)}" / url.rsplit("/", 1)[1]
                fetch(url.format(major=major, minor=minor, patch=patch), dest)
                entry.files.append(dest.relative_to(OUT).as_posix())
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
            entry.files.append(dest.relative_to(OUT).as_posix())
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
                entry.files.append(dest.relative_to(OUT).as_posix())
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
            entry.files.append(dest.relative_to(OUT).as_posix())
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
            entry.files.append(dest.relative_to(OUT).as_posix())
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Collect the licence texts of everything MoleculeForge ships into LICENSES/.")
    parser.add_argument("--python-home", type=Path, default=Path(sys.base_prefix),
                        help="the installation of the interpreter that the sidecar is frozen with, read as files and "
                             "never run (default: this interpreter's)")
    parser.add_argument("--frozen", type=Path, default=ROOT / "compute" / "dist" / "compute",
                        help="the frozen sidecar, whose interpreter binaries are the ones listed (default: PyInstaller's "
                             "output; before freezing, every binary but the ones the freeze leaves out)")
    args = parser.parse_args(argv)
    dists = runtime_distributions()
    # Nothing ships without its licence text: a library a wheel bundles that no VENDORED rule names stops
    # the collection (and so the release) until a rule says what it is, and so does a binary of the
    # interpreter that no BUILTINS rule explains.
    unknown = [f"{d.metadata['Name']} {d.version}: {path}" for d in dists
               for path in bundled_libraries(d.metadata["Name"], [str(f) for f in d.files or []])[1]]
    if unknown:
        print("Libraries bundled in Python packages that no VENDORED rule in scripts/collect_licenses.py names:",
              *unknown, sep="\n  ", file=sys.stderr)
        return 1
    if not args.frozen.is_dir():
        print(f"No frozen sidecar at {args.frozen}: listing the interpreter's binaries that a freeze ships")
    interp = interpreter(args.python_home.resolve(), args.frozen)
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()
    cpython, builtins = interpreter_entries(interp)
    npm = npm_entries()
    server = npm_entries("server", "server")
    android = android_entries()
    groups = [("Compute sidecar (Python)", python_entries(dists, cpython)),
              ("Libraries inside the sidecar's Python interpreter", builtins),
              ("Libraries inside the sidecar's Python packages", vendored_entries(dists)),
              ("User interface (npm)", npm),
              ("Game server (npm; run by whoever hosts the game, not shipped in any app)", server),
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
             "of MPL- or LGPL-licensed code is published is stated next to it. The sidecar's Python interpreter is",
             "a python-build-standalone build of CPython: the libraries built into it are listed with the binaries",
             "that carry them, and CPython's `license.rst` holds the licences of the code CPython itself includes.",
             ""]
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
                    e.files.append(dest.relative_to(OUT).as_posix())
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
