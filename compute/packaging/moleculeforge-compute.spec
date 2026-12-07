# PyInstaller spec for the MoleculeForge compute sidecar (one-folder build).
#
#   cd compute && uv run pyinstaller packaging/moleculeforge-compute.spec --noconfirm
#
# Output: compute/dist/compute/moleculeforge-compute[.exe] plus _internal/. LGPL components stay
# replaceable, as their licences require: Meeko ships as plain source files in _internal/meeko/
# (not inside the compiled archive), xtb is a separate executable, and OpenMM's LGPL GPU platforms
# are separate shared libraries. Nothing GPL is linked into this process.
#
# Every file left out makes installing faster: antivirus software checks each file an installer
# writes, and installing v1.0.0 took about 15 minutes on Windows (BUILD_LOG.md, *Windows hardware
# test*). So the build leaves out what the sidecar never loads (see EXCLUDED_MODULES and
# UNUSED_DATA), and the modules of RDKit, OpenMM, gemmi and uharfbuzz go only into the archive, not
# also as .py files.
import importlib.util
import os
import sys
import sysconfig
from pathlib import Path

from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

# pydantic's optional mypy plugins import mypy (installed for development), and RDKit's MolDb loaders
# import SQLAlchemy (installed for the element-data scripts); the sidecar uses neither.
EXCLUDED_MODULES = ["tkinter", "matplotlib", "IPython", "pytest", "PyQt5", "PySide6", "notebook", "mendeleev",
                    "pandas", "mypy", "pydantic.mypy", "pydantic.v1.mypy", "sqlalchemy"]
if sys.platform == "win32":
    # zoneinfo brings the tzdata package (600 files) on Windows; the sidecar never uses time zones.
    EXCLUDED_MODULES.append("tzdata")
# RDKit's Contrib scripts and the fonts of its old sping drawing code, which the sidecar never runs.
UNUSED_DATA = {("rdkit", "Contrib"), ("rdkit", "sping")}
# Their modules work from the archive. PySCF, PyBerny and molsym keep their sources as files too, as
# before (they are not built for Windows), and Meeko ships as source on purpose (see above).
MODULES_ONLY = {"rdkit", "openmm", "gemmi", "uharfbuzz"}

site = Path(sysconfig.get_paths()["purelib"])
datas, binaries, hiddenimports = [], [], []
for package in ("rdkit", "openmm", "pyscf", "meeko", "gemmi", "uharfbuzz", "berny", "molsym"):
    if importlib.util.find_spec(package) is None:  # PySCF and PyBerny are not published for Windows
        continue
    d, b, h = collect_all(package, include_py_files=package not in MODULES_ONLY)
    datas += [entry for entry in d if tuple(Path(entry[1]).parts[:2]) not in UNUSED_DATA]
    binaries += b
    hiddenimports += h
datas += collect_data_files("reportlab")
# Meeko is analysed like any other package (so its dependencies are collected) but its own modules
# are taken out of the archive below and shipped as source instead.
datas += collect_data_files("meeko", include_py_files=True)
hiddenimports += collect_submodules("mfcompute")

# OpenMM looks for its core and plugin libraries in <site-packages>/OpenMM.libs/lib[/plugins];
# keep that layout so Platform plugins (CPU, OpenCL, CUDA) load in the frozen app.
openmm_libs = site / "OpenMM.libs" / "lib"
for path in openmm_libs.rglob("*"):
    if path.is_file() and (".so" in path.name or path.suffix in (".dll", ".dylib")):
        binaries.append((str(path), str(Path("OpenMM.libs") / "lib" / path.parent.relative_to(openmm_libs))))

a = Analysis(
    [os.path.join(SPECPATH, "entry.py")],
    pathex=[os.path.dirname(SPECPATH)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=EXCLUDED_MODULES,
    noarchive=False,
)
a.pure = [entry for entry in a.pure if entry[0] != "meeko" and not entry[0].startswith("meeko.")]


def app_local_ucrt(name: str) -> bool:
    """Windows 10 and later resolve the api-ms-win-* API sets themselves and always use the system's
    Universal CRT, so these copies are never loaded (MoleculeForge needs Windows 10 1809 or later)."""
    name = Path(name).name.lower()
    return name.startswith("api-ms-win-") or name == "ucrtbase.dll"


if sys.platform == "win32":
    a.binaries = [entry for entry in a.binaries if not app_local_ucrt(entry[0])]
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="moleculeforge-compute",
    console=True,  # stdio is the protocol channel; the shell hides the console window on Windows
    strip=False,
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="compute")
