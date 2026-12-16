#!/usr/bin/env python3
"""Remove from the Windows engine folders the programs and libraries the engines never load.

v1.0.0's Windows installer held 746 programs and libraries, and the conda-forge engines (xtb and
MOPAC) brought 268 of them, although each runs one program with about twenty libraries:

* the Visual C++ and Universal CRT runtime packages put every runtime DLL into the prefix root as
  well as Library/bin, for a python.exe these prefixes do not have;
* Library/bin also holds API-set forwarders (api-ms-win-*.dll) and an app-local ucrtbase.dll, which
  Windows 10 and later never load: the loader resolves API sets itself and always uses the system's
  Universal CRT (MoleculeForge needs Windows 10 1809 or later);
* and command-line tools of the engines' dependencies (dftd4.exe, tblite.exe, ...), with the
  libraries only they use.

With the sidecar's own exclusions this halves the files the installer writes, so no program that
never runs is shipped and antivirus software has half as many files to check. On GitHub's runners
it made installing only about 6% faster, because unpacking the installer takes most of the time
(BUILD_LOG.md, *Installer timing*).

In each conda engine's Library/bin this keeps the engine's program and every DLL it loads: its
imports, its delay-loaded imports and the DLLs its libraries forward exports to (libblas.dll and
liblapack.dll forward every routine to openblas.dll), followed transitively. llama.cpp loads its CPU
and GPU back-ends at run time instead of importing them, so there every ggml back-end is kept and
only the Visual C++ runtime DLLs that nothing imports are removed.

Before deleting anything it checks that every dependency of every kept file is met: by a kept file,
by an API set, by a GPU driver (vulkan-1.dll) or, when run on Windows, by the system directory.

    python scripts/slim_engines.py --platform windows-x64 [--dry-run]

Other platforms are left as they are. Run it after scripts/fetch_engines.py and before the tests,
so that the tests exercise exactly the files that ship.
"""

from __future__ import annotations

import argparse
import os
import struct
import sys
from collections.abc import Callable, Iterable
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PE_SUFFIXES = (".dll", ".exe", ".pyd")
CONDA_ENGINES = {"xtb": "xtb.exe", "mopac": "mopac.exe"}
LLAMA_PROGRAM = "llama-server.exe"
VC_RUNTIME = ("concrt140", "msvcp140", "vcamp140", "vccorlib140", "vcomp140", "vcruntime140")
DRIVER_LIBRARIES = {"vulkan-1.dll"}  # installed with the graphics driver; ggml skips Vulkan without it


class PEError(ValueError):
    """The file is not a well-formed PE image."""


def pe_dependencies(path: Path) -> set[str]:
    """Lower-case names of the DLLs a PE image needs loaded: its imports, delay-loaded imports and
    the modules its forwarded exports point to."""
    data = path.read_bytes()
    if data[:2] != b"MZ" or len(data) < 0x40:
        raise PEError(f"{path.name}: not a PE file")
    (pe_offset,) = struct.unpack_from("<I", data, 0x3C)
    if data[pe_offset:pe_offset + 4] != b"PE\0\0":
        raise PEError(f"{path.name}: no PE signature")
    _machine, section_count, _, _, _, optional_size, _ = struct.unpack_from("<HHIIIHH", data, pe_offset + 4)
    optional = pe_offset + 24
    (magic,) = struct.unpack_from("<H", data, optional)
    if magic == 0x20B:  # PE32+
        (image_base,) = struct.unpack_from("<Q", data, optional + 24)
        (directory_count,) = struct.unpack_from("<I", data, optional + 108)
        directories = optional + 112
    elif magic == 0x10B:  # PE32
        (image_base,) = struct.unpack_from("<I", data, optional + 28)
        (directory_count,) = struct.unpack_from("<I", data, optional + 92)
        directories = optional + 96
    else:
        raise PEError(f"{path.name}: unknown optional header {magic:#x}")
    sections = []
    for index in range(section_count):
        virtual_size, address, raw_size, raw_pointer = struct.unpack_from(
            "<IIII", data, optional + optional_size + 40 * index + 8)
        sections.append((address, max(virtual_size, raw_size), raw_pointer, raw_size))

    def directory(index: int) -> tuple[int, int]:
        if index >= directory_count:
            return 0, 0
        address, size = struct.unpack_from("<II", data, directories + 8 * index)
        return address, size

    def offset(rva: int) -> int:
        for address, size, raw_pointer, raw_size in sections:
            if address <= rva < address + size and rva - address < raw_size:
                return raw_pointer + rva - address
        raise PEError(f"{path.name}: address {rva:#x} is outside the file's sections")

    def text(rva: int) -> str:
        start = offset(rva)
        return data[start:data.index(b"\0", start)].decode("ascii")

    needed: set[str] = set()
    imports, _ = directory(1)
    if imports:
        at = offset(imports)
        while any(struct.unpack_from("<5I", data, at)):
            needed.add(text(struct.unpack_from("<I", data, at + 12)[0]).lower())
            at += 20
    delayed, _ = directory(13)
    if delayed:
        at = offset(delayed)
        while True:
            attributes, name = struct.unpack_from("<II", data, at)
            if not name:
                break
            # Descriptors without the RVA flag (attribute bit 0) hold virtual addresses.
            needed.add(text(name if attributes & 1 else name - image_base).lower())
            at += 32
    exports, exports_size = directory(0)
    if exports:
        function_count, _, functions = struct.unpack_from("<III", data, offset(exports) + 20)
        table = offset(functions) if function_count else 0
        for index in range(function_count):
            (target,) = struct.unpack_from("<I", data, table + 4 * index)
            if exports <= target < exports + exports_size:  # a forwarder string "module.symbol"
                module = text(target).rpartition(".")[0].lower()
                if module:
                    needed.add(module if module.endswith(".dll") else f"{module}.dll")
    return needed


def system_provided(name: str) -> bool:
    """API sets and the Universal CRT come from Windows 10 and later, never from the app folder."""
    return name.startswith(("api-ms-win-", "ext-ms-win-")) or name == "ucrtbase.dll"


def pe_files(folder: Path) -> dict[str, Path]:
    return {p.name.lower(): p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in PE_SUFFIXES}


def loaded_closure(folder: Path, roots: Iterable[str],
                   dependencies: Callable[[Path], set[str]] = pe_dependencies) -> dict[str, set[str]]:
    """Every file in ``folder`` that loading ``roots`` loads, with its dependencies (lower-case)."""
    files = pe_files(folder)
    kept: dict[str, set[str]] = {}
    pending = [name.lower() for name in roots]
    while pending:
        name = pending.pop()
        if name in kept or name not in files or system_provided(name):
            continue
        kept[name] = dependencies(files[name])
        pending.extend(kept[name])
    return kept


def unmet(kept: dict[str, set[str]], system_dir: Path | None) -> list[str]:
    """Dependencies of kept files that nothing provides (``system_dir`` None: not checked there)."""
    problems = []
    for name, needs in sorted(kept.items()):
        for dll in sorted(needs):
            if dll in kept or system_provided(dll) or dll in DRIVER_LIBRARIES:
                continue
            if system_dir is not None and not (system_dir / dll).is_file():
                problems.append(f"{name} needs {dll}, which is neither kept nor in {system_dir}")
    return problems


def plan_conda_engine(prefix: Path, program: str) -> tuple[dict[str, set[str]], list[Path]]:
    """What stays loaded and what can go in a Windows conda prefix whose engine is Library/bin/program."""
    bin_dir = prefix / "Library" / "bin"
    if not (bin_dir / program).is_file():
        raise SystemExit(f"{bin_dir / program} is missing: run scripts/fetch_engines.py first")
    kept = loaded_closure(bin_dir, [program])
    remove = [path for name, path in pe_files(bin_dir).items() if name not in kept]
    remove += pe_files(prefix).values()  # the runtime copies in the prefix root, for a python.exe
    return kept, sorted(remove)


def plan_llama(folder: Path) -> tuple[dict[str, set[str]], list[Path]]:
    """llama.cpp: keep every ggml back-end (loaded at run time); drop Visual C++ DLLs nothing imports."""
    if not (folder / LLAMA_PROGRAM).is_file():
        raise SystemExit(f"{folder / LLAMA_PROGRAM} is missing: run scripts/fetch_engines.py first")
    files = pe_files(folder)
    roots = [name for name in files if name.endswith(".exe") or name.startswith("ggml")]
    kept = loaded_closure(folder, roots)
    remove = [path for name, path in files.items() if name not in kept and name.startswith(VC_RUNTIME)]
    return kept, sorted(remove)


def slim(engines: Path, system_dir: Path | None, dry_run: bool = False) -> list[Path]:
    """Remove what the engines under ``engines`` (engines/<platform>) never load; return the removed files."""
    plans = {name: plan_conda_engine(engines / name, program) for name, program in CONDA_ENGINES.items()}
    plans["llama"] = plan_llama(engines / "llama")
    problems = [f"{engine}: {problem}" for engine, (kept, _) in plans.items() for problem in unmet(kept, system_dir)]
    if problems:
        raise SystemExit("refusing to slim the engines; dependencies that nothing provides:\n  " + "\n  ".join(problems))
    removed: list[Path] = []
    for engine, (kept, remove) in plans.items():
        size = sum(path.stat().st_size for path in remove)
        print(f"{engine}: keeping {len(kept)} programs and libraries; "
              f"{'would remove' if dry_run else 'removing'} {len(remove)} ({size / 1e6:.1f} MB)")
        if not dry_run:
            for path in remove:
                path.unlink()
        removed += remove
    return removed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--platform", required=True, help="engines/<platform> to slim, e.g. windows-x64")
    parser.add_argument("--dry-run", action="store_true", help="only report what would be removed")
    opts = parser.parse_args(argv)
    if not opts.platform.startswith("windows"):
        print(f"{opts.platform}: nothing to slim (only the Windows engine folders are trimmed)")
        return 0
    system_dir = Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" if os.name == "nt" else None
    if system_dir is None:
        print("not running on Windows: system libraries are assumed present, not checked")
    slim(ROOT / "engines" / opts.platform, system_dir, opts.dry_run)
    return 0


if __name__ == "__main__":
    sys.exit(main())
