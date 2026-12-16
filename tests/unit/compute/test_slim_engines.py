"""scripts/slim_engines.py removes from the Windows engine folders only what the engines never load.

The PE reader is checked here on small synthetic images (imports, delay-loaded imports, forwarded
exports); on v1.0.0's 746 real programs and libraries it found every DLL that objdump lists, plus the
delay-loaded ones objdump omits. The slimming is checked on a fake engines/windows-x64 folder.
"""

from __future__ import annotations

import importlib.util
import struct
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[3]
IMAGE_BASE = 0x180000000
IMAGE_BASE_32 = 0x400000
SECTION_RVA = 0x1000


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("slim_engines", ROOT / "scripts" / "slim_engines.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


se = _load()


def make_pe(path: Path, imports: tuple[str, ...] = (), delayed: tuple[str, ...] = (),
            forwards: tuple[str, ...] = (), pe32: bool = False, old_style_delay: bool = False) -> Path:
    """Write a minimal PE32+ (or PE32) image whose only section holds the given import, delay-import
    and export tables. ``forwards`` are forwarder strings such as ``openblas.dll.dgemm_``; one
    ordinary export is added so the reader must tell the two apart. Old-style delay descriptors,
    from 32-bit images, hold virtual addresses instead of RVAs."""
    image_base = IMAGE_BASE_32 if pe32 else IMAGE_BASE
    section = bytearray(0x800)
    strings = 0x600

    def put_string(value: str) -> int:
        nonlocal strings
        rva = SECTION_RVA + strings
        section[strings:strings + len(value) + 1] = value.encode("ascii") + b"\0"
        strings += len(value) + 1
        return rva

    for index, name in enumerate(imports):  # IMAGE_IMPORT_DESCRIPTOR: name RVA at +12
        struct.pack_into("<5I", section, 20 * index, 0, 0, 0, put_string(name), 0)
    for index, name in enumerate(delayed):  # IMAGE_DELAYLOAD_DESCRIPTOR: attributes, name
        rva = put_string(name)
        struct.pack_into("<II", section, 0x100 + 32 * index, 0 if old_style_delay else 1,
                         rva + image_base if old_style_delay else rva)
    export_rva, export_size = SECTION_RVA + 0x200, 0x400  # the directory, its function table, forwarders
    functions = [SECTION_RVA + 0x7F0]  # an ordinary export: code outside the export directory
    forwarder_at = 0x300
    for value in forwards:
        functions.append(SECTION_RVA + forwarder_at)
        section[forwarder_at:forwarder_at + len(value) + 1] = value.encode("ascii") + b"\0"
        forwarder_at += len(value) + 1
    struct.pack_into("<III", section, 0x200 + 20, len(functions), 0, SECTION_RVA + 0x228)
    for index, rva in enumerate(functions):
        struct.pack_into("<I", section, 0x228 + 4 * index, rva)

    header = bytearray(0x200)
    header[0:2] = b"MZ"
    struct.pack_into("<I", header, 0x3C, 0x80)
    header[0x80:0x84] = b"PE\0\0"
    optional_size = 224 if pe32 else 240
    struct.pack_into("<HHIIIHH", header, 0x84, 0x14C if pe32 else 0x8664, 1, 0, 0, 0, optional_size, 0x2022)
    optional = 0x98
    if pe32:
        struct.pack_into("<HxxxxxxxxxxxxxxxxxxxxxxxxxxI", header, optional, 0x10B, image_base)
        struct.pack_into("<I", header, optional + 92, 16)
        directories = optional + 96
    else:
        struct.pack_into("<H", header, optional, 0x20B)
        struct.pack_into("<Q", header, optional + 24, image_base)
        struct.pack_into("<I", header, optional + 108, 16)
        directories = optional + 112
    struct.pack_into("<II", header, directories, export_rva, export_size)
    if imports:
        struct.pack_into("<II", header, directories + 8, SECTION_RVA, 20 * (len(imports) + 1))
    if delayed:
        struct.pack_into("<II", header, directories + 8 * 13, SECTION_RVA + 0x100, 32 * (len(delayed) + 1))
    section_header = optional + optional_size
    header[section_header:section_header + 8] = b".rdata\0\0"
    struct.pack_into("<IIII", header, section_header + 8, len(section), SECTION_RVA, len(section), 0x200)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(bytes(header) + bytes(section))
    return path


def test_reads_imports_delay_loaded_imports_and_forwarded_exports(tmp_path: Path) -> None:
    image = make_pe(tmp_path / "libblas.dll", imports=("KERNEL32.dll", "libgfortran-5.dll"),
                    delayed=("ole32.dll",), forwards=("openblas.dll.dgemm_", "NTDLL.RtlAllocateHeap"))
    assert se.pe_dependencies(image) == {"kernel32.dll", "libgfortran-5.dll", "ole32.dll", "openblas.dll", "ntdll.dll"}


def test_reads_32_bit_images_and_old_style_delay_descriptors(tmp_path: Path) -> None:
    image = make_pe(tmp_path / "a.dll", imports=("USER32.dll",), delayed=("propsys.dll",),
                    forwards=("kernel32.Sleep",), pe32=True, old_style_delay=True)
    assert se.pe_dependencies(image) == {"user32.dll", "propsys.dll", "kernel32.dll"}


def test_refuses_files_that_are_not_pe_images(tmp_path: Path) -> None:
    (tmp_path / "x.dll").write_bytes(b"#!/bin/sh\n" + b"\0" * 100)
    with pytest.raises(se.PEError):
        se.pe_dependencies(tmp_path / "x.dll")


def fake_engines(root: Path) -> Path:
    """engines/windows-x64 shaped like v1.0.0's, in miniature."""
    engines = root / "windows-x64"
    xtb = engines / "xtb"
    bin_dir = xtb / "Library" / "bin"
    make_pe(bin_dir / "xtb.exe", imports=("libxtb-6.dll", "api-ms-win-crt-runtime-l1-1-0.dll", "KERNEL32.dll"))
    make_pe(bin_dir / "libxtb-6.dll", imports=("libblas.dll", "libgfortran-5.dll"))
    make_pe(bin_dir / "libblas.dll", forwards=("openblas.dll.dgemm_",))
    make_pe(bin_dir / "openblas.dll", imports=("VCRUNTIME140.dll", "ucrtbase.dll"))
    make_pe(bin_dir / "libgfortran-5.dll", delayed=("libquadmath-0.dll",))
    make_pe(bin_dir / "libquadmath-0.dll")
    make_pe(bin_dir / "vcruntime140.dll")
    make_pe(bin_dir / "ucrtbase.dll")
    make_pe(bin_dir / "api-ms-win-crt-runtime-l1-1-0.dll", forwards=("ucrtbase.dll._initterm",))
    make_pe(bin_dir / "tblite.exe", imports=("libtblite-0.dll",))  # a dependency's command-line tool
    make_pe(bin_dir / "libtblite-0.dll")
    make_pe(bin_dir / "vcamp140.dll")
    (xtb / "Library" / "share" / "xtb").mkdir(parents=True)
    (xtb / "Library" / "share" / "xtb" / "param_gfn2-xtb.txt").write_text("parameters")
    make_pe(xtb / "ucrtbase.dll")  # runtime copies in the prefix root, for a python.exe
    make_pe(xtb / "vcruntime140.dll")
    (xtb / "conda-meta").mkdir()
    (xtb / "conda-meta" / "xtb-6.8.0.json").write_text("{}")
    mopac = engines / "mopac" / "Library" / "bin"
    make_pe(mopac / "mopac.exe", imports=("libmopac.dll",))
    make_pe(mopac / "libmopac.dll")
    make_pe(mopac / "mopac-param.exe", imports=("libmopac.dll",))
    llama = engines / "llama"
    make_pe(llama / "llama-server.exe", imports=("llama.dll", "MSVCP140.dll"))
    make_pe(llama / "llama.dll", imports=("ggml.dll",))
    make_pe(llama / "ggml.dll")
    make_pe(llama / "ggml-cpu-haswell.dll", imports=("VCRUNTIME140.dll",))  # loaded at run time, not imported
    make_pe(llama / "ggml-vulkan.dll", imports=("vulkan-1.dll",))
    for name in ("msvcp140.dll", "vcruntime140.dll", "vcomp140.dll", "concrt140.dll"):
        make_pe(llama / name)
    return engines


def files_under(folder: Path) -> set[str]:
    return {p.relative_to(folder).as_posix() for p in folder.rglob("*") if p.is_file()}


def test_keeps_exactly_what_the_engines_load(tmp_path: Path) -> None:
    engines = fake_engines(tmp_path)
    removed = se.slim(engines, None)
    assert {p.relative_to(engines).as_posix() for p in removed} == {
        "xtb/Library/bin/ucrtbase.dll", "xtb/Library/bin/api-ms-win-crt-runtime-l1-1-0.dll",
        "xtb/Library/bin/tblite.exe", "xtb/Library/bin/libtblite-0.dll", "xtb/Library/bin/vcamp140.dll",
        "xtb/ucrtbase.dll", "xtb/vcruntime140.dll",
        "mopac/Library/bin/mopac-param.exe",
        "llama/vcomp140.dll", "llama/concrt140.dll",
    }
    assert files_under(engines) == {
        "xtb/Library/bin/xtb.exe", "xtb/Library/bin/libxtb-6.dll", "xtb/Library/bin/libblas.dll",
        "xtb/Library/bin/openblas.dll", "xtb/Library/bin/libgfortran-5.dll", "xtb/Library/bin/libquadmath-0.dll",
        "xtb/Library/bin/vcruntime140.dll", "xtb/Library/share/xtb/param_gfn2-xtb.txt",
        "xtb/conda-meta/xtb-6.8.0.json",
        "mopac/Library/bin/mopac.exe", "mopac/Library/bin/libmopac.dll",
        "llama/llama-server.exe", "llama/llama.dll", "llama/ggml.dll", "llama/ggml-cpu-haswell.dll",
        "llama/ggml-vulkan.dll", "llama/msvcp140.dll", "llama/vcruntime140.dll",
    }
    assert se.slim(engines, None) == []  # a second run finds nothing more


def test_dry_run_removes_nothing(tmp_path: Path) -> None:
    engines = fake_engines(tmp_path)
    before = files_under(engines)
    assert se.slim(engines, None, dry_run=True)
    assert files_under(engines) == before


def test_refuses_to_slim_when_a_kept_file_needs_a_missing_library(tmp_path: Path) -> None:
    engines = fake_engines(tmp_path)
    make_pe(engines / "mopac" / "Library" / "bin" / "libmopac.dll", imports=("libgone.dll", "KERNEL32.dll"))
    system = tmp_path / "System32"
    system.mkdir()
    (system / "kernel32.dll").write_bytes(b"")  # vulkan-1.dll is absent: it comes with a graphics driver
    before = files_under(engines)
    with pytest.raises(SystemExit, match=r"libmopac\.dll needs libgone\.dll"):
        se.slim(engines, system)
    assert files_under(engines) == before


def test_a_missing_engine_stops_the_build(tmp_path: Path) -> None:
    engines = fake_engines(tmp_path)
    (engines / "mopac" / "Library" / "bin" / "mopac.exe").unlink()
    with pytest.raises(SystemExit, match=r"mopac\.exe is missing"):
        se.slim(engines, None)


def test_other_platforms_are_left_as_they_are(capsys: pytest.CaptureFixture[str]) -> None:
    assert se.main(["--platform", "linux-x64"]) == 0
    assert "nothing to slim" in capsys.readouterr().out


def test_the_release_build_slims_the_engines_before_testing_them() -> None:
    workflow = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    fetch = workflow.index("scripts/fetch_engines.py --platform")
    slim = workflow.index("scripts/slim_engines.py --platform")
    tests = workflow.index("Tests on this platform")
    staging = workflow.index("scripts/stage_resources.py --platform")
    assert fetch < slim < tests < staging
