"""Security review regressions for the compute sidecar: each attack is refused and the
legitimate use still works.

* F-06: the model server's API key never appears on its command line.
* F-07: the model server's port comes from the server's own log, not from a port chosen earlier.
* F-09: the per-user data folders are private to the user.
* F-13: files with more molecules than the limit are refused before they are processed.
"""

from __future__ import annotations

import io
import json
import os
import stat
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from mfcompute import paths
from mfcompute.ai import llm
from mfcompute.chem import convert
from mfcompute.rpc import INVALID_PARAMS, RpcError

POSIX = os.name == "posix"


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


@pytest.fixture
def data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    base = tmp_path / "moleculeforge"
    base.mkdir()
    if POSIX:
        os.chmod(base, 0o755)  # as an earlier version created it
    monkeypatch.setenv("MF_DATA_DIR", str(base))
    paths.user_dir.cache_clear()
    yield base
    paths.user_dir.cache_clear()


def test_model_server_command_line_carries_no_secret(tmp_path: Path) -> None:
    key_file = tmp_path / "server.key"
    args = llm.server_args(Path("llama-server"), Path("model.gguf"), key_file, context_size=8192, threads=4, gpu_layers=0)
    assert "--api-key" not in args
    assert args[args.index("--api-key-file") + 1] == str(key_file)
    assert args[args.index("--host") + 1] == "127.0.0.1"
    assert args[args.index("--port") + 1] == "0"
    for flag in ("--no-slots", "--offline", "--no-webui"):
        assert flag in args


def test_model_server_key_file_is_private(data_dir: Path) -> None:
    key_file = llm.write_key_file("first-token")
    assert key_file.read_text(encoding="utf-8") == "first-token\n"
    assert key_file.is_relative_to(data_dir)
    if POSIX:
        assert _mode(key_file) == 0o600
        assert _mode(key_file.parent) == 0o700
    again = llm.write_key_file("second-token")  # a stale file from a crash is replaced, not reused
    assert again == key_file
    assert key_file.read_text(encoding="utf-8") == "second-token\n"
    if POSIX:
        assert _mode(key_file) == 0o600


@pytest.mark.parametrize(
    ("log", "port"),
    [
        ("0.20.741.238 I srv  server_on_li: listening on http://127.0.0.1:36025\n", 36025),
        ("main: loading model\nsrv  init: initializing slots\n", 0),
        ("", 0),
        ("listening on http://0.0.0.0:8080\n", 0),
        ("listening on http://127.0.0.1.evil.example:8080\n", 0),
        ("listening on http://127.0.0.1:99999\n", 0),
        ("listening on http://127.0.0.1:0\n", 0),
    ],
)
def test_model_server_port_comes_from_its_own_log(log: str, port: int) -> None:
    assert llm.listening_port(log) == port


@pytest.mark.skipif(not POSIX, reason="Windows profile folders are private to their user")
def test_data_folders_are_private(data_dir: Path) -> None:
    assert paths.user_dir() == data_dir
    assert _mode(data_dir) == 0o700
    for folder in (paths.scratch_dir(), paths.private_dir("logs"), paths.private_dir("run")):
        assert folder.parent == data_dir
        assert _mode(folder) == 0o700


def test_files_with_too_many_molecules_are_refused_quickly() -> None:
    limit = convert.MAX_RECORDS
    started = time.monotonic()
    with pytest.raises(RpcError) as smiles:
        convert.parse("smiles", "\n".join(["C"] * (limit + 1)), embed3d=False)
    assert smiles.value.data == {"code": "TOO_MANY_RECORDS", "format": "smiles", "limit": limit}
    record = "methane\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n"
    with pytest.raises(RpcError) as sdf:
        convert.parse("sdf", record * (limit + 1), embed3d=False)
    assert sdf.value.data["code"] == "TOO_MANY_RECORDS"
    with pytest.raises(RpcError) as inchi:
        convert.parse("inchi", "\n".join(["InChI=1S/CH4/h1H4"] * (limit + 1)), embed3d=False)
    assert inchi.value.data["code"] == "TOO_MANY_RECORDS"
    assert time.monotonic() - started < 30, "refused before the records are processed"


def test_files_within_the_limit_are_read() -> None:
    molecules = convert.parse("smiles", "C methane\nCC ethane\nCCC propane", embed3d=False)
    assert [m.name for m in molecules] == ["methane", "ethane", "propane"]
    record = "methane\n  test\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n$$$$\n"
    assert len(convert.parse("sdf", record * 3, embed3d=False)) == 3


def test_library_files_are_checked_before_anything_is_stored() -> None:
    """A library JSON file is refused whole, with the reason as a code (as the web edition does), before
    any of its molecules is saved: not as an internal error, and never half-imported."""
    from mfcompute.data import library

    good = convert.parse("smiles", "CCO", embed3d=False)[0].model_dump(mode="json")
    cases: list[tuple[str, dict[str, object]]] = [
        ("{molecules: [", {"code": "IMPORT_NOT_JSON"}),
        ("[" * 100_000 + "]" * 100_000, {"code": "IMPORT_NOT_JSON"}),
        (json.dumps({"molecules": 5}), {"code": "IMPORT_NO_MOLECULES"}),
        (json.dumps(["not a molecule"]), {"code": "IMPORT_INVALID_MOLECULE", "position": 1}),
        (json.dumps([good, {**good, "bonds": [{"a": 0, "b": 99}]}]), {"code": "IMPORT_INVALID_MOLECULE", "position": 2}),
        (json.dumps([{**good, "bonds": [{"a": 1, "b": 1}]}]), {"code": "IMPORT_INVALID_MOLECULE", "position": 1}),
        (json.dumps([{**good, "name": ["not", "text"]}]), {"code": "IMPORT_INVALID_MOLECULE", "position": 1}),
    ]
    for data, expected in cases:
        with pytest.raises(RpcError) as err:
            library.imported_molecules(data)
        assert err.value.code == INVALID_PARAMS
        assert expected.items() <= err.value.data.items(), data[:40]
        if expected["code"] == "IMPORT_INVALID_MOLECULE":
            assert isinstance(err.value.data["detail"], str) and err.value.data["detail"]
    with pytest.raises(RpcError) as many:
        library.imported_molecules(json.dumps([{}] * (convert.MAX_RECORDS + 1)))
    assert many.value.data == {"code": "TOO_MANY_RECORDS", "format": "json", "limit": convert.MAX_RECORDS}
    exported = json.dumps({"molecules": [{"molecule": good}]})
    assert [m.id for m in library.imported_molecules(exported)] == [good["id"]]
    # A long name is cut short rather than refused, as a file's title line is (models.molecule_name).
    (long,) = library.imported_molecules(json.dumps([{**good, "name": "x" * 300}]))
    assert long.name == "x" * 255 + "…"


def test_gaussian_export_refuses_what_a_run_refuses() -> None:
    """qc.exportInput takes the structures qc.run takes: at most QC_MAX_ATOMS atoms, and frozen or
    scanned coordinates only between atoms that exist (an export once skipped both checks)."""
    from pydantic import ValidationError

    from mfcompute import handlers
    from mfcompute.models import QC_MAX_ATOMS, QcExportParams, QcRunParams

    # Flat and piled on one point as well: the size is checked first, before the overlap check compares every pair.
    many = {"id": "many", "atoms": [{"i": i, "el": "He", "x": 0.0, "y": 0.0, "z": 0.0} for i in range(QC_MAX_ATOMS + 1)]}
    water = {"id": "water", "atoms": [{"i": 0, "el": "O", "x": 0.0, "y": 0.0, "z": 0.1173},
                                      {"i": 1, "el": "H", "x": 0.0, "y": 0.7572, "z": -0.4692},
                                      {"i": 2, "el": "H", "x": 0.0, "y": -0.7572, "z": -0.4692}]}
    frozen = {"type": "opt", "optimization": {"frozen": [{"type": "distance", "atoms": [1, 9]}]}}
    scan = {"type": "scan", "scan": {"coordinate": {"type": "angle", "atoms": [2, 1, 7]}, "start": 90, "stop": 120}}
    for model in (QcRunParams, QcExportParams):
        with pytest.raises(RpcError) as err:
            handlers._qc_request(model.model_validate({"molecule": many}))
        assert (err.value.code, err.value.data) == (INVALID_PARAMS, {"code": "QC_TOO_MANY_ATOMS", "limit": QC_MAX_ATOMS, "atomCount": QC_MAX_ATOMS + 1})
        assert str(err.value) == f"quantum calculations take at most {QC_MAX_ATOMS} atoms; this structure has {QC_MAX_ATOMS + 1}"
        with pytest.raises(ValidationError, match="atom 9 does not exist"):
            model.model_validate({"molecule": water, "task": frozen})
        with pytest.raises(ValidationError, match="atom 7 does not exist"):
            model.model_validate({"molecule": water, "task": scan})
        with pytest.raises(ValidationError, match="no atoms"):
            model.model_validate({"molecule": {"id": "empty"}})
        assert len(model.model_validate({"molecule": water}).molecule.atoms) == 3


def _crafted_psi3_output(marker: Path) -> str:
    """A "Psi3 output" whose contraction scheme is code: cclib's Psi3 parser replaces s, p, d and spaces
    in that line and passes it to eval(), and eval(chr(..)+chr(..)+...) contains none of them."""
    code = f"__import__('pathlib').Path({str(marker)!r}).write_text('ran')"
    payload = "eval(" + "+".join(f"chr({ord(c)})" for c in code) + ")"
    assert not set(payload) & set("spd ")
    return "\n".join([
        "    PSI3: An Open-Source Ab Initio Electronic Structure Package", "", "-Contraction Scheme:",
        "  Atom  Type  All Primitives // Shells:", "  ----  ----  --------------    ------",
        f"   1     O     1s // {payload}", "", "",
    ])


def test_output_files_cannot_run_code(tmp_path: Path) -> None:
    """qc.importOutput once ran code from a crafted output file (through cclib's Psi3 parser). Files for a
    parser outside READABLE_PROGRAMS are refused before any parser reads them."""
    from mfcompute.qc import gaussian_io

    marker = tmp_path / "ran"
    from mfcompute.qc.errors import QcError

    with pytest.raises(QcError, match="does not read Psi3 files") as err:
        gaussian_io.read_output(_crafted_psi3_output(marker), "crafted.out")
    assert err.value.data() == {"code": "QC_IMPORT_PROGRAM", "program": "Psi3"}
    assert not marker.exists()


def test_readable_output_parsers_never_evaluate_text() -> None:
    """No module of cclib's parser package but Psi3's calls eval or exec, so every parser in
    READABLE_PROGRAMS reads files as data. A cclib upgrade that changes this fails here."""
    import re

    import cclib.io.ccio
    import cclib.parser
    from cclib import parser as parsers

    from mfcompute.qc.gaussian_io import READABLE_PROGRAMS

    calls = re.compile(r"\b(?:eval|exec)\s*\(")
    package = Path(cclib.parser.__file__).parent
    evaluating = {f.name for f in [*package.glob("*.py"), Path(cclib.io.ccio.__file__)]
                  if calls.search(f.read_text(encoding="utf-8"))}
    assert evaluating == {"psi3parser.py"}, evaluating
    assert all(getattr(parsers, name).__module__ != "cclib.parser.psi3parser" for name in READABLE_PROGRAMS)


@pytest.mark.parametrize("line", ["{", "1" * 5000, "[" * 200_000, '{"jsonrpc":"2.0","id":1,"method":"system.ping","params":{"x":' + "[" * 50_000 + "]" * 50_000 + "}}"],
                         ids=["cut off", "a number of 5,000 digits", "200,000 brackets", "nested too deeply"])
def test_a_request_that_cannot_be_read_does_not_end_the_engine(line: str) -> None:
    """json.loads raises a plain ValueError and a RecursionError for some of them, which ended the request loop."""
    from mfcompute import handlers, server  # noqa: F401 - registers the methods

    out = io.StringIO()
    engine = server.Server(out)
    engine.handle_line(line)
    engine.handle_line('{"jsonrpc":"2.0","id":2,"method":"system.ping"}')
    first, second = (json.loads(reply) for reply in out.getvalue().splitlines())
    assert first["error"]["code"] == -32700
    assert second["id"] == 2 and "result" in second


@pytest.mark.parametrize("arguments", ["1" * 5000, '{"smiles": ' + "1" * 5000 + "}", "[" * 200_000, '{"smiles": "C"'], ids=["digits", "digits inside", "brackets", "cut off"])
def test_tool_arguments_that_cannot_be_read_are_the_models_error(arguments: str) -> None:
    """A small model at times writes the same character without end."""
    from mfcompute.ai import assistant, tools
    from mfcompute.jobs import JobContext

    ok, result, _ = tools.execute("descriptors", arguments, tools.ToolContext(None, JobContext("test", lambda *_: None)))
    assert not ok and result["error"].startswith("Invalid arguments")
    assert assistant._arguments(arguments) == "{}"
    assert assistant._written_call(arguments) is None
