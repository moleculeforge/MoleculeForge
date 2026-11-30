"""Refuse Android release files signed with a compromised key (security review F-01).

Reads the signing certificate of each signed APK (``apksigner verify --print-certs``) and AAB
(``keytool -printcert -jarfile``) and fails when its SHA-256 fingerprint is listed in
android/signing/compromised-certificates.txt, or when a file has no signature at all.

    python3 scripts/check_signing_cert.py --apksigner "$BUILD_TOOLS/apksigner" app.apk app.aab

Standard library only: it runs in the signing job, which runs no third-party code.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

DENYLIST = Path(__file__).resolve().parent.parent / "android" / "signing" / "compromised-certificates.txt"
_APKSIGNER = re.compile(r"certificate SHA-256 digest:\s*([0-9A-Fa-f:]+)")
_KEYTOOL = re.compile(r"SHA-?256:\s*([0-9A-Fa-f:]+)")


def normalize(fingerprint: str) -> str:
    return re.sub(r"[^0-9a-f]", "", fingerprint.lower())


def load_denylist(path: Path = DENYLIST) -> set[str]:
    denied = set()
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        fingerprint = normalize(line)
        if len(fingerprint) != 64:
            raise ValueError(f"{path}:{number}: not a SHA-256 fingerprint: {line!r}")
        denied.add(fingerprint)
    return denied


def parse_apksigner(output: str) -> set[str]:
    return {normalize(m.group(1)) for m in _APKSIGNER.finditer(output)}


def parse_keytool(output: str) -> set[str]:
    return {normalize(m.group(1)) for m in _KEYTOOL.finditer(output)}


def fingerprints(path: Path, *, apksigner: str, keytool: str) -> set[str]:
    if path.suffix.lower() == ".apk":
        command = [apksigner, "verify", "--print-certs", str(path)]
        parse = parse_apksigner
    elif path.suffix.lower() in (".aab", ".jar"):
        command = [keytool, "-printcert", "-jarfile", str(path)]
        parse = parse_keytool
    else:
        raise ValueError(f"{path.name}: expected an .apk or .aab file")
    result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
    return parse(result.stdout) if result.returncode == 0 else set()


def check(paths: list[Path], *, denylist: set[str], apksigner: str = "apksigner", keytool: str = "keytool") -> list[str]:
    """Problems found (empty when every file is signed with an allowed certificate)."""
    problems = []
    for path in paths:
        found = fingerprints(path, apksigner=apksigner, keytool=keytool)
        if not found:
            problems.append(f"{path.name}: no valid signature found")
            continue
        bad = sorted(found & denylist)
        if bad:
            problems.append(f"{path.name} is signed with a compromised key (certificate SHA-256 {bad[0]}). "
                            "Generate a new key on your own computer: README.md, section Security.")
        else:
            print(f"{path.name}: signing certificate SHA-256 {', '.join(sorted(found))}")
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--apksigner", default="apksigner")
    parser.add_argument("--keytool", default="keytool")
    parser.add_argument("--denylist", type=Path, default=DENYLIST)
    opts = parser.parse_args(argv)
    problems = check(opts.files, denylist=load_denylist(opts.denylist), apksigner=opts.apksigner, keytool=opts.keytool)
    for problem in problems:
        print(f"::error::{problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
