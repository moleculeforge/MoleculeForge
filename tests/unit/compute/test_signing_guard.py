"""Security review F-01: release files signed with the compromised Android key are refused.

scripts/check_signing_cert.py runs in the release signing job (.github/workflows/android.yml).
The attack (a file signed with a denylisted certificate) must fail; a file signed with any other
key must pass; an unsigned file must fail.
"""

from __future__ import annotations

import importlib.util
import shutil
import subprocess
import zipfile
from pathlib import Path
from types import ModuleType

import pytest

ROOT = Path(__file__).resolve().parents[3]
COMPROMISED = "634adf31035e35552f322785e3de09cfc63ee4f5cb7992f03f56427370cc691e"


def _guard() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_signing_cert", ROOT / "scripts" / "check_signing_cert.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


guard = _guard()


def test_the_compromised_certificate_is_denylisted() -> None:
    assert COMPROMISED in guard.load_denylist()


def test_denylist_entries_must_be_sha256_fingerprints(tmp_path: Path) -> None:
    bad = tmp_path / "denylist.txt"
    bad.write_text("# comment\nAB:CD\n", encoding="utf-8")
    with pytest.raises(ValueError, match="not a SHA-256 fingerprint"):
        guard.load_denylist(bad)


def test_tool_output_is_parsed() -> None:
    apksigner = ("Signer #1 certificate DN: CN=MoleculeForge\n"
                 f"Signer #1 certificate SHA-256 digest: {COMPROMISED}\n"
                 "Signer #1 certificate SHA-1 digest: 0123456789abcdef0123456789abcdef01234567\n")
    assert guard.parse_apksigner(apksigner) == {COMPROMISED}
    keytool = ("Signer #1:\n\nCertificate #1:\nOwner: CN=MoleculeForge\nCertificate fingerprints:\n"
               "\t SHA1: 01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67\n"
               "\t SHA256: 63:4A:DF:31:03:5E:35:55:2F:32:27:85:E3:DE:09:CF:C6:3E:E4:F5:CB:79:92:F0:3F:56:42:73:70:CC:69:1E\n")
    assert guard.parse_keytool(keytool) == {COMPROMISED}
    assert guard.parse_apksigner("DOES NOT VERIFY\n") == set()


def _keytool_and_jarsigner() -> tuple[str, str]:
    keytool, jarsigner = shutil.which("keytool"), shutil.which("jarsigner")
    if not keytool or not jarsigner:
        pytest.skip("needs a JDK (keytool, jarsigner)")
    return keytool, jarsigner


def _signed_copy(tmp_path: Path, archive: Path, alias: str, keytool: str, jarsigner: str) -> tuple[Path, str]:
    """``archive`` signed with a new throwaway key; returns the copy and its certificate fingerprint."""
    store = tmp_path / f"{alias}.p12"
    subprocess.run([keytool, "-genkeypair", "-keystore", str(store), "-storetype", "PKCS12", "-storepass", "test-pass",
                    "-keypass", "test-pass", "-alias", alias, "-keyalg", "RSA", "-keysize", "2048", "-validity", "2",
                    "-dname", f"CN={alias}"], check=True, capture_output=True)
    listing = subprocess.run([keytool, "-list", "-v", "-keystore", str(store), "-storepass", "test-pass", "-alias", alias],
                             check=True, capture_output=True, text=True).stdout
    fingerprint = next(iter(guard.parse_keytool(listing)))
    signed = tmp_path / f"{alias}-{archive.name}"
    shutil.copy(archive, signed)
    subprocess.run([jarsigner, "-keystore", str(store), "-storepass", "test-pass", "-keypass", "test-pass",
                    "-sigalg", "SHA256withRSA", "-digestalg", "SHA-256", str(signed), alias], check=True, capture_output=True)
    return signed, fingerprint


def test_bundles_signed_with_a_denylisted_key_are_refused(tmp_path: Path) -> None:
    keytool, jarsigner = _keytool_and_jarsigner()
    bundle = tmp_path / "app-release.aab"
    with zipfile.ZipFile(bundle, "w") as archive:
        archive.writestr("base/manifest/AndroidManifest.xml", b"\x00")
        archive.writestr("BundleConfig.pb", b"\x00")
    leaked, leaked_fp = _signed_copy(tmp_path, bundle, "leaked", keytool, jarsigner)
    fresh, _ = _signed_copy(tmp_path, bundle, "fresh", keytool, jarsigner)
    denylist = {leaked_fp, COMPROMISED}

    problems = guard.check([leaked], denylist=denylist, keytool=keytool)
    assert len(problems) == 1 and "compromised key" in problems[0]
    assert guard.check([fresh], denylist=denylist, keytool=keytool) == []
    unsigned = guard.check([bundle], denylist=denylist, keytool=keytool)
    assert len(unsigned) == 1 and "no valid signature" in unsigned[0]
    assert guard.main(["--keytool", keytool, str(fresh)]) == 0
    assert guard.main(["--keytool", keytool, str(bundle)]) == 1


def test_other_file_types_are_rejected(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match=r"expected an \.apk or \.aab"):
        guard.fingerprints(tmp_path / "notes.txt", apksigner="apksigner", keytool="keytool")
