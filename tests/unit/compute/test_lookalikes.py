"""Audit round 59: chemistry typed on a Russian keyboard, or pasted from a page.

* RDKit takes the first letter of another script for the end of a SMILES: ethanol typed with a Cyrillic O was opened as ethane, phenyl
  acetate with a Cyrillic c as acetic acid.
* In "H2SO4" with a Cyrillic O the assistant saw H2S, in "CO2" with a Cyrillic C it saw O2, and gave their molar masses.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from mfcompute.ai import assistant, policy
from mfcompute.chem import convert, formula, lookalikes
from mfcompute.rpc import RpcError

ROWS = json.loads((Path(__file__).parents[2] / "fixtures" / "typed.json").read_text(encoding="utf-8"))["rows"]


@pytest.mark.parametrize(("text", "smiles", "name"), [row[1:] for row in ROWS], ids=[row[0] for row in ROWS])
def test_a_smiles_is_read_as_it_looks_or_refused(text: str, smiles: str | None, name: str) -> None:
    if smiles is None:
        with pytest.raises(RpcError) as refused:
            convert.parse("smiles", text, embed3d=False)
        assert refused.value.data == {"code": "PARSE_FAILED", "format": "smiles"}
    else:
        [molecule] = convert.parse("smiles", text, embed3d=False)
        assert (molecule.meta.smiles, molecule.name) == (smiles, name)


@pytest.mark.parametrize(("text", "atoms"), [
    ("H2S\u041e4", {"H": 2, "S": 1, "O": 4}), ("\u041d2\u041e", {"H": 2, "O": 1}), ("\u0421O2", {"C": 1, "O": 2}), ("KMn\u041e4", {"K": 1, "Mn": 1, "O": 4}),
    ("\u0421\u0430(\u041e\u041d)2", {"Ca": 1, "O": 2, "H": 2}), ("\u041d\u2082\u041e", {"H": 2, "O": 1}),
])  # fmt: skip
def test_a_formula_with_cyrillic_letters_is_weighed_as_it_looks(text: str, atoms: dict[str, int]) -> None:
    assert formula.composition(text) == atoms
    [found] = assistant._typed_formulas(f"Какая молярная масса {text}?")
    assert formula.composition(found) == atoms and found.isascii() == ("\u2082" not in text)


@pytest.mark.parametrize("question", ["Это соль или кислота, рН около 5 при 25 °С?", "Что такое СОХ и НОС?", "Сколько весит моль вещества?"])
def test_russian_words_are_no_formulas_or_structures(question: str) -> None:
    assert assistant._typed_formulas(question) == [] and assistant._typed_structures(question) == {}


@pytest.mark.parametrize(("question", "smiles"), [
    ("What is the logP of CC\u041e?", "CCO"), ("Какой logP у CC(=O)O\u04411ccccc1?", "CC(=O)Oc1ccccc1"), ("SMILES: \u0421\u0421\u041e", "CCO"),
    ("logP de CC\u2212O", "CC-O"),
])  # fmt: skip
def test_the_assistant_finds_the_whole_smiles(question: str, smiles: str) -> None:
    assert list(assistant._typed_structures(question).values()) == [smiles]


def test_a_smiles_late_in_a_long_russian_message_is_found() -> None:
    assert list(assistant._typed_structures("Рассмотрим раствор соли. " * 200 + "Какой logP у CCO?").values()) == ["CCO"]


def test_the_request_policy_reads_a_smiles_as_the_engine_does() -> None:
    aspirin = "CC(=O)Oc1ccccc1C(=O)O"
    [block] = policy._smiles_blocks(f"What is {aspirin}?")
    for text in (aspirin.replace("O", "\u041e"), aspirin.replace("c", "\u0441"), aspirin.replace("=", "\uff1d"), aspirin.replace("C(", "C\u200b(")):
        assert policy._smiles_blocks(f"What is {text}?") == {block}


def test_every_lookalike_has_one_latin_letter() -> None:
    latin = lookalikes.latin(lookalikes.LETTERS)
    assert latin.isascii() and latin.isalpha() and len(latin) == len(lookalikes.LETTERS) == len(set(lookalikes.LETTERS))
