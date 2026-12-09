"""Every library that the sidecar's Python wheels bundle ships with its licence text.

Wheels copy the shared libraries a package links into the wheel, and some packages link others in
statically. numpy, SciPy and Pillow append those libraries' texts to their own licence files; PySCF,
h5py, RDKit and uharfbuzz do not, so scripts/collect_licenses.py names them (VENDORED) and fetches their
texts. tests/fixtures/wheel-libraries.json lists the libraries in the wheels that compute/uv.lock pins,
read from the Linux, macOS and Windows wheels themselves, so these tests check every platform's
release from here: a library that no rule names would ship without its text, and stops the collection.
"""

from __future__ import annotations

import importlib.util
import json
import sys
import tomllib
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = json.loads((ROOT / "tests" / "fixtures" / "wheel-libraries.json").read_text(encoding="utf-8"))


def _load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # dataclasses look their module up there
    spec.loader.exec_module(module)
    return module


collect_licenses = _load("collect_licenses")
RULES = {rule.name: rule for rule in collect_licenses.VENDORED}


def components(wheel: str) -> set[str]:
    entry = FIXTURE[wheel]
    return set(collect_licenses.bundled_libraries(entry["package"], entry["files"])[0])


@pytest.mark.parametrize("wheel", sorted(FIXTURE))
def test_every_library_a_wheel_bundles_is_named(wheel: str) -> None:
    entry = FIXTURE[wheel]
    assert collect_licenses.bundled_libraries(entry["package"], entry["files"])[1] == []


def test_each_platform_lists_what_its_own_wheels_bundle() -> None:
    pyscf = {"libcint", "libxc", "XCFun"}
    assert components("pyscf-2.15.0 (Linux x86-64, installed)") == pyscf | {"OpenBLAS", "GCC runtime libraries"}
    assert components("pyscf-2.15.0-py3-none-macosx_11_0_arm64.whl") == pyscf
    assert components("pyscf-2.15.0-py3-none-macosx_10_9_x86_64.whl") == pyscf
    assert components("pyscf-2.15.0-py3-none-win_amd64.whl") == pyscf | {"OpenBLAS", "GCC runtime libraries",
                                                                        "winpthreads (MinGW-w64)"}
    assert components("h5py-3.16.0 (Linux x86-64, installed)") == {"HDF5", "libaec"}
    assert components("h5py-3.16.0-cp312-cp312-macosx_11_0_arm64.whl") == {"HDF5", "zlib"}
    assert components("h5py-3.16.0-cp312-cp312-win_amd64.whl") == {"HDF5", "zlib"}
    # Boost's iostreams library contains bzip2 and zlib on every platform.
    assert components("rdkit-2026.9.2 (Linux x86-64, installed)") == {"Boost", "bzip2", "zlib"}
    assert components("rdkit-2025.9.3-cp312-cp312-macosx_10_15_x86_64.whl") == {"Boost", "bzip2", "zlib"}
    assert components("rdkit-2026.9.2-cp312-cp312-win_amd64.whl") == {
        "Boost", "bzip2", "zlib", "Brotli", "cairo", "Fontconfig", "FreeType", "Expat", "libpng", "pixman",
        "Microsoft Visual C++ runtime"}
    for wheel in [w for w in FIXTURE if w.startswith("uharfbuzz")]:
        assert components(wheel) == {"HarfBuzz"}, wheel
    # Their own licence files carry the texts of what they bundle; OpenMM's libraries are its own.
    for wheel in [w for w in FIXTURE if w.startswith(("numpy", "scipy", "pillow", "openmm", "OpenMM"))]:
        assert components(wheel) == set(), wheel


def test_a_library_no_rule_names_is_reported() -> None:
    assert collect_licenses.bundled_libraries(
        "rdkit", ["rdkit.libs/libnewdep-0123abcd.so.1", "rdkit/rdBase.so", "rdkit.libs/libRDKitGraphMol-a264b352.so.1"]
    )[1] == ["rdkit.libs/libnewdep-0123abcd.so.1"]
    assert collect_licenses.bundled_libraries("pyscf", ["pyscf/lib/libnewdep.so", "pyscf/lib/libdft.so"])[1] == [
        "pyscf/lib/libnewdep.so"]
    assert collect_licenses.bundled_libraries("h5py", ["h5py/.dylibs/libnewdep.1.dylib"])[1] == [
        "h5py/.dylibs/libnewdep.1.dylib"]


@pytest.mark.parametrize(("filename", "stem"), [
    ("libgfortran-040039e1-0352e75f.so.5.0.0", "libgfortran"),
    ("cairo-2-a1462c5ce3e36392464934de9018aa59.dll", "cairo"),
    ("pixman-1-0-5be2d4dc55d2cf07cc1cb00bb2dcf42a.dll", "pixman"),
    ("libz.1.3.2.dylib", "libz"),
    ("libopenblas-r0-f650aae0.3.3.so", "libopenblas-r0"),
    ("libstdc++-6.dll", "libstdc++"),
    ("_harfbuzz.abi3.so", "_harfbuzz"),
])
def test_library_names_lose_the_builders_hashes_and_versions(filename: str, stem: str) -> None:
    assert collect_licenses.library_stem(filename) == stem


def test_versions_are_read_from_the_library(tmp_path: Path) -> None:
    linux = tmp_path / "libopenblas-r0-f650aae0.3.3.so"
    linux.write_bytes(b"\0")
    windows = tmp_path / "libopenblas.dll"
    windows.write_bytes(b"\0OpenBLAS 0.3.34 DYNAMIC_ARCH NO_AFFINITY\0")
    runtime = tmp_path / "libgfortran-5.dll"
    runtime.write_bytes(b"\0GCC: (Rev6, Built by MSYS2 project) 16.2.0\0")
    silent = tmp_path / "libgomp-a34b3233.so.1.0.0"
    silent.write_bytes(b"\0")
    assert collect_licenses.library_version(RULES["OpenBLAS"], linux) == "0.3.3"
    assert collect_licenses.library_version(RULES["OpenBLAS"], windows) == "0.3.34"
    assert collect_licenses.library_version(RULES["GCC runtime libraries"], runtime) == "16.2.0"
    assert collect_licenses.library_version(RULES["GCC runtime libraries"], silent) == ""


def test_fixed_versions_come_from_wheels_the_lock_file_pins() -> None:
    """A version that a library does not state was read from one wheel: updating that package in
    compute/uv.lock must update the rule (and its texts) too."""
    lock = tomllib.loads((ROOT / "compute" / "uv.lock").read_text(encoding="utf-8"))
    pinned: dict[str, set[str]] = {}
    for package in lock["package"]:
        pinned.setdefault(package["name"], set()).add(package["version"])
    for rule in collect_licenses.VENDORED:
        package, version = rule.checked
        assert bool(package) == bool(rule.version), rule.name
        if package:
            assert version in pinned[package], (rule.name, version, pinned[package])


def test_texts_from_a_git_web_view_keep_their_file_name() -> None:
    assert collect_licenses.text_name(
        "https://sourceware.org/git/?p=bzip2.git;a=blob_plain;f=LICENSE;hb=bzip2-1.0.8") == "LICENSE"
    assert collect_licenses.text_name(
        "https://gitlab.freedesktop.org/freetype/freetype/-/raw/VER-2-14-3/docs/FTL.TXT") == "FTL.TXT"


def test_the_repository_snapshot_carries_the_texts() -> None:
    """LICENSES/ in the repository is generated on Linux: it holds the texts of what the Linux wheels bundle."""
    notices = (ROOT / "LICENSES" / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    for name in sorted(components("pyscf-2.15.0 (Linux x86-64, installed)") | components("h5py-3.16.0 (Linux x86-64, installed)")
                       | components("rdkit-2026.9.2 (Linux x86-64, installed)") | {"HarfBuzz"}):
        folder = ROOT / "LICENSES" / "bundled" / collect_licenses.safe(name)
        assert folder.is_dir() and any(folder.iterdir()), name
        assert f"| {name} |" in notices, name
