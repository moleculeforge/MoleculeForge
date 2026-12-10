"""The assistant's answer is about the structure the tools computed (no language model needed).

The 2.0.0 release dry run on Windows, with the 1.7B model, asked for "the molecular weight and logP of
this molecule" with ethanol open. The model called the descriptors tool with the SMILES "CC" (ethane)
and answered "The molecular weight (MW) of ethanol is 30.07 g/mol, and its logP is 1.026": every number
came from a tool, so the check on numbers passed. These tests run that conversation, and its variants,
with a scripted model and the real tools.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from mfcompute.ai import assistant, llm
from mfcompute.chem import convert
from mfcompute.jobs import JobContext
from mfcompute.models import AiQueryParams, Molecule

LOCALES = Path(__file__).resolve().parents[3] / "ui" / "src" / "locales"


def _open(smiles: str, name: str) -> Molecule:
    return convert.parse("smiles", f"{smiles} {name}".strip(), embed3d=False)[0]


def _tools(*calls: tuple[str, dict[str, Any]]) -> dict[str, Any]:
    return {"content": "", "finish_reason": "tool_calls", "usage": {},
            "tool_calls": [{"id": f"call-{i}", "name": name, "arguments": json.dumps(args)} for i, (name, args) in enumerate(calls)]}


def _says(text: str) -> dict[str, Any]:
    return {"content": text, "tool_calls": [], "finish_reason": "stop", "usage": {}}


class Script:
    """A model that gives the turns it is handed, in order, and records what it was sent."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, turns: list[dict[str, Any]]) -> None:
        self.turns: Iterator[dict[str, Any]] = iter(turns)
        self.sent: list[list[dict[str, Any]]] = []
        self.choices: list[str] = []
        self.events: list[str] = []
        monkeypatch.setattr(llm, "ensure_running", lambda *a, **k: None)
        monkeypatch.setattr(llm, "stream_chat", self.chat)

    def chat(self, messages: list[dict[str, Any]], _schemas: Any, _ctx: Any, _stream: Any,
             tool_choice: str = "auto") -> dict[str, Any]:
        self.sent.append(list(messages))
        self.choices.append(tool_choice)
        return next(self.turns)

    def ask(self, prompt: str, molecule: Molecule | None, history: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        ctx = JobContext("test-turn", lambda method, _params: self.events.append(method))
        return assistant.answer(AiQueryParams(prompt=prompt, molecule=molecule, history=history or []), ctx)


DRY_RUN_PROMPT = "What is the molecular weight and logP of this molecule? Give units."
DRY_RUN_ANSWER = "The molecular weight (MW) of ethanol is 30.07 g/mol, and its logP is 1.026. Sources: descriptors."
RIGHT_ANSWER = "The molecular weight of ethanol is 46.069 g/mol and its logP is -0.001. Sources: descriptors."


def test_an_answer_about_the_open_molecule_from_another_structure_goes_back_once(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says(DRY_RUN_ANSWER),
        _tools(("descriptors", {})), _says(RIGHT_ANSWER),
    ])
    result = script.ask(DRY_RUN_PROMPT, _open("CCO", "ethanol"))

    assert result["answer"] == RIGHT_ANSWER.strip()
    assert result["confidence"] == "high"
    assert script.choices == ["auto", "auto", "required", "auto"]  # "this molecule": the open molecule must be computed
    check = script.sent[2][-1]
    assert check["role"] == "user"
    for part in ('"ethanol" (C2H6O, SMILES CCO)', "a different structure: CC (C2H6)", "call descriptors again without the smiles argument"):
        assert part in check["content"], check["content"]
    assert script.sent[2][-2] == {"role": "assistant", "content": DRY_RUN_ANSWER}
    assert "ai.reset" in script.events  # the streamed draft is withdrawn
    assert [call["arguments"] for call in result["toolCalls"]] == [{"smiles": "CC"}, {}]
    assert all(call["ok"] for call in result["toolCalls"])


def test_the_check_goes_back_only_once_and_a_wrong_answer_left_shows_low_confidence(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says(DRY_RUN_ANSWER),
        _tools(("descriptors", {"smiles": "CC"})), _says(DRY_RUN_ANSWER),
    ])
    result = script.ask(DRY_RUN_PROMPT, _open("CCO", "ethanol"))

    assert len(script.sent) == 4
    assert result["answer"] == DRY_RUN_ANSWER
    assert result["confidence"] == "low"
    assert result["unsupportedNumbers"] == []  # every number came from a tool, for another structure


@pytest.mark.parametrize("smiles", ["CCO", "OCC", "C(O)C", "[CH3][CH2][OH]"])
def test_the_open_molecule_written_as_smiles_is_the_open_molecule(monkeypatch: pytest.MonkeyPatch, smiles: str) -> None:
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": smiles})), _says(RIGHT_ANSWER)])
    result = script.ask(DRY_RUN_PROMPT, _open("CCO", "ethanol"))
    assert len(script.sent) == 2 and result["confidence"] == "high"


def test_another_structure_the_user_asked_about_is_answered_as_it_is(monkeypatch: pytest.MonkeyPatch) -> None:
    answer = "The molecular weight of ethane (CC) is 30.07 g/mol. Sources: descriptors."
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "CC"})), _says(answer)])
    result = script.ask("What is the molecular weight of CC?", _open("CCO", "ethanol"))
    assert len(script.sent) == 2 and result["answer"] == answer and result["confidence"] == "high"

    # Named in the answer by mistake, but the user wrote that SMILES: the values are what was asked for.
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "CC"})), _says(DRY_RUN_ANSWER)])
    script.ask("Molecular weight of CC, please.", _open("CCO", "ethanol"))
    assert len(script.sent) == 2


def test_another_structure_named_by_the_user_is_answered_as_it_is(monkeypatch: pytest.MonkeyPatch) -> None:
    answer = "Ethane has a molecular weight of 30.07 g/mol. Sources: descriptors."
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "CC"})), _says(answer)])
    result = script.ask("What is the molecular weight of ethane?", _open("CCO", "ethanol"))
    assert len(script.sent) == 2 and result["confidence"] == "high"


def test_an_answer_that_only_names_the_open_molecule_lets_the_model_choose(monkeypatch: pytest.MonkeyPatch) -> None:
    """The question does not say which molecule ("its"): the model may compute the open molecule, or
    keep its structure and stop calling it by the open molecule's name."""
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says("The molecular weight of ethanol is 30.07 g/mol."),
        _tools(("descriptors", {})), _says(RIGHT_ANSWER),
    ])
    result = script.ask("What is its molecular weight?", _open("CCO", "ethanol"))
    assert script.choices == ["auto", "auto", "auto", "auto"]
    assert "If it is about that structure, rewrite the answer so that it names it" in script.sent[2][-1]["content"]
    assert result["answer"] == RIGHT_ANSWER.strip() and result["confidence"] == "high"

    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says("The molecular weight of ethanol is 30.07 g/mol."),
        _says("The molecular weight of ethane is 30.07 g/mol."),
    ])
    result = script.ask("What is its molecular weight?", _open("CCO", "ethanol"))
    assert len(script.sent) == 3 and result["confidence"] == "high"


def test_comparing_the_open_molecule_with_another_computes_both(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says("Ethanol and ethane both weigh 30.07 g/mol."),
        _tools(("descriptors", {})), _says("Ethanol weighs 46.069 g/mol and ethane 30.07 g/mol."),
    ])
    result = script.ask("Compare ethanol with ethane.", _open("CCO", "ethanol"))
    assert script.choices[2] == "required"
    assert result["confidence"] == "high"


def test_nothing_to_check_without_an_open_molecule_or_a_structure(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "CC"})), _says("Ethane weighs 30.07 g/mol.")])
    assert script.ask("What does ethane weigh?", None)["confidence"] == "high"
    assert len(script.sent) == 2

    carbon = "Carbon has an atomic mass of 12.011."
    script = Script(monkeypatch, [_tools(("getElement", {"element": "C"})), _says(carbon)])
    assert script.ask("Tell me about the element carbon.", _open("CCO", "ethanol"))["answer"] == carbon
    assert len(script.sent) == 2


def test_both_checks_can_send_one_answer_back(monkeypatch: pytest.MonkeyPatch) -> None:
    """A wrong structure, then a number no tool gave: two more tool rounds, and the third draft is the
    answer (MAX_ROUNDS leaves room for both)."""
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says(DRY_RUN_ANSWER),
        _tools(("descriptors", {})), _says("Ethanol weighs 46.069 g/mol and boils at 351.4 K."),
        _tools(("descriptors", {})), _says(RIGHT_ANSWER),
    ])
    result = script.ask(DRY_RUN_PROMPT, _open("CCO", "ethanol"))
    assert script.choices == ["auto", "auto", "required", "auto", "required", "auto"]
    assert script.sent[4][-1]["content"].startswith("Verification: these numbers")
    assert result["answer"] == RIGHT_ANSWER.strip() and result["confidence"] == "high"
    assert len(script.sent) <= assistant.MAX_ROUNDS


def _phrases(locale: str) -> tuple[list[str], list[str]]:
    """The assistant's own wording in a language: the input field and the suggested questions about the
    open molecule, and the one about an element."""
    texts = json.loads((LOCALES / locale / "common.json").read_text(encoding="utf-8"))["assistant"]
    suggest = texts["suggest"]
    return [texts["placeholder"].rstrip("…"), suggest["druglike"], suggest["explain"], suggest["repair"]], [suggest["element"]]


@pytest.mark.parametrize("locale", sorted(assistant.LANGUAGE))
def test_this_molecule_is_understood_in_every_interface_language(locale: str) -> None:
    about, other = _phrases(locale)
    for text in about:
        assert assistant._refers_to(text, "", "", question=True), (locale, text)
    for text in other:
        assert not assistant._refers_to(text, "", "", question=True), (locale, text)


@pytest.mark.parametrize("text", [
    "What is the molecular weight of caffeine?", "¿Cuál es la masa molar de la cafeína?", "Quelle est la masse molaire du benzène ?",
    "Wie schwer ist Koffein?", "Какова молярная масса бензола?", "咖啡因的分子量是多少？", "カフェインの分子量は？", "카페인의 분자량은?",
    "คาเฟอีนมีมวลโมเลกุลเท่าไร", "Khối lượng mol của caffeine là bao nhiêu?", "Berapa massa molar kafein?",
    "Qual é a massa molar da cafeína?", "물이 분자 상태로 있을 때", "Is the structure of caffeine planar?",
])
def test_questions_about_other_molecules_are_not_about_this_one(text: str) -> None:
    assert not assistant._refers_to(text, "", "", question=True)


@pytest.mark.parametrize(("text", "name", "formula", "named"), [
    ("Benzene's ring is planar.", "Benzene", "C6H6", True),
    ("Nitrobenzene is toxic.", "Benzene", "C6H6", False),          # the name as a word only
    ("BENZENE (C6H6)", "benzene", "", True),
    ("Its formula is C₂H₆O.", "", "C2H6O", True),                  # subscript digits
    ("Its formula is C2H6OS.", "", "C2H6O", False),
    ("Dimethyl sulfoxide (C2H6OS)", "", "C2H6O", False),
    ("エタノールの分子量は 46.069 g/mol です。", "エタノール", "", True),  # a name in a script without spaces
    ("에탄올의 분자량", "에탄올", "", True),
    ("Water is polar.", "", "", False),                               # no name, no formula
    ("A molecule called X", "X", "", False),                          # names shorter than three characters are not looked for
])
def test_the_open_molecule_is_named_by_its_name_or_formula(text: str, name: str, formula: str, named: bool) -> None:
    assert assistant._refers_to(text, name, formula) is named
