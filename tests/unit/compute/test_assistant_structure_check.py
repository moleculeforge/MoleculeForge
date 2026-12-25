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
from typing import Any, cast

import pytest

from mfcompute import paths
from mfcompute.ai import assistant, knowledge, llm
from mfcompute.chem import convert
from mfcompute.data import library
from mfcompute.jobs import JobContext
from mfcompute.models import AiQueryParams, LibrarySaveParams, Molecule

LOCALES = Path(__file__).resolve().parents[3] / "ui" / "src" / "locales"


@pytest.fixture(scope="module")
def bundled(tmp_path_factory: pytest.TempPathFactory) -> Iterator[library.LibraryStore]:
    store = library.LibraryStore(tmp_path_factory.mktemp("library") / "library.sqlite3", paths.data_dir() / "molecules" / "library.json")
    yield store
    store.close()


@pytest.fixture(autouse=True)
def _library(bundled: library.LibraryStore, monkeypatch: pytest.MonkeyPatch) -> None:
    """The bundled molecules, and not those of whoever runs the tests."""
    monkeypatch.setattr(library, "STORE", lambda: bundled)


def _open(smiles: str, name: str) -> Molecule:
    return convert.parse("smiles", f"{smiles} {name}".strip(), embed3d=False)[0]


def _tools(*calls: tuple[str, dict[str, Any]]) -> dict[str, Any]:
    return {"content": "", "finish_reason": "tool_calls", "usage": {},
            "tool_calls": [{"id": f"call-{i}", "name": name, "arguments": json.dumps(args)} for i, (name, args) in enumerate(calls)]}


def _says(text: str) -> dict[str, Any]:
    return {"content": text, "tool_calls": [], "finish_reason": "stop", "usage": {}}


class Script:
    """A model that gives the turns it is handed, in order, and records what it was sent."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, turns: list[dict[str, Any]], names: list[str] | None = None) -> None:
        self.turns: Iterator[dict[str, Any]] = iter(turns)
        self.names = names or []  # what it calls a question's substance in English
        self.asked: list[str] = []  # the questions whose substance it was asked for
        self.sent: list[list[dict[str, Any]]] = []
        self.tools_given: list[bool] = []  # whether a turn could call tools
        self.choices: list[str] = []
        self.events: list[str] = []
        monkeypatch.setattr(llm, "ensure_running", lambda *a, **k: None)
        monkeypatch.setattr(llm, "overflow", lambda *a: -1)
        monkeypatch.setattr(llm, "name_substance", self.name_substance)
        monkeypatch.setattr(llm, "stream_chat", self.chat)
        monkeypatch.setattr(llm, "name_tool", self.name_tool)

    def chat(self, messages: list[dict[str, Any]], schemas: Any, _ctx: Any, _stream: Any) -> dict[str, Any]:
        self.tools_given.append(bool(schemas))
        return self.turn(messages, "auto")

    def name_substance(self, question: str, _ctx: Any) -> list[str]:
        self.asked.append(question)
        return self.names

    def name_tool(self, messages: list[dict[str, Any]], _schemas: Any, _ctx: Any, _question: str) -> dict[str, Any]:
        turn = self.turn(messages, "required")
        return {**turn, "tool_calls": [{**call, "id": ""} for call in turn["tool_calls"]]}  # as the real one gives them

    def turn(self, messages: list[dict[str, Any]], choice: str) -> dict[str, Any]:
        self.sent.append(list(messages))
        self.choices.append(choice)
        return next(self.turns)

    def ask(self, prompt: str, molecule: Molecule | None, history: list[dict[str, Any]] | None = None, locale: str = "en") -> dict[str, Any]:
        ctx = JobContext("test-turn", lambda method, _params: self.events.append(method))
        return assistant.answer(AiQueryParams(prompt=prompt, molecule=molecule, history=history or [], locale=locale), ctx)


DRY_RUN_PROMPT = "What is the molecular weight and logP of this molecule? Give units."  # the app computes these itself now
OWN_WORDS = "Is this molecule a big one, and does it prefer oil to water? Give units."  # the same, for the model to choose a tool
DRY_RUN_ANSWER = "The molecular weight (MW) of ethanol is 30.07 g/mol, and its logP is 1.026. Sources: descriptors."
RIGHT_ANSWER = "The molecular weight of ethanol is 46.069 g/mol and its logP is -0.001. Sources: descriptors."


def test_an_answer_about_the_open_molecule_from_another_structure_goes_back_once(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says(DRY_RUN_ANSWER),
        _tools(("descriptors", {})), _says(RIGHT_ANSWER),
    ])
    result = script.ask(OWN_WORDS, _open("CCO", "ethanol"))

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
    result = script.ask(OWN_WORDS, _open("CCO", "ethanol"))

    assert len(script.sent) == 4
    assert result["answer"] == DRY_RUN_ANSWER
    assert result["confidence"] == "low"
    assert result["unsupportedNumbers"] == []  # every number came from a tool, for another structure


@pytest.mark.parametrize("smiles", ["CCO", "OCC", "C(O)C", "[CH3][CH2][OH]"])
def test_the_open_molecule_written_as_smiles_is_the_open_molecule(monkeypatch: pytest.MonkeyPatch, smiles: str) -> None:
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": smiles})), _says(RIGHT_ANSWER)])
    result = script.ask(OWN_WORDS, _open("CCO", "ethanol"))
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


def test_a_structure_of_the_library_that_the_model_wrote_itself_is_named(monkeypatch: pytest.MonkeyPatch) -> None:
    answer = "Fluoromethane weighs 34.03 g/mol. Sources: descriptors."
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "FC"})), _says(answer)])
    result = script.ask("Is fluoromethane light or heavy?", _open("CCO", "ethanol"))
    assert len(script.sent) == 2 and result["toolCalls"][0]["result"]["substance"] == "Fluoromethane"
    assert result["confidence"] == "medium"  # that this is what the question is about is only the model's word


def test_an_answer_that_only_names_the_open_molecule_lets_the_model_choose(monkeypatch: pytest.MonkeyPatch) -> None:
    """The question does not say which molecule ("its"): the model may compute the open molecule, or
    keep its structure and stop calling it by the open molecule's name."""
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says("The molecular weight of ethanol is 30.07 g/mol."),
        _tools(("descriptors", {})), _says(RIGHT_ANSWER),
    ])
    result = script.ask("Is it light or heavy?", _open("CCO", "ethanol"))
    assert script.choices == ["auto", "auto", "auto", "auto"]
    assert "If it is about that structure, rewrite the answer so that it names it" in script.sent[2][-1]["content"]
    assert result["answer"] == RIGHT_ANSWER.strip() and result["confidence"] == "high"

    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says("The molecular weight of ethanol is 30.07 g/mol."),
        _says("The molecular weight of ethane is 30.07 g/mol."),
    ])
    result = script.ask("Is it light or heavy?", _open("CCO", "ethanol"))
    assert len(script.sent) == 3 and result["confidence"] == "medium"


def test_comparing_the_open_molecule_with_another_computes_both(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [
        _tools(("descriptors", {"smiles": "CC"})), _says("Ethanol and ethane both weigh 30.07 g/mol."),
        _tools(("descriptors", {})), _says("Ethanol weighs 46.069 g/mol and ethane 30.07 g/mol."),
    ])
    result = script.ask("Compare ethanol with ethane.", _open("CCO", "ethanol"))
    assert script.choices[2] == "required"
    assert result["confidence"] == "medium"


def test_nothing_to_check_without_an_open_molecule_or_a_structure(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "CC"})), _says("Ethane weighs 30.07 g/mol.")])
    assert script.ask("Is ethane light or heavy?", None)["confidence"] == "medium"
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
    result = script.ask(OWN_WORDS, _open("CCO", "ethanol"))
    assert script.choices == ["auto", "auto", "required", "auto", "required", "auto"]
    assert script.sent[4][-1]["content"].startswith("Verification: these numbers")
    ids = [call["id"] for call in result["toolCalls"]]
    assert len(set(ids)) == 3, ids  # one chip each in the app
    assert [m["tool_call_id"] for m in script.sent[5] if m["role"] == "tool"] == ids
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


ASPIRIN = "CC(=O)Oc1ccccc1C(=O)O"


def test_the_open_molecules_values_are_not_given_as_another_substances(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: asked for ibuprofen's logP with aspirin open, the 1.7B model computed aspirin and gave 1.31 as ibuprofen's, with
    confidence "high"."""
    script = Script(monkeypatch, [
        _tools(("descriptors", {})), _says("Ibuprofen hat einen logP-Wert von 1,31."),
        _tools(("lookupMolecule", {"query": "ibuprofen"})), _says("Ibuprofen hat einen logP-Wert von 3,07."),
    ])
    result = script.ask("Wie fettlöslich ist Ibuprofen?", _open(ASPIRIN, "aspirin"), locale="de")
    assert script.choices == ["auto", "auto", "required", "auto"]
    told = script.sent[2][-1]["content"]
    assert '"aspirin" (C9H8O4, SMILES' in told and "call lookupMolecule" in told and told.endswith("Write the answer in German (Deutsch).")
    assert (result["answer"], result["confidence"]) == ("Ibuprofen hat einen logP-Wert von 3,07.", "high")
    reminder = "\n\n(Write the answer in German (Deutsch).)"  # a small model answers in the language it last read
    assert all(m["content"].endswith(reminder) for m in script.sent[3] if m["role"] == "tool") and script.sent[0][-1]["content"].endswith(reminder)

    script = Script(monkeypatch, [  # the model looked it up itself
        _tools(("descriptors", {})), _tools(("lookupMolecule", {"query": "ibuprofen"})), _says("Ibuprofen hat einen logP-Wert von 3,07.")])
    assert script.ask("Wie fettlöslich ist Ibuprofen?", _open(ASPIRIN, "aspirin"), locale="de")["confidence"] == "high" and len(script.sent) == 3

    script = Script(monkeypatch, [_tools(("descriptors", {})), _says("Its logP is 1.31.")] * 2)  # it never says whose
    assert script.ask("Is it fat-soluble?", _open(ASPIRIN, "aspirin"))["confidence"] == "low"  # they may be passed off as another substance's
    assert len(script.sent) == 4


@pytest.mark.parametrize(("prompt", "answer"), [
    ("What is its logP?", "Aspirin has a logP of 1.31."), ("Qual é o logP?", "O logP da aspirina é 1,31."),
    ("logP?", "The logP of this molecule is 1.31."), ("logP?", "C₉H₈O₄ has a logP of 1.31."), ("What is the logP of aspirin?", "It is 1.31."),
])
def test_an_answer_that_says_whose_values_it_gives_is_left_alone(monkeypatch: pytest.MonkeyPatch, prompt: str, answer: str) -> None:
    script = Script(monkeypatch, [_tools(("descriptors", {})), _says(answer)])
    assert script.ask(prompt, _open(ASPIRIN, "aspirin"))["confidence"] == "high"
    assert len(script.sent) == 2


def test_a_structure_the_library_gave_is_not_from_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    caffeine = "CN1C=NC2=C1C(=O)N(C)C(=O)N2C"  # the library writes it another way
    script = Script(monkeypatch, [
        _tools(("lookupMolecule", {"query": "caffeine"})), _tools(("descriptors", {"smiles": caffeine})), _says("Caffeine weighs 194.19 g/mol."),
    ])
    result = script.ask("What does caffeine weigh?", _open(ASPIRIN, "aspirin"))
    assert result["confidence"] == "high" and result["toolCalls"][0]["result"]["matches"][0]["smiles"] != caffeine


# A quantity of the open molecule, asked for in each interface language, and the tool that computes it.
QUESTIONS = {
    "simulate": {
        "en": "What is the dipole moment of this molecule?", "th": "โมเลกุลนี้มีโมเมนต์ขั้วคู่เท่าไร", "zh-Hans": "这个分子的HOMO能量是多少？",
        "ja": "この分子の生成熱はいくつですか。", "ko": "이 분자의 쌍극자 모멘트는 얼마인가요?", "es": "¿Cuál es el calor de formación de esta molécula?",
        "fr": "Quel est le moment dipolaire de cette molécule ?", "de": "Bei welchen Wellenzahlen liegen die stärksten IR-Banden dieses Moleküls?",
        "pt-BR": "Qual é o calor de formação desta molécula?", "ru": "Какова теплота образования этой молекулы?",
        "vi": "Mômen lưỡng cực của phân tử này là bao nhiêu?", "id": "Berapa momen dipol molekul ini?",
    },
    "descriptors": {
        "en": "What is the molecular weight of this molecule?", "th": "โมเลกุลนี้มีมวลโมเลกุลเท่าไร และใช้ทำอะไร", "zh-Hans": "这个分子的分子量是多少？",
        "ja": "この分子の logP はいくつですか。", "ko": "이 분자의 분자량은 얼마인가요?", "es": "¿Cuál es la masa molecular de esta molécula?",
        "fr": "Quelle est la masse molaire de cette molécule ?", "de": "Wie groß ist die Molekülmasse dieses Moleküls?",
        "pt-BR": "Qual é a massa molecular desta molécula e para que ela serve?", "ru": "Какова молекулярная масса этой молекулы?",
        "vi": "Khối lượng phân tử của phân tử này là bao nhiêu?", "id": "Berapa pKa senyawa ini?",
    },
    "repairGeometry": {
        "en": "What is the C=O bond length in this molecule?", "th": "ความยาวพันธะ C=O ของโมเลกุลนี้คือเท่าไร", "zh-Hans": "这个分子的C=O键长是多少？",
        "ja": "この分子のC=O結合長はいくつですか。", "ko": "이 분자의 C=O 결합 길이는 얼마인가요?", "es": "¿Cuál es la longitud del enlace C=O de esta molécula?",
        "fr": "Quelle est la longueur de la liaison C=O dans cette molécule ?", "de": "Wie groß ist die Bindungslänge C=O in diesem Molekül?",
        "pt-BR": "Qual é o comprimento da ligação C=O desta molécula?", "ru": "Какова длина связи C=O в этой молекуле?",
        "vi": "Độ dài liên kết C=O của phân tử này là bao nhiêu?", "id": "Berapa panjang ikatan C=O molekul ini?",
    },
    "": {
        "en": "What is this molecule used for, and is it homogeneous?", "th": "โมเลกุลนี้ใช้ทำอะไร", "zh-Hans": "这个分子有什么用途？", "ja": "この分子は何に使われますか。",
        "ko": "이 분자는 어디에 쓰이나요?", "es": "¿Para qué sirve esta molécula y adónde puede ir?", "fr": "À quoi sert cette molécule ?", "de": "Wozu dient dieses Molekül?",
        "pt-BR": "Para que serve esta molécula?", "ru": "К какому классу относится эта молекула?", "vi": "Phân tử này dùng để làm gì?", "id": "Apa kegunaan molekul ini?",
    },
}


@pytest.mark.parametrize("tool", QUESTIONS)
def test_a_quantity_of_the_open_molecule_is_computed_before_the_model_writes(monkeypatch: pytest.MonkeyPatch, tool: str) -> None:
    """Audit loop 57: asked for a dipole moment in other languages than English, the 1.7B model said that no structure was given, or
    called the wrong tool and gave the logP as the dipole moment. The app knows which tool computes what."""
    ran: list[tuple[str, str]] = []
    monkeypatch.setattr(assistant.tools, "execute", lambda name, arguments, _ctx: (ran.append((name, arguments)), (True, {"value": 46.069}, 1))[1])
    assert set(QUESTIONS[tool]) == {path.name for path in LOCALES.iterdir() if path.is_dir()}
    for locale, question in QUESTIONS[tool].items():
        ran.clear()
        script = Script(monkeypatch, [_says("46.069" if tool else "It is a solvent.")])
        result = script.ask(question, _open("CCO", "ethanol"), locale=locale)
        assert ran == ([(tool, '{"level": "standard"}' if tool == "simulate" else "{}")] if tool else []), question
        assert script.choices == ["auto"] and len(result["toolCalls"]) == len(ran), question
        ran.clear()
        Script(monkeypatch, [_says("No molecule is open.")]).ask(question, None, locale=locale)
        assert ran == [], question  # nothing to compute


def test_a_molecule_that_the_library_has_by_name_is_computed_from_it(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: the 1.7B model made up a SMILES for caffeine and gave 152.15 g/mol."""
    aspirin = _open(ASPIRIN, "aspirin")
    script = Script(monkeypatch, [_says("Caffeine weighs 194.19 g/mol.")])
    result = script.ask("What is the molecular weight of caffeine?", aspirin)
    assert result["confidence"] == "high" and [call["name"] for call in result["toolCalls"]] == ["lookupMolecule", "descriptors"]
    assert round(result["toolCalls"][1]["result"]["molecularWeight"]["value"], 2) == 194.19

    named = {
        "Berapa logP ibuprofen?": ["(S)-Ibuprofen"], "logP of trimethyl phosphate?": ["Trimethyl phosphate"], "Dipole moment of Acetic Acid": ["Acetic acid"],
        "Is methane heavier than ethane?": ["Methane", "Ethane"], "How many hydrogen bonds?": [], "The octanol/water logP": [], "Wie schwer ist Koffein?": [],
        "Mass of L-alanine and D-glucose?": ["L-Alanine", "beta-D-Glucose"], "The dipole moment of ozone": ["Ozone"], "pKa of aspirin in water": ["Aspirin"],
        "Is the C-O bond longer in ethanol or in methanol?": ["Ethanol", "Methanol"], "dipole moment of o-xylene": ["o-Xylene"], "logP of n-hexane": ["Hexane"],
        "mass of dimethylformamide or N,N-dimethylformamide": ["N,N-Dimethylformamide"], "mass of L-glutamic acid": ["L-Glutamic acid"],
        "dipole moment of alpha-D-glucose": [],
        # part of another substance's name
        "mass of sodium chloride": [], "logP of propane-1,2-diol": [], "dipole moment of p-xylene": [], "logP of butyl acetate": [], "mass of heavy water": [],
        "logP of 4-chloro-phenol": [], "mass of aniline hydrochloride": [], "logP of benzene sulfonic acid": [], "logP of ethyl benzene": [],
        "mass of ethylene glycol dimethyl ether": [], "mass of acetic acid ethyl ester": [], "mass of ammonium nitrate": [], "mass of nitro benzene": [],
        "mass of iron(III) chloride": [],
    }
    assert {question: [name for name, _ in assistant._library_named(question)] for question in named} == named

    def first(question: str, molecule: Molecule, block: str = "BSYNRYMUTXBXSQ") -> Any:
        return assistant._first_calls(AiQueryParams(prompt=question, molecule=molecule), block, cast(Any, None), assistant._asked_for(question))

    ethanol = [("lookupMolecule", {"query": "Ethanol"}), ("simulate", {"level": "standard", "smiles": "CCO"})]
    assert first("Compare the dipole moments of aspirin and ethanol.", aspirin) == ([("simulate", {"level": "standard"}), *ethanol], False, True, "")
    assert first("What is the dipole moment of aspirin?", _open(ASPIRIN, "Untitled")) == ([("simulate", {"level": "standard"})], False, True, "")
    assert first("Is ethanol a good solvent?", aspirin) == ([], False, False, "")
    chain = _open("C" * 301, "chain")  # the full property battery would take many minutes
    assert first("The dipole moment of this molecule?", chain, "X") == ([("simulate", {"level": "fast"})], False, True, "")

    saved = library.STORE().save(LibrarySaveParams(molecule=_open("CCCCF", "Mass")))  # a name of the user's
    assert assistant._library_named("What is the molecular mass of this molecule?") == []
    library.STORE().delete(saved["id"])

    monkeypatch.setattr(library, "STORE", lambda: (_ for _ in ()).throw(OSError("damaged")))
    assert assistant._library_named("What is the molecular weight of caffeine?") == []


def test_the_dry_runs_question_is_answered_from_the_open_molecule(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [_says(RIGHT_ANSWER)])
    result = script.ask(DRY_RUN_PROMPT, _open("CCO", "ethanol"))
    assert (result["answer"], result["confidence"], [call["name"] for call in result["toolCalls"]]) == (RIGHT_ANSWER, "high", ["descriptors"])
    assert [m["role"] for m in script.sent[0]] == ["system", "user", "assistant", "tool"]


def test_a_note_about_something_else_does_not_answer_for_the_open_molecule(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: the 1.7B model gave water's dipole moment, 1.85 D in the reference notes, as aspirin's."""
    question, draft = "How many debye does this molecule have?", "The dipole moment of the molecule is 1.85 D."
    script = Script(monkeypatch, [_says(draft), _tools(("descriptors", {})), _says("Its TPSA is 63.6 Å².")])
    result = script.ask(question, _open(ASPIRIN, "aspirin"))
    assert script.choices == ["auto", "required", "auto"]
    told = script.sent[1][-1]["content"]
    assert "a reference note that does not say them of the open molecule, which no tool has computed yet: 1.85." in told
    assert result["confidence"] == "high"

    script = Script(monkeypatch, [_says(draft), _says("")])  # no tool can be named: the number is marked
    result = script.ask(question, _open(ASPIRIN, "aspirin"))
    assert (result["answer"], result["confidence"], result["unsupportedNumbers"]) == (draft, "low", ["1.85"])

    script = Script(monkeypatch, [_says(draft)])  # what the note says of water
    assert script.ask(question, _open("O", "water"))["unsupportedNumbers"] == [] and len(script.sent) == 1
    script = Script(monkeypatch, [_says("Water has a dipole moment of 1.85 D.")])
    assert script.ask("What is the dipole moment of water?", _open(ASPIRIN, "aspirin"))["unsupportedNumbers"] == [] and len(script.sent) == 1


def test_a_tool_call_written_as_text_is_run(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: the 1.7B model at times leaves out the marks that set a call apart, and the app showed the JSON as the answer."""
    for text in ('{"name": "descriptors", "arguments": {}}', '```json\n{"name": "descriptors"}\n```', '<tool_call>{"name": "descriptors", "arguments": {}}'):
        script = Script(monkeypatch, [_says(text), _says(RIGHT_ANSWER)])
        result = script.ask(OWN_WORDS, _open("CCO", "ethanol"))
        assert result["answer"] == RIGHT_ANSWER and [call["name"] for call in result["toolCalls"]] == ["descriptors"]
        assert "ai.reset" in script.events and script.sent[1][-2]["content"] == ""
    for text in ('{"name": "ethanol", "arguments": {}}', '{"formula": "C2H6O"}', '["descriptors"]', "46"):
        assert assistant._written_call(text) is None


def test_an_answer_that_ran_away_is_asked_for_again(monkeypatch: pytest.MonkeyPatch) -> None:
    passage = "The dipole moment depends on how the charge is spread over the molecule, and on its shape. "
    script = Script(monkeypatch, [{**_says(passage), "finish_reason": "runaway"}, _tools(("descriptors", {})), _says(RIGHT_ANSWER)])
    result = script.ask(OWN_WORDS, _open("CCO", "ethanol"))
    assert script.choices == ["auto", "required", "auto"] and "your answer ran on without end" in script.sent[1][-1]["content"]
    assert result["answer"] == RIGHT_ANSWER and result["confidence"] == "high"

    script = Script(monkeypatch, [{**_says(passage), "finish_reason": "runaway"}, _says("")])
    assert script.ask(OWN_WORDS, _open("CCO", "ethanol"))["confidence"] == "low"


def test_a_substance_named_in_another_language_is_found(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: asked in Thai, Spanish, Portuguese, Korean or Russian for caffeine's mass, the 1.7B model gave that of the open
    aspirin. The library has English names; the model is only asked to translate, and its word for that is worth "medium"."""
    aspirin, question = _open(ASPIRIN, "aspirin"), "คาเฟอีนมีมวลโมเลกุลเท่าไร"
    script = Script(monkeypatch, [_says("คาเฟอีนมีมวลโมเลกุล 194.194 g/mol")], names=["coffee", "mass of caffeine", "theine"])
    result = script.ask(question, aspirin, locale="th")
    assert script.asked == [question] and result["confidence"] == "medium"
    assert [(call["name"], call["arguments"].get("query")) for call in result["toolCalls"]] == [("lookupMolecule", "Caffeine"), ("descriptors", None)]
    assert round(result["toolCalls"][1]["result"]["molecularWeight"]["value"], 2) == 194.19

    script = Script(monkeypatch, [_says("แอสไพรินมีมวลโมเลกุล 180.159 g/mol")], names=["aspirin"])  # the open molecule, by its Thai name
    result = script.ask("แอสไพรินมีมวลโมเลกุลเท่าไร", aspirin, locale="th")
    assert [call["arguments"] for call in result["toolCalls"]] == [{}] and result["confidence"] == "medium" and len(script.sent) == 1

    script = Script(monkeypatch, [_says("อะซูลีนมีมวลโมเลกุล 128.174 g/mol")], names=["azulene"])  # which the library does not have
    assert script.ask("อะซูลีนมีมวลโมเลกุลเท่าไร", _open("c1ccc2cccc-2cc1", "Azulene"), locale="th")["toolCalls"][0]["arguments"] == {}

    for known in ("What is the molecular weight of this molecule?", "What is the molecular weight of caffeine?", "What is oil?"):
        script = Script(monkeypatch, [_says("It is a molecule.")] * 3, names=["ethanol"])
        script.ask(known, aspirin)
        assert script.asked == [], known  # nothing to translate


def test_numbers_are_read_in_every_script() -> None:
    """Audit loop 57: a number straight after a letter was taken for part of a name (C9, B3LYP). Chinese and Japanese set no spaces, so
    that masses given from memory in these languages went unchecked."""
    read = {
        "咖啡因的分子量是194.12 g/mol。": ["194.12"], "カフェインの分子量は194.19 g/molです。": ["194.19"], "มวลโมเลกุลคือ194.19 g/mol": ["194.19"],
        "분자량은 약1.31이며": ["1.31"], "偶极矩为−2.007 D，按B3LYP/def2-SVP计算C9H8O4": ["-2.007"], "1,2-二氯乙烷": ["1", "2"], "logP は1.31、pH7.4": ["1.31"],
        "GFN2-xTB, sp3, C9H8O4, B3LYP": [], "Молекула C9 весит 180.159 г/моль": ["180.159"],
    }
    assert {text: assistant._numbers(text) for text in read} == read


def test_a_name_that_the_library_does_not_know_gets_advice(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: asked for the mass of "cafeína", the model looked that up and told the user that nothing was found."""
    script = Script(monkeypatch, [_tools(("lookupMolecule", {"query": "cafeina"})), _tools(("lookupMolecule", {"query": "caffeine"})),
                                  _says("La cafeína tiene una masa molecular de 194,194 g/mol.")])
    result = script.ask("¿Es pesada la cafeína?", _open(ASPIRIN, "aspirin"), locale="es")
    first, second = (call["result"] for call in result["toolCalls"])
    assert first["matches"] == [] and "English" in first["next"] and "next" not in second
    assert "English" in next(m["content"] for m in script.sent[1] if m["role"] == "tool") and result["confidence"] == "high"


AZULENE = "c1ccc2cccc-2cc1"  # which the library does not have


def test_a_substance_that_the_library_lacks_is_not_computed_from_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit round 58: asked in Spanish for ascorbic acid's mass, the 4B model computed a made-up structure and gave 152.149 g/mol for
    176.12. Of 92 common substances it wrote the right SMILES of three, the 1.7B model of one, and wrong ones often had the right formula."""
    aspirin = _open(ASPIRIN, "aspirin")
    assert set(assistant.NOT_IN_LIBRARY) == set(assistant.LANGUAGE)
    for locale, (text, if_open) in assistant.NOT_IN_LIBRARY.items():
        labels = json.loads((LOCALES / locale / "common.json").read_text(encoding="utf-8"))
        assert text.count("{name}") == 1 and "SMILES" in text and labels["nav"]["build"].replace("\u00ad", "") in text, locale
        assert assistant._refers_to(if_open, "", "", question=True), locale  # what it tells the user to write is understood
        for molecule in (None, aspirin):
            script = Script(monkeypatch, [], names=["azulene molecular weight", "Azulen"])
            result = script.ask("logP von Azulen?", molecule, locale=locale)
            space = "" if locale in ("zh-Hans", "ja") else " "
            assert result["answer"] == text.replace("{name}", "azulene") + (space + if_open if molecule else ""), locale
            assert (result["confidence"], result["toolCalls"], result["refused"]) == ("high", [], False) and script.sent == [] and "ai.delta" in script.events

    # Beside a substance that the library has, the model may try: a structure or a formula from memory is refused, twice at most.
    for tool, arguments in (("descriptors", {"smiles": AZULENE}), ("molarMass", {"formula": "C10H9N"})):
        script = Script(monkeypatch, [_tools((tool, arguments)), _tools((tool, arguments)), _says("Azulene has a logP of 2.791."), _says("The library does not have azulene.")])
        result = script.ask("Compare the logP of naphthalene and azulene.", aspirin)
        assert [call["ok"] for call in result["toolCalls"]] == [True, True, False, False] and script.choices == ["auto"] * 4 and script.asked == []
        assert "given neither by the user nor by the library, so nothing was computed" in result["toolCalls"][2]["result"]["error"]
        assert script.tools_given == [True, True, False, False]
        assert "without them: say that MoleculeForge's library does not have the substance" in script.sent[3][-1]["content"]
        assert result["answer"] == "The library does not have azulene." and result["confidence"] == "medium"


def test_the_app_looks_a_substance_up_when_the_model_recites_it(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit round 58: asked how heavy nicotine is, in words that the app did not know, the 1.7B model called molarMass with a formula of its
    own. It was told that nobody had given it, and gave that back as its answer; nicotine is in the library."""
    aspirin, question = _open(ASPIRIN, "aspirin"), "Would a mole of nicotine fit in my pocket?"
    script = Script(monkeypatch, [_tools(("molarMass", {"formula": "C10H14N2"})), _says("A mole of nicotine is 162.236 g.")])
    result = script.ask(question, aspirin)
    assert [(call["name"], call["arguments"]) for call in result["toolCalls"]] == [
        ("lookupMolecule", {"query": "(S)-Nicotine"}), ("descriptors", {"smiles": "CN1CCC[C@H]1c1cccnc1"})]
    assert result["confidence"] == "high" and script.asked == [] and "was given neither" not in json.dumps(script.sent[1])
    assert [message["role"] for message in script.sent[1]] == ["system", "user", "assistant", "tool", "tool"]

    # A structure that is no SMILES, or another substance's; the tool's other arguments stay. In another language the model translates.
    for recited, ran in (("CN1CCCC1c1cccn", {}), ("CCCCCCCCCC1CC1", {"level": "fast"})):
        script = Script(monkeypatch, [_tools(("simulate", {"smiles": recited, **ran})), _says("Никотин.")], names=["nicotine"])
        result = script.ask("Насколько прочен никотин?", aspirin, locale="ru")
        assert result["toolCalls"][1]["arguments"] == {**ran, "smiles": "CN1CCC[C@H]1c1cccnc1"} and result["confidence"] == "medium"

    # A substance that the library lacks: the app says so itself.
    script = Script(monkeypatch, [_says("Azulene weighs 140.23 g/mol."), _tools(("molarMass", {"formula": "C10H8"}))], names=["azulene"])
    result = script.ask("Tell me about azulene. Is it light or heavy?", aspirin)
    assert "library does not have “azulene”" in result["answer"] and result["toolCalls"] == [] and script.choices == ["auto", "required"]
    assert result["confidence"] == "high" and script.events[-2:] == ["ai.reset", "ai.delta"]

    # The app has computed what the question names: the rest is for the model to say. Nor does it look twice.
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": AZULENE})), _says("Naphthalene has a logP of 2.84; the library does not have azulene.")])
    result = script.ask("Compare the logP of naphthalene and azulene.", aspirin)
    assert [call["ok"] for call in result["toolCalls"]] == [True, True, False] and script.asked == []
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": AZULENE})), _says("Its ten electrons are spread over two rings.")], names=["azulene"])
    result = script.ask("Why is azulene blue?", aspirin)  # an explanation needs no structure
    assert result["answer"].startswith("Its ten") and result["confidence"] == "medium" and "from memory is usually wrong" in script.sent[1][-1]["content"]

    # What the user typed is not recited: what is wrong with it helps more.
    script = Script(monkeypatch, [_tools(("sanitize", {"smiles": "C1CC(C"})), _says("The ring is not closed.")], names=["cyclopropane"])
    result = script.ask("Is C1CC(C all right?", aspirin)
    assert script.asked == [] and result["answer"] == "The ring is not closed."


#: How people ask for the mass without the words "molecular" or "molar", and what is no such question.
WEIGHED = {
    "en": ["How heavy is caffeine?", "How much does caffeine weigh?", "What is the mass of caffeine?"], "es": ["¿Cuánto pesa la cafeína?", "¿Cuál es la masa de la cafeína?"],
    "fr": ["Combien pèse la caféine ?", "Quelle est la masse de la caféine ?", "Quel est le poids du glucose ?"],
    "de": ["Wie schwer ist Koffein?", "Wie viel wiegt Koffein?", "Welche Masse hat ein Mol? Die Masse von Koffein?"],
    "pt-BR": ["Quanto pesa a cafeína?", "Qual é a massa da cafeína?"], "ru": ["Сколько весит кофеин?", "Какая масса у кофеина?"],
    "vi": ["Caffeine nặng bao nhiêu?", "Khối lượng của caffeine là bao nhiêu?"], "id": ["Berapa berat kafein?", "Berapa massa dari kafein?"],
    "th": ["คาเฟอีนหนักเท่าไร", "มวลของคาเฟอีนเท่าไร", "น้ำหนักของคาเฟอีน"], "zh-Hans": ["咖啡因有多重？", "咖啡因的质量是多少？"],
    "ja": ["カフェインの重さは？", "カフェインの質量は？"], "ko": ["카페인은 얼마나 무거운가요?", "카페인의 무게는?", "카페인의 질량은?"],
}
UNWEIGHED = [
    "Why is heavy water used in reactors?", "How many heavy atoms are there?", "Is lead a heavy metal?", "What does the mass spectrum show?", "Der Massenanteil von Eisen",
    "¿Qué muestra el espectro de masas?", "Que montre le spectre de masse ?", "Масс-спектр кофеина", "质量分数怎么算？", "質量分析とは", "질량 분석이란?", "重水是什么？", "น้ำหนักเบา",
]


def test_a_question_for_the_mass_is_understood_without_the_technical_word() -> None:
    assert set(WEIGHED) == set(assistant.LANGUAGE)
    assert [question for questions in WEIGHED.values() for question in questions if assistant._asked_for(question) != [("descriptors", {})]] == []
    assert [question for question in UNWEIGHED if assistant._asked_for(question)] == []


def test_what_the_user_the_editor_or_the_library_gave_is_computed(monkeypatch: pytest.MonkeyPatch) -> None:
    aspirin, answer = _open(ASPIRIN, "aspirin"), "It weighs 128.174 g/mol."
    earlier = [{"role": "user", "content": f"I work on {AZULENE}."}, {"role": "assistant", "content": "Noted."}]
    other_spelling = "C1=CC=C2C=CC=C2C=C1"
    for history, prompt in ((earlier, "Is it light or heavy?"), ([], f"Is {AZULENE} light or heavy?"), ([], f"สาร {AZULENE} หนักหรือเบา")):
        script = Script(monkeypatch, [_tools(("descriptors", {"smiles": other_spelling})), _says(answer)])
        result = script.ask(prompt, aspirin, history=history)
        assert result["toolCalls"][0]["ok"] and "substance" not in result["toolCalls"][0]["result"] and result["confidence"] == "high", prompt
    script = Script(monkeypatch, [_tools(("lookupMolecule", {"query": "caffeine"})), _tools(("descriptors", {"smiles": "Cn1c(=O)c2c(ncn2C)n(C)c1=O"})), _says("It weighs 194.194 g/mol.")])
    assert script.ask("¿Es pesada la cafeína?", aspirin, locale="es")["confidence"] == "high"
    script = Script(monkeypatch, [_tools(("molarMass", {"formula": "Ca(OH)2"})), _says("It weighs 74.092 g/mol.")])
    result = script.ask("Is one mole of Ca(OH)2 light or heavy?", aspirin)
    assert result["confidence"] == "high" and result["toolCalls"][0]["result"]["massPercent"] == {"Ca": 54.09, "O": 43.19, "H": 2.72}
    for given in ({"formula": "C9H8O4"}, {"formula": "HOOCC6H4OCOCH3"}):  # the open molecule's, however it is written
        script = Script(monkeypatch, [_tools(("molarMass", given)), _says("It weighs 180.159 g/mol.")])
        assert script.ask("Is one mole of it light or heavy?", aspirin)["toolCalls"][0]["ok"]

    # Written by the model itself and known to the library, by a name that a note's number must not raise to "high" (58-3).
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "CO"})), _says("Its TPSA is 20.23 Å².")])
    assert script.ask("Tell me about wood alcohol.", aspirin)["confidence"] == "medium"


def test_a_note_does_not_vouch_for_a_remembered_substance(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit round 58: vitamin C's logP, computed from a made-up structure, was shown with "high" because a note has benzene's 1.39 Å."""
    note = knowledge.Passage("bonds#0", "Benzene", "reference", "The C–C bonds of benzene are 1.39 Å.")
    monkeypatch.setattr(knowledge, "search", lambda *_a, **_k: [note])
    monkeypatch.setattr(assistant.tools, "execute", lambda name, _arguments, _ctx: (True, {"logP": {"value": 1.393}} if name == "descriptors" else {}, 1))
    script = Script(monkeypatch, [_says("Its logP is 1.393.")], names=["caffeine"])
    assert script.ask("Welchen logP hat Koffein?", None, locale="de")["confidence"] == "medium"
    script = Script(monkeypatch, [_says("The bonds of benzene are 1.39 Å long.")])
    assert script.ask("Tell me about aromatic rings.", None)["confidence"] == "medium"  # no tool: never more
    script = Script(monkeypatch, [_says("Caffeine's logP is 1.393; benzene's bonds are 1.39 Å long.")])
    assert script.ask("What is the logP of caffeine?", None)["confidence"] == "high"


def test_structures_and_formulas_in_a_question_are_recognised() -> None:
    structures = {
        "What is the logP of CCO?": ["CCO"], "SMILES: CC(=O)O": ["CC(=O)O"], "smiles=CO": ["CO"], "SMILES: C=O.": ["C=O"], "the acid (CC(=O)O), please": ["CC(=O)O"],
        "มวลของCCOเท่าไร": ["CCO"], "Is O=C=O linear?": ["O=C=O"], "[Na+].[Cl-]": ["[Na+].[Cl-]"], "“c1ccccc1”": ["c1ccccc1"], "OCC(O)CO and CCO": ["OCC(O)CO", "CCO"],
        "length of N#N": ["N#N"], "ＣＣＯ": ["CCO"],
        # bonds, abbreviations, words
        "the C=O bond": [], "the O-C-O angle": [], "C/N ratio": [], "PCC oxidises alcohols": [], "BCC and FCC iron": [], "CNS drugs": [], "CCCP": [], "No, so on.": [],
        "C:\\Users": [], "BBC": [], "CO": [], "CC1CC": [],
    }
    assert {text: list(assistant._typed_structures(text).values()) for text in structures} == structures
    formulas = {
        "KMnO4": ["KMnO4"], "CuSO4 · 5H2O": ["CuSO4·5H2O"], "H₂SO₄?": ["H₂SO₄"], "(Ca(OH)2)": ["Ca(OH)2"], "(NH4)2SO4": ["(NH4)2SO4"], "น้ำH2Oมี": ["H2O"], "SO42-": ["SO42-"],
        "Fe2O3, Fe3O4 and FeO.": ["Fe2O3", "Fe3O4", "FeO"], "NO and O2": ["NO", "O2"], "K4[Fe(CN)6]": ["K4[Fe(CN)6]"], "CH3CH2OH": ["CH3CH2OH"], "C60": ["C60"],
        "vitamin B12": [], "vitamins K2 and D3": [], "IC50": [], "SN1 and SN2": [], "CB1": [], "THF": [], "Fe": [], "U-235": [], "VOCs": [], "B3LYP": [], "H1N1": [], "In As": [],
    }
    assert {text: assistant._typed_formulas(text) for text in formulas} == formulas


def test_the_app_computes_what_a_question_gives_in_any_form(monkeypatch: pytest.MonkeyPatch) -> None:
    aspirin = _open(ASPIRIN, "aspirin")

    def plan(question: str, names: list[str] | None = None, molecule: Molecule | None = aspirin) -> Any:
        script = Script(monkeypatch, [], names=names)
        found = assistant._first_calls(AiQueryParams(prompt=question, molecule=molecule), "BSYNRYMUTXBXSQ" if molecule else "", cast(Any, None),
                                       assistant._asked_for(question))
        assert bool(script.asked) == (names is not None), question
        return found

    simulate, both = ("simulate", {"level": "standard"}), ("descriptors", {})
    # formulas
    assert plan("What is the molar mass of KMnO4?") == ([("molarMass", {"formula": "KMnO4"})], False, True, "")
    assert plan("Molar mass of FeO, Fe2O3, Fe3O4 and FeS2?").calls == [("molarMass", {"formula": each}) for each in ("FeO", "Fe2O3", "Fe3O4")]
    assert plan("What is the molar mass of C9H8O4?") == ([both], False, True, "")  # the open molecule
    ammonia = [("lookupMolecule", {"query": "Ammonia"}), ("simulate", {"level": "standard", "smiles": "N"})]
    assert plan("What is the dipole moment of NH3?") == (ammonia, False, True, "")
    assert plan("What is the dipole moment of KMnO4?", ["potassium permanganate"]) == ([], True, False, "potassium permanganate")
    assert plan("Dipole moment of C2H6O?", ["ethanol"]).calls[0] == ("lookupMolecule", {"query": "Ethanol"})  # or dimethyl ether: the model's word
    # SMILES
    assert plan(f"What is the logP of {AZULENE}?") == ([("descriptors", {"smiles": AZULENE})], False, True, "")
    assert plan("What is the dipole moment of this molecule: CCO?") == ([("simulate", {"level": "standard", "smiles": "CCO"})], False, True, "")
    assert plan("What is the logP of OC(=O)c1ccccc1OC(C)=O?") == ([both], False, True, "")  # the open one, written in another way
    assert plan("What is the logP of ethanol, CCO?").calls == [("descriptors", {"smiles": "CCO"})]
    # elements
    assert plan("Molar mass of iron?", ["iron"]) == ([("getElement", {"element": "Iron"})], False, True, "")  # the user's own word
    assert plan("Molare Masse von Eisen?", ["iron"]).translated and plan("Mass of sulphur?", ["sulphur"]).calls[0] == ("getElement", {"element": "Sulfur"})
    assert plan("มวลโมเลกุลของออกซิเจน", ["oxygen"]).calls == [("getElement", {"element": "Oxygen"}), ("descriptors", {"smiles": "O=O"})]
    assert plan("Dipole moment of nitrosyl?", ["NO", "Co"]).unknown == "NO"  # and neither nobelium nor cobalt
    # names that the library has in part, and of the user's own
    assert plan("Dipole moment of ether?", ["ether"]) == ([("lookupMolecule", {"query": "ether"})], False, True, "")
    assert plan("Dipole moment of alpha-D-glucose?", ["alpha-D-glucose"]).unknown == "alpha-D-glucose"
    assert plan("Molar mass of xylene?", ["xylene"]).calls[0] == ("lookupMolecule", {"query": "o-Xylene"})  # the only one there is
    assert plan("Molare Masse des Chlorid-Ions?", ["chloride ion"]).calls == [("lookupMolecule", {"query": "Chloride"}), ("descriptors", {"smiles": "[Cl-]"})]
    saved = library.STORE().save(LibrarySaveParams(molecule=_open(AZULENE, "Azulene")))
    assert plan("Dipolmoment von Azulen?", ["azulene"]).calls[1][1]["smiles"] == AZULENE
    library.STORE().delete(saved["id"])
    # no substance named: the open molecule; its answer has to say so
    assert plan("¿Cuál es el momento dipolar?", ["dipole moment"]) == ([simulate], True, False, "")
    assert plan("¿Cuál es el momento dipolar?", ["dipole moment"], None) == ([], True, False, "")
    for question, names in (("¿Qué es el momento dipolar?", ["dipole moment"]), ("What is a dipole moment?", []), ("Do proteins have a dipole moment?", ["proteins"]),
                            ("Why do alcohols have a dipole moment?", ["alcohol"]), ("Why does azulene have a dipole moment?", ["azulene"]),
                            ("What is the mass of an electron?", ["electron"]), ("How heavy is the proton?", ["the proton"]), ("Mass of an atom?", ["an atom"])):
        assert plan(question, names) == ([], True, False, ""), question


def test_the_app_says_whose_values_they_are_when_a_question_names_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    """Asked "偶极矩是多少？", the 1.7B model did not name the open molecule, not even when it was sent back for it, which took half a minute."""
    assert set(assistant.OF_THE_OPEN) == set(assistant.LANGUAGE) and all(text.count("{name}") == 1 for text in assistant.OF_THE_OPEN.values())
    for molecule, name in ((_open(ASPIRIN, "aspirin"), "aspirin"), (_open(ASPIRIN, ""), "C9H8O4")):
        for locale, text in assistant.OF_THE_OPEN.items():
            script = Script(monkeypatch, [_says("M = 180.159 g/mol")], names=["molar mass"])
            result = script.ask("logP?", molecule, locale=locale)
            assert result["answer"] == "M = 180.159 g/mol\n\n" + text.replace("{name}", name) and result["confidence"] == "medium", locale
            assert script.choices == ["auto"] and script.events[-1] == "ai.delta"
    for answer in ("La aspirina pesa 180.159 g/mol.", "No lo sé."):  # it names the molecule, or gives no value
        script = Script(monkeypatch, [_says(answer)], names=["molar mass"])
        result = script.ask("¿Cuál es la masa molar?", _open(ASPIRIN, "aspirin"), locale="es")
        assert (result["answer"], result["confidence"]) == (answer, "medium")
    script = Script(monkeypatch, [_says("It weighs 180.159 g/mol.")])  # "this molecule" says it
    assert script.ask("What is the molar mass of this molecule?", _open(ASPIRIN, "aspirin"))["answer"] == "It weighs 180.159 g/mol."


def test_a_value_is_written_with_the_unit_of_its_tool(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit round 58: the 4B model wrote oxygen's molar mass as "31.998 กิโลกรัมต่อโมล (g/mol)", in kilograms."""
    aspirin, question = _open(ASPIRIN, "aspirin"), "What is the molar mass of caffeine?"
    right = "The molar mass of caffeine is 194.194 g/mol."
    for wrong, seen in (("194.194 กิโลกรัมต่อโมล (g/mol)", "194.194 kg/mol"), ("194.194 kg/mol", "194.194 kg/mol"), ("**194.194** kJ/mol", "194.194 kJ/mol")):
        script = Script(monkeypatch, [_says(f"The molar mass of caffeine is {wrong}."), _says(right)])
        result = script.ask(question, aspirin)
        assert (result["answer"], result["confidence"], result["unsupportedNumbers"]) == (right, "high", []) and script.choices == ["auto", "auto"]  # no tool has to run again
        assert f"have another unit than the tool gave: {seen}. Rewrite" in script.sent[1][-1]["content"]
        script = Script(monkeypatch, [_says(f"The molar mass of caffeine is {wrong}.")] * 2)
        result = script.ask(question, aspirin)
        assert (result["confidence"], result["unsupportedNumbers"]) == ("low", [seen])
    for fine in ("194.194 g/mol", "194.194 Da", "194.194", "194.2 g·mol⁻¹", "194.194 (g/mol), and its logP -1.029", "194.194 g/mol, for 2 K and 3 D"):
        script = Script(monkeypatch, [_says(f"The molar mass of caffeine is {fine}.")])
        assert script.ask(question, aspirin)["confidence"] == "high" and len(script.sent) == 1, fine
    # melting point in the table: 1811 K
    script = Script(monkeypatch, [_says("Iron melts at 1811 °C."), _says("Iron melts at 1811 K.")], names=["iron"])
    assert script.ask("Molar mass and melting point of iron?", aspirin)["answer"] == "Iron melts at 1811 K."
    # a number of the question is the user's, whatever its unit
    script = Script(monkeypatch, [_says("At 194.194 kg/mol it would be a protein.")])
    assert script.ask("Molar mass of caffeine: 194.194 kg/mol?", aspirin)["confidence"] == "high"


ASKS = {  # for a value, and for an explanation
    "en": ("What is the dipole moment?", "What is a dipole moment?", "How is the molar mass calculated?"), "es": ("¿Cuál es el momento dipolar?", "¿Qué es el momento dipolar?", "¿Por qué?"),
    "fr": ("Quelle est la masse molaire ?", "Qu’est-ce que la masse molaire ?", "Comment calcule-t-on la masse molaire ?"),
    "de": ("Wie groß ist das Dipolmoment?", "Was ist ein Dipolmoment?", "Warum hat es ein Dipolmoment?"), "pt-BR": ("Qual é o momento de dipolo?", "O que é o momento de dipolo?", "Como se calcula?"),
    "ru": ("Какой дипольный момент?", "Что такое дипольный момент?", "Почему он велик?"), "vi": ("Momen lưỡng cực là bao nhiêu?", "Momen lưỡng cực là gì?", "Tại sao lớn?"),
    "id": ("Berapa momen dipolnya?", "Apa itu momen dipol?", "Mengapa besar?"), "th": ("โมเมนต์ขั้วคู่เท่าไร", "โมเมนต์ขั้วคู่คืออะไร", "ทำไมจึงมาก"),
    "zh-Hans": ("偶极矩是多少？", "什么是偶极矩？", "为什么这么大？"), "ja": ("双極子モーメントはいくつですか？", "双極子モーメントとは？", "なぜ大きいのですか？"),
    "ko": ("쌍극자 모멘트는 얼마인가요?", "쌍극자 모멘트란 무엇인가요?", "왜 큰가요?"),
}


def test_a_question_for_an_explanation_is_told_from_one_for_a_value() -> None:
    assert set(ASKS) == set(assistant.LANGUAGE)
    for value, definition, reason in ASKS.values():
        asked = [(assistant._mentions(each, assistant._EXPLAINS), assistant._mentions(each, assistant._DEFINES)) for each in (value, definition, reason)]
        assert asked[0] == (False, False) and asked[1][1] and asked[2][0], (value, asked)
    # The Thai letter in "weight" is two characters in the form that texts are compared in: the phrase was never found (audit round 58).
    assert assistant._asked_for("คาเฟอีนมีน้ำหนักโมเลกุลเท่าไร") == [("descriptors", {})]


def test_the_library_is_searched_by_the_names_that_people_write(bundled: library.LibraryStore) -> None:
    """Audit round 58: "n-hexane" found nothing, and the app would have said that its library lacks it."""
    named = {
        "n-hexane": ["Hexane"], "dimethylformamide": ["N,N-Dimethylformamide"], "nicotine": ["(S)-Nicotine"], "chloride ion": ["Chloride"], "Oxygen gas": ["Oxygen"],
        "ether": ["Diethyl ether", "Dimethyl ether"], "alpha-D-glucose": [], "N-methylaniline": [], "azulene": [], "": [],
    }
    assert {name: [entry["name"] for entry in bundled.named(name)] for name in named} == named
    look_up = assistant.tools.tool_lookup_molecule
    assert [match["name"] for match in look_up({"query": "n-hexane"}, cast(Any, None))["matches"]] == ["Hexane"]
    assert "type its SMILES" in look_up({"query": "azulene"}, cast(Any, None))["next"]

    keys = {smiles: convert.parse("smiles", smiles, embed3d=False)[0].meta.inchikey for smiles in ("OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O", "C[C@@H](N)C(=O)O",
                                                                                                    "C[C@H](N)C(=O)O", "C1=CC=C2C=CC=C2C=C1")}
    assert [bundled.bundled_name(key) for key in keys.values()] == ["beta-D-Glucose", "L-Alanine", "L-Alanine", ""] and bundled.bundled_name("") == ""


def test_the_bare_name_of_a_substance() -> None:
    """As the bundled models give them back: the 1.7B one "nicotine molecular weight", and "dipole moment" when no substance is named."""
    bare = {"nicotine molecular weight": "nicotine", "logP of vitamin C": "vitamin C", "heat of formation of the water": "water", "caffeine's logP": "caffeine",
            "oil of wintergreen": "oil of wintergreen", "NADH": "NADH", "dipole moment": "", "HOMO-LUMO gap": "", "Lipinski's rule": "", "the molecule": "", "none": "", " ": ""}
    assert {name: assistant._bare_name(name) for name in bare} == bare


def test_a_smiles_with_bare_ions_is_explained(monkeypatch: pytest.MonkeyPatch) -> None:
    script = Script(monkeypatch, [_tools(("descriptors", {"smiles": "Na+Cl-"}), ("descriptors", {"smiles": "C1CC"})), _says("It is a salt.")])
    salt, ring = (call["result"]["error"] for call in script.ask("How heavy is table salt?", None)["toolCalls"])
    assert "sodium chloride is [Na+].[Cl-]" in salt and "brackets" not in ring


def test_malformed_arguments_do_not_end_the_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: the server refuses a conversation with arguments that are not JSON, and the user saw its error."""
    broken = {"content": "", "finish_reason": "tool_calls", "usage": {}, "tool_calls": [{"id": "a", "name": "descriptors", "arguments": '{"smiles": "CC'}]}
    script = Script(monkeypatch, [broken, _tools(("descriptors", {})), _says(RIGHT_ANSWER)])
    result = script.ask(OWN_WORDS, _open("CCO", "ethanol"))
    sent = [call["function"]["arguments"] for m in script.sent[2] for call in m.get("tool_calls", [])]
    assert sent == ["{}", "{}"] and [call["ok"] for call in result["toolCalls"]] == [False, True]
    assert "Invalid arguments" in next(m["content"] for m in script.sent[1] if m["role"] == "tool")
    assert [assistant._arguments(text) for text in ("", "[1]", '{"level": "fast"}')] == ["{}", "{}", '{"level": "fast"}']


def test_a_long_conversation_is_shortened_to_fit(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit loop 57: after four long answers in Thai and with the results of two tools, the prompt was longer than the model's context,
    and the question ended in the server's error."""
    script = Script(monkeypatch, [_says("Oil is a mixture of hydrocarbons.")] * 2)
    script.ask("What is oil?", _open("CCO", "ethanol"))
    alone = sum(len(m["content"]) for m in script.sent[0])

    history = [{"role": ("user", "assistant")[i % 2], "content": f"{i} " + "ab " * 330} for i in range(8)]
    reserved: list[int] = []

    def overflow(messages: list[dict[str, Any]], _tools: Any, reserve: int) -> int:
        reserved.append(reserve)
        return sum(len(m["content"]) for m in messages) - (alone + 3100)

    monkeypatch.setattr(llm, "overflow", overflow)
    script.ask("What is oil?", _open("CCO", "ethanol"), history=history)
    sent = script.sent[-1]
    assert [m["content"][:1] for m in sent[1:-1]] == ["6", "7"]  # three would fit, but the first of them is an answer without its question
    assert sent[0]["role"] == "system" and sent[-1]["content"] == "What is oil?"
    assert set(reserved) == {assistant.ROOM_FOR_RESULTS}  # so that the results of the tools do not push the conversation out

    reserved.clear()
    script = Script(monkeypatch, [_says(RIGHT_ANSWER)])  # no conversation to leave out: the results are cut short
    monkeypatch.setattr(llm, "overflow", lambda messages, _tools, reserve: (reserved.append(reserve), sum(
        len(m["content"]) for m in messages if m["role"] == "tool") - 1000)[1])
    assert script.ask(DRY_RUN_PROMPT, _open("CCO", "ethanol"))["confidence"] == "high"  # the check still has the whole result
    assert 200 < len(script.sent[0][-1]["content"]) <= 1000 and set(reserved) == {0}

    script = Script(monkeypatch, [_says(RIGHT_ANSWER)])
    monkeypatch.setattr(llm, "overflow", lambda *a: 1)  # nothing helps: the prompt goes with what is left of it
    assert script.ask(DRY_RUN_PROMPT, _open("CCO", "ethanol"), history=history)["answer"] and len(script.sent[0]) == 4
    assert 200 <= len(script.sent[0][-1]["content"]) < 400


def test_the_length_of_a_prompt_is_the_servers_count(monkeypatch: pytest.MonkeyPatch) -> None:
    """In the model's own tokens and of the context that it has: a model file of the user's may have less than the app asks for."""
    asked: dict[str, Any] = {}
    replies = {"/props": b'{"default_generation_settings": {"n_ctx": 4096}}', "/apply-template": b'{"prompt": "<s>hello"}', "/tokenize": b'{"tokens": [1, 2, 3]}'}

    def request(_method: str, path: str, body: Any, timeout: float = 0) -> tuple[int, bytes]:
        asked[path] = body
        return (200, replies[path]) if path in replies else (404, b"not here")

    monkeypatch.setattr(llm, "_request", request)
    assert llm.overflow([{"role": "user", "content": "hello"}], [{"type": "function"}], 50) == 3 + llm.MAX_TOKENS + 50 - 4096
    assert asked["/apply-template"]["tools"] == [{"type": "function"}] and asked["/tokenize"] == {"content": "<s>hello"}
    for path in list(replies):  # a server that does not say: the prompt goes as it is
        kept = replies.pop(path)
        assert llm.overflow([], []) < 0
        replies[path] = kept
