"""Chemical formulas as people write them, and the molar mass that follows from one: "KMnO4", "Ca(OH)2", "CuSO₄·5H₂O", "SO4^2-"."""

from __future__ import annotations

import re
import unicodedata
from collections import Counter

from rdkit import Chem

from ..data import elements
from . import lookalikes

#: Heavy hydrogen, as in D2O.
_ISOTOPES = {"D": 2, "T": 3}
#: Groups that look like elements: "AcOH" is acetic acid and no actinium, "PrOH" propanol, "TsOH" toluenesulfonic acid, "THF" a solvent.
_GROUPS = re.compile(r"OAc|AcO|Ac2O|AcCl|OPr|PrOH|OTs|TsO|TsCl|THF")
_SUPERSCRIPT_CHARGE = re.compile(r"[⁰¹²³⁴⁵⁶⁷⁸⁹]*[⁺⁻]$|\^\{?\d*[-+−]\d*\}?$")
_PARTS = re.compile(r"[·⋅∙•・*]|(?<=[A-Za-z\d)\]])\.(?=\d*[A-Z(\[])")
_TOKEN = re.compile(r"([A-Z][a-z]?)(\d{0,6})|([(\[{])|([)\]}])(\d{0,6})")


def composition(text: str) -> dict[str, int] | None:
    """How many atoms of each element a formula has; None if it is not one, or can be read in two ways ("I3-" is three atoms, "Ca2+" one)."""
    formula = unicodedata.normalize("NFKC", _SUPERSCRIPT_CHARGE.sub("", lookalikes.latin(text.strip())))
    formula = re.sub(r"\s*\((?:aq|s|l|g)\)$", "", formula)
    if signed := re.fullmatch(r"(.*?)(\d*)[-+−]", formula):
        body, digits = signed.groups()
        if body.endswith("]"):  # "[Fe(CN)6]4-"
            digits = ""
        last = re.search(r"([A-Z][a-z]?)$", body)
        if len(digits) == 2 and last and last.group(1) not in ("C", "H"):  # "SO42-"
            formula = body + digits[0]
        elif len(digits) == 1 and last and last.group(1) == body:  # "Ca2+", but "O2-", "N3-" and "I3-" are read in both ways
            if not elements.is_metal(body):
                return None
            formula = body
        elif len(digits) < 2:  # "NH4+", "OH-"
            formula = body + digits
        else:
            return None
    if not formula or len(formula) > 200 or _GROUPS.search(formula):
        return None
    total: Counter[str] = Counter()
    for i, part in enumerate(_PARTS.split(formula)):
        multiplied = re.fullmatch(r"(\d{0,3})(.+)", re.sub(r"\s", "", part))
        if multiplied is None or (i == 0 and multiplied.group(1)):  # "2H2O" is a term of an equation
            return None
        atoms = _atoms(multiplied.group(2))
        if atoms is None:
            return None
        for symbol, n in atoms.items():
            total[symbol] += n * int(multiplied.group(1) or 1)
    return dict(total) if all(total.values()) else None


def _atoms(part: str) -> Counter[str] | None:
    levels: list[Counter[str]] = [Counter()]
    opened: list[str] = []
    at = 0
    while at < len(part):
        token = _TOKEN.match(part, at)
        if token is None:
            return None
        symbol, count, opening, closing, times = token.groups()
        if symbol:
            if symbol not in _ISOTOPES and elements.known_symbol(symbol) != symbol:
                return None
            levels[-1][symbol] += int(count or 1)
        elif opening:
            opened.append({"(": ")", "[": "]", "{": "}"}[opening])
            levels.append(Counter())
        else:
            if not opened or opened.pop() != closing:
                return None
            group = levels.pop()
            for inner, n in group.items():
                levels[-1][inner] += n * int(times or 1)
        at = token.end()
    return levels[0] if not opened else None


def _atomic_weight(symbol: str) -> float:
    if symbol in _ISOTOPES:
        return float(Chem.GetPeriodicTable().GetMassForIsotope(1, _ISOTOPES[symbol]))
    return elements.atomic_weight(symbol)


def molar_mass(atoms: dict[str, int]) -> float:
    """In g/mol, from the atomic weights of the app's periodic table, as a structure's."""
    return sum(_atomic_weight(symbol) * n for symbol, n in atoms.items())


def mass_percentages(atoms: dict[str, int]) -> dict[str, float]:
    total = molar_mass(atoms)
    return {symbol: 100 * _atomic_weight(symbol) * n / total for symbol, n in atoms.items()}
