"""An emulator that goes down in the middle of the tests ends the workflow's step soon, and the report says what it was doing.

android/ci/emulator-test.sh runs on the emulator (.github/workflows/android.yml), scripts/android_ci_report.py after it.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]


def _program(path: Path, *lines: str) -> None:
    path.write_text("\n".join(["#!/usr/bin/env bash", *lines, ""]), encoding="utf-8")
    path.chmod(0o755)


@pytest.mark.skipif(sys.platform == "win32", reason="the workflow runs on Linux")
def test_an_emulator_that_has_gone_down_is_not_waited_for_and_its_last_words_are_reported(tmp_path: Path) -> None:
    android, tools, results = tmp_path / "android", tmp_path / "tools", tmp_path / "android" / "results"
    (android / "ci").mkdir(parents=True)
    tools.mkdir()
    shutil.copy(ROOT / "android" / "ci" / "emulator-test.sh", android / "ci")
    # The device answers until the tests begin, and never again after that.
    _program(tools / "adb", f'[ -e "{tmp_path}/down" ] && exec sleep 300', "exit 0")
    _program(android / "gradlew", f'touch "{tmp_path}/down"', f'mkdir -p "{results}/test(AVD) - 15"',
             f"echo '<testsuite><testcase name=\"theGame\"><failure>Test failed with status -1</failure></testcase></testsuite>' > \"{results}/TEST.xml\"",
             f'echo "I TestRunner: started: theGame(com.moleculeforge.lite.LaunchTest)" > "{results}/test(AVD) - 15/logcat-theGame.txt"',
             "exit 3")

    environment = {**os.environ, "PATH": f"{tools}{os.pathsep}{os.environ['PATH']}", "ADB_LIMIT": "1"}
    script = subprocess.run(["bash", "ci/emulator-test.sh"], cwd=android, env=environment, capture_output=True, timeout=30)
    assert script.returncode == 3, "the step fails with Gradle's own status"

    report = subprocess.run([sys.executable, str(ROOT / "scripts" / "android_ci_report.py"), "--results", str(results),
                             "--logcat", str(tmp_path / "android-logcat.txt")], capture_output=True, text=True, check=True).stdout
    assert "Instrumented test failed: theGame" in report
    assert "Log until the device stopped answering" in report
    assert "TestRunner: started: theGame" in report
