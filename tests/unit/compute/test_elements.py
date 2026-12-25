"""§9.1 element-data integrity: all 118 elements, required fields present, every value with a unit
and a source, and nothing invented (unknown values are null with status "unknown").

Audit round 58 compared the whole table with independent ones and found, among others: potassium's heat of fusion, heat of
vaporisation and thermal conductivity in each other's places; mercury's heat of vaporisation at cadmium; electron affinities
up to twenty times too large (neodymium) or of ions that do not exist (helium, -19.7 eV); first ionisation energies of 4,800
and 6,300 kJ/mol for meitnerium and darmstadtium, which were their fifth and sixth; no copper(I), gold(I) or uranium(IV); 84
nuclei called stable that decay at once (lithium-12); compositions in the middle of IUPAC's ranges; neodymium found in 1925.
So the values are held to what a handbook says, and to what physics allows.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
import element_values as reviewed  # noqa: E402

DATA = json.loads((ROOT / "data" / "elements.json").read_text(encoding="utf-8"))
ELEMENTS = DATA["elements"]
BY_SYMBOL: dict[str, dict[str, Any]] = {e["symbol"]: e for e in ELEMENTS}
REQUIRED = ("Z", "symbol", "name", "nameEn", "atomicMass", "category", "period", "block", "electronConfiguration",
            "shellElectrons", "cpkColorHex", "isotopes")
QUANTITIES = ("electronegativityPauling", "electronegativityAllen", "radiusVanDerWaals", "radiusAtomic", "electronAffinity",
              "density", "meltingPointK", "boilingPointK", "heatOfFusion", "heatOfVaporization", "molarHeatCapacity",
              "thermalConductivity", "dipolePolarizability")


def test_all_118_elements_in_order() -> None:
    assert [e["Z"] for e in ELEMENTS] == list(range(1, 119))
    assert len({e["symbol"] for e in ELEMENTS}) == 118


@pytest.mark.parametrize("element", ELEMENTS, ids=lambda e: e["symbol"])
def test_required_fields_are_present(element: dict[str, Any]) -> None:
    for field in REQUIRED:
        assert element.get(field) not in (None, "", []), f"{element['symbol']}: {field} missing"
    assert element["atomicMass"]["value"] > 0 and element["atomicMass"]["unit"] == "u"
    assert element["atomicMass"]["source"]
    assert sum(element["shellElectrons"]) == element["Z"]
    assert element["electronConfiguration"]["full"]


@pytest.mark.parametrize("element", ELEMENTS, ids=lambda e: e["symbol"])
def test_every_quantity_has_unit_status_and_source(element: dict[str, Any]) -> None:
    for field in QUANTITIES:
        q = element[field]
        assert "value" in q and q.get("unit"), f"{element['symbol']}.{field} lacks a unit"
        assert q.get("status") in ("measured", "predicted", "unknown"), f"{element['symbol']}.{field}"
        if q["value"] is None:
            assert q["status"] == "unknown", f"{element['symbol']}.{field}: a missing value must be marked unknown"
        else:
            assert q.get("source"), f"{element['symbol']}.{field} has a value without a source"
    for kind in ("single", "double", "triple"):
        q = element["radiusCovalent"][kind]
        assert q.get("unit") == "pm" and q.get("status") in ("measured", "predicted", "unknown")


def test_superheavy_values_are_never_presented_as_measured() -> None:
    for element in ELEMENTS:
        if element["Z"] < 100:
            continue
        for field in ("density", "meltingPointK", "boilingPointK"):
            assert element[field]["status"] in ("predicted", "unknown"), f"{element['symbol']}.{field}"


@pytest.mark.parametrize(("symbol", "mass", "en"), [("H", 1.008, 2.20), ("C", 12.011, 2.55), ("O", 15.999, 3.44), ("Fe", 55.845, 1.83),
                                                    ("Au", 196.97, 2.54)])
def test_reference_values(symbol: str, mass: float, en: float) -> None:
    element = next(e for e in ELEMENTS if e["symbol"] == symbol)
    assert element["atomicMass"]["value"] == pytest.approx(mass, abs=0.01)
    assert element["electronegativityPauling"]["value"] == pytest.approx(en, abs=0.01)


def test_cross_check_discrepancies_are_documented() -> None:
    crosscheck = json.loads((ROOT / "data" / "elements.crosscheck.json").read_text(encoding="utf-8"))
    assert crosscheck, "the independent cross-check report ships with the data"


# --- Audit round 58: the values themselves -------------------------------------------------------------------------------
@pytest.mark.parametrize(("symbol", "field", "expected"), [
    # Typed from the CRC Handbook's own tables, not taken over from scripts/element_values.py.
    ("K", "heatOfFusion", 2.33), ("K", "heatOfVaporization", 76.9), ("K", "thermalConductivity", 102.5),
    ("Cd", "heatOfVaporization", 99.9), ("Hg", "heatOfVaporization", 59.1), ("W", "heatOfFusion", 52.3),
    ("Fe", "heatOfFusion", 13.8), ("Fe", "heatOfVaporization", 340.0), ("Cu", "thermalConductivity", 401.0),
    ("Ag", "thermalConductivity", 429.0), ("Ga", "thermalConductivity", 40.6), ("C", "thermalConductivity", 140.0),
    ("Ca", "thermalConductivity", 201.0), ("Mo", "thermalConductivity", 138.0), ("N", "heatOfVaporization", 5.57),
    ("He", "meltingPointK", 0.95), ("P", "meltingPointK", 317.3), ("S", "meltingPointK", 388.36), ("Sn", "meltingPointK", 505.08),
    ("Ga", "meltingPointK", 302.91), ("Hg", "boilingPointK", 629.8), ("Tc", "molarHeatCapacity", 24.27),
    ("Cl", "electronAffinity", 348.6), ("F", "electronAffinity", 328.2), ("Au", "electronAffinity", 222.7),
    ("Nd", "electronAffinity", 9.4), ("Tb", "electronAffinity", 12.7), ("Hf", "electronAffinity", 17.2), ("Eu", "electronAffinity", 11.2),
])
def test_values_a_handbook_gives(symbol: str, field: str, expected: float) -> None:
    quantity = BY_SYMBOL[symbol][field]
    assert quantity["value"] == pytest.approx(expected, rel=0.012)
    assert quantity["status"] == "measured"


def test_the_file_was_built_from_the_reviewed_tables() -> None:
    for field, table in (("heatOfFusion", reviewed.HEAT_OF_FUSION), ("heatOfVaporization", reviewed.HEAT_OF_VAPORISATION)):
        assert {s: e[field]["value"] for s, e in BY_SYMBOL.items() if e[field]["value"] is not None} == table
    for field, table in (("thermalConductivity", reviewed.THERMAL_CONDUCTIVITY), ("molarHeatCapacity", reviewed.MOLAR_HEAT_CAPACITY),
                         ("boilingPointK", reviewed.BOILING_POINT), ("meltingPointK", reviewed.MELTING_POINT)):
        assert {s: BY_SYMBOL[s][field]["value"] for s in table} == table
    affinities = {**reviewed.ELECTRON_AFFINITY_EV, **reviewed.ELECTRON_AFFINITY_CALCULATED_EV}
    for symbol, element in BY_SYMBOL.items():
        assert element["electronAffinity"]["value"] == (pytest.approx(affinities[symbol] * 96.48533, abs=1e-3) if symbol in affinities else None)
        assert (element["discoveredBy"]["value"], element["yearDiscovered"]["value"]) == reviewed.DISCOVERY.get(symbol, (None, None))
        assert element["discoveredBy"]["knownSinceAntiquity"] == (symbol in reviewed.ANCIENT) != (symbol in reviewed.DISCOVERY)
        assert set(element["commonUses"]) <= reviewed.USE_TAGS
        if symbol in reviewed.STANDARD_ATOMIC_WEIGHT:
            assert element["atomicMass"]["value"] == float(reviewed.STANDARD_ATOMIC_WEIGHT[symbol][0])
        else:
            assert element["atomicMass"]["isMassNumberOfLongestLived"] and element["atomicMass"]["value"] == reviewed.LONGEST_LIVED[symbol]


def test_heats_and_temperatures_fit_together() -> None:
    """Trouton: the heat of vaporisation over the boiling point is near 88 J/(mol·K), a little less for loose liquids and
    more for refractory metals. The exceptions are quantum liquids and light gases, and the elements whose vapour is made of
    molecules, counted by the mole of atoms."""
    light, molecules = {"H", "He", "Ne"}, {"P", "S", "As", "Se", "Sb", "Te"}
    for symbol, e in BY_SYMBOL.items():
        heat, boiling, melting = (e[k]["value"] for k in ("heatOfVaporization", "boilingPointK", "meltingPointK"))
        if heat and boiling:
            entropy = 1000 * heat / boiling
            low, high = (15, 65) if symbol in light else (13, 40) if symbol in molecules else (55, 141)
            assert low < entropy < high, f"{symbol}: {entropy:.1f}"
        if e["heatOfFusion"]["value"] and melting:
            assert 1.9 < 1000 * e["heatOfFusion"]["value"] / melting < 42, symbol
            assert not heat or e["heatOfFusion"]["value"] < heat, symbol
        if melting and boiling:
            assert melting < boiling or symbol == "As", symbol  # arsenic sublimes below the melting point it has under pressure


def test_heat_is_counted_by_the_mole_of_molecules_where_the_element_is_one() -> None:
    for symbol, e in BY_SYMBOL.items():
        molecule = {"H": "H₂", "N": "N₂", "O": "O₂", "F": "F₂", "Cl": "Cl₂", "Br": "Br₂", "I": "I₂"}.get(symbol)
        for field, unit in (("heatOfFusion", "kJ/mol"), ("heatOfVaporization", "kJ/mol"), ("molarHeatCapacity", "J/(mol·K)")):
            assert e[field]["unit"] == (f"{unit} ({molecule})" if molecule else unit)
    # A mole of a gas of single atoms holds 5/2 R, one of two atoms 7/2 R.
    assert BY_SYMBOL["Ar"]["molarHeatCapacity"]["value"] == pytest.approx(2.5 * 8.314463, rel=0.001)
    assert BY_SYMBOL["N"]["molarHeatCapacity"]["value"] == pytest.approx(3.5 * 8.314463, rel=0.01)


def test_ionisation_energies_begin_with_the_first() -> None:
    first = {s: e["ionizationEnergies"]["values"][0] for s, e in BY_SYMBOL.items() if e["ionizationEnergies"]["values"]}
    assert min(first, key=first.__getitem__) == "Cs" and max(first, key=first.__getitem__) == "He"
    assert min(first.values()) > 375 and max(first.values()) < 2373
    for symbol, e in BY_SYMBOL.items():
        record = e["ionizationEnergies"]
        assert record["values"] == sorted(record["values"]) and len(record["values"]) <= e["Z"], symbol
        assert record["status"] == ("unknown" if not record["values"] else "predicted" if e["Z"] >= 104 else "measured"), symbol
    assert not {"Mt", "Ds"} & set(first)


def test_electron_affinities_are_of_ions_that_exist() -> None:
    values = {s: e["electronAffinity"]["value"] for s, e in BY_SYMBOL.items() if e["electronAffinity"]["value"] is not None}
    assert all(v > 0 for v in values.values()) and max(values, key=values.__getitem__) == "Cl"
    for symbol in ("He", "Be", "N", "Ne", "Mg", "Ar", "Mn", "Zn", "Kr", "Cd", "Xe", "Yb", "Hg", "Rn"):
        assert symbol not in values and "not stable" in BY_SYMBOL[symbol]["notes"]["electronAffinity"]
    assert {s for s, e in BY_SYMBOL.items() if e["electronAffinity"]["status"] == "predicted"} == {"Tc", "Po", "Fr", "Ra", "Ac", "Og"}


def test_families_follow_the_position() -> None:
    for e in ELEMENTS:
        z, family = e["Z"], e["category"]
        assert (family == "lanthanide") == (57 <= z <= 71) and (family == "actinide") == (89 <= z <= 103), e["symbol"]
        assert (family == "noble-gas") == (z in (2, 10, 18, 36, 54, 86, 118)), e["symbol"]
        assert (family == "alkali-metal") == (e["group"] == 1 and z != 1) and (family == "alkaline-earth-metal") == (e["group"] == 2)


def test_configurations_are_written_in_one_way_and_add_up() -> None:
    cores = {f"[{s}]": BY_SYMBOL[s]["electronConfiguration"]["full"] for s in ("He", "Ne", "Ar", "Kr", "Xe", "Rn")}
    for e in ELEMENTS:
        conf = e["electronConfiguration"]
        assert re.fullmatch(r"(\[(?:He|Ne|Ar|Kr|Xe|Rn)\] )?(\d[spdf]\d+ ?)+", conf["nobleGasShorthand"]), e["symbol"]
        core, _, outer = conf["nobleGasShorthand"].rpartition("] ")
        assert conf["full"] == (f"{cores[core + ']']} {outer}" if core else outer), e["symbol"]
        shells: dict[int, int] = {}
        for shell, subshell, count in re.findall(r"(\d)([spdf])(\d+)", conf["full"]):
            assert 1 <= int(count) <= {"s": 2, "p": 6, "d": 10, "f": 14}[subshell]
            shells[int(shell)] = shells.get(int(shell), 0) + int(count)
        assert e["shellElectrons"] == [shells[n] for n in sorted(shells)] and sum(shells.values()) == e["Z"]
        assert conf["status"] == ("predicted" if e["Z"] >= 104 else "measured")
    assert BY_SYMBOL["Li"]["electronConfiguration"]["nobleGasShorthand"] == "[He] 2s1"
    assert BY_SYMBOL["Ds"]["shellElectrons"][-2:] == [16, 2] and BY_SYMBOL["Rg"]["shellElectrons"][-2:] == [17, 2]


def test_natural_isotopes_make_up_the_element() -> None:
    for symbol, e in BY_SYMBOL.items():
        natural = {i["massNumber"]: i for i in e["isotopes"] if i["abundance"]["value"]}
        assert bool(natural) != e["atomicMass"]["isMassNumberOfLongestLived"], symbol
        if not natural:
            continue
        assert sum(i["abundance"]["value"] for i in natural.values()) == pytest.approx(1, abs=1e-5), symbol
        mean = sum(i["abundance"]["value"] * i["mass"]["value"] for i in natural.values())
        assert mean == pytest.approx(e["atomicMass"]["value"], rel=1.6e-4), symbol
    # IUPAC's representative compositions (percent), typed from Pure Appl. Chem. 83, 397: not the middles of its ranges.
    for symbol, mass_number, percent in (("Li", 6, 7.59), ("B", 10, 19.9), ("C", 13, 1.07), ("H", 2, 0.0115), ("Cl", 37, 24.24),
                                         ("Br", 81, 49.31), ("Mg", 26, 11.01), ("S", 34, 4.25), ("Tl", 205, 70.48)):
        isotope = next(i for i in BY_SYMBOL[symbol]["isotopes"] if i["massNumber"] == mass_number)
        assert isotope["abundance"]["value"] == pytest.approx(percent / 100)


def test_only_nuclei_found_in_nature_are_stable() -> None:
    stable = [(e["symbol"], i["massNumber"], i.get("isomer")) for e in ELEMENTS for i in e["isotopes"] if i["halfLife"]["stable"]]
    assert len(stable) == 254 and max(a for _, a, _ in stable) == 208
    assert ("Ta", 180, "m") in stable and ("Li", 12, None) not in stable and not {"Tc", "Pm", "Bi", "U"} & {s for s, _, _ in stable}
    for e in ELEMENTS:
        for i in e["isotopes"]:
            if i["halfLife"]["stable"]:
                assert i["abundance"]["value"] and not i["decayModes"] and i["halfLife"]["seconds"] is None
    tantalum = [i for i in BY_SYMBOL["Ta"]["isotopes"] if i["massNumber"] == 180]
    assert [i["abundance"]["value"] for i in tantalum] == [None, 0.0001201] and tantalum[0]["halfLife"]["seconds"] == pytest.approx(8.154 * 3600)


def test_decay_modes_are_those_seen() -> None:
    modes = {(e["symbol"], i["massNumber"]): i["decayModes"] for e in ELEMENTS for i in e["isotopes"] if "isomer" not in i}
    assert modes["C", 14] == ["B-"] and modes["K", 40] == ["B-", "B+"] and modes["U", 235][:2] == ["A", "SF"]
    assert modes["Te", 120] == [] and modes["Bi", 209] == ["A"]
    assert "intensityPercent" not in json.dumps(DATA)  # mendeleev's are without their powers of ten


def test_oxidation_states_include_the_ones_every_textbook_names() -> None:
    for symbol, states in (("Cu", {1, 2}), ("Au", {1, 3}), ("Cr", {2, 3, 6}), ("Fe", {2, 3}), ("U", {4, 6}), ("Ti", {3, 4}), ("Mn", {2, 4, 7}),
                           ("Sn", {2, 4}), ("Pb", {2, 4}), ("Ce", {3, 4}), ("Eu", {2, 3}), ("No", {2, 3}), ("O", {-2}), ("Cl", {-1, 1, 3, 5, 7})):
        assert states <= set(BY_SYMBOL[symbol]["oxidationStates"]["common"]), symbol
    for symbol, e in BY_SYMBOL.items():
        record = e["oxidationStates"]
        assert record["common"] == sorted(set(record["common"])) and set(record["common"]) <= set(record["all"]), symbol


def test_what_was_calculated_says_so() -> None:
    for e in ELEMENTS:
        if e["Z"] >= 100:
            for q in (e["dipolePolarizability"], e["radiusVanDerWaals"], *e["radiusCovalent"].values()):
                if isinstance(q, dict):
                    assert q["status"] in ("predicted", "unknown"), e["symbol"]
        if e["symbol"] in ("At", "Fr"):  # nobody has had enough to see: density and melting point are extrapolated
            assert e["electricalType"]["value"] is None and e["density"]["status"] == e["meltingPointK"]["status"] == "predicted"
    assert BY_SYMBOL["Fr"]["crystalStructure"] == {"value": "BCC", "status": "predicted"}
    assert BY_SYMBOL["C"]["crystalStructure"]["value"] == "HEX"  # graphite, like all its other values


def test_notes_explain_a_value_or_why_there_is_none() -> None:
    english = json.loads((ROOT / "ui" / "src" / "locales" / "en" / "elements.json").read_text(encoding="utf-8"))["note"]
    for symbol, e in BY_SYMBOL.items():
        for field, note in e["notes"].items():
            assert field in e and note == english.get(symbol, {}).get(field, english["any"].get(field)), f"{symbol}.{field}"
    for symbol, field in (("C", "meltingPointK"), ("N", "electronAffinity")):
        assert BY_SYMBOL[symbol][field]["value"] is None and BY_SYMBOL[symbol]["notes"][field]


def test_ionic_radii_are_shannons() -> None:
    """The two scales differ by 14 pm, the radius of the oxide ion. mendeleev has 60 for the 68 pm of low-spin copper(III), 97 for the 107 of
    cerium(IV) with ten neighbours, and numbers like 57.49999999999999."""
    radii = {(e["symbol"], r["charge"], r["coordination"], r["spin"]): (r["ionicRadius"], r["crystalRadius"]) for e in ELEMENTS for r in e["ionicRadii"]["entries"]}
    assert len(radii) == sum(len(e["ionicRadii"]["entries"]) for e in ELEMENTS) > 450
    apart = {key: round(crystal - ionic, 1) for key, (ionic, crystal) in radii.items()}
    assert {key for key, difference in apart.items() if difference != (14.0 if key[1] > 0 else -14.0)} == {("N", 5, "III", None)}  # as printed
    assert all(round(value, 1) == value for pair in radii.values() for value in pair)
    expected = {("Cu", 3, "VI", "LS"): (54.0, 68.0), ("Ce", 4, "X", None): (107.0, 121.0), ("Na", 1, "VI", None): (102.0, 116.0), ("O", -2, "VI", None): (140.0, 126.0),
                ("Fe", 3, "VI", "HS"): (64.5, 78.5), ("Al", 3, "IV", None): (39.0, 53.0), ("Cl", -1, "VI", None): (181.0, 167.0), ("H", 1, "I", None): (-38.0, -24.0)}
    assert {key: radii[key] for key in expected} == expected
    sources = {e["symbol"]: e["ionicRadii"]["source"] for e in ELEMENTS if e["ionicRadii"]["entries"]}
    assert sources["Fe"] == sources["La"] == "Shannon 1976" and sources["Am"] == "Shannon 1976; Lundberg & Persson 2016"


def test_densities_are_those_of_the_crystal() -> None:
    """Eleven handbook values were off by 1 to 13 per cent of what the crystal's cell gives: 0.89 g/cm³ for potassium."""
    cell = {  # atoms, volume in Å³, mass of an atom
        "K": (2, 5.3269**3, 39.0983), "V": (2, 3.0272**3, 50.9415), "Ta": (2, 3.3029**3, 180.94788), "Sr": (4, 6.086**3, 87.62), "Mn": (58, 8.9116**3, 54.938),
        "C": (4, 2.4612**2 * 6.7079 * 3**0.5 / 2, 12.011), "Ru": (2, 2.7058**2 * 4.2816 * 3**0.5 / 2, 101.07), "Re": (2, 2.761**2 * 4.4584 * 3**0.5 / 2, 186.207),
        # and some that the handbook has right
        "Fe": (2, 2.8665**3, 55.845), "Cu": (4, 3.6149**3, 63.546), "Au": (4, 4.0786**3, 196.96657), "Si": (8, 5.431**3, 28.085), "Na": (2, 4.2906**3, 22.98977),
    }
    for symbol, (atoms, volume, mass) in cell.items():
        assert BY_SYMBOL[symbol]["density"]["value"] == pytest.approx(atoms * mass / (0.602214076 * volume), rel=0.01), symbol
    assert BY_SYMBOL["K"]["density"]["value"] == 0.859 and BY_SYMBOL["Hs"]["density"]["value"] < 30  # 40.7 in the tables of the 1970s


def test_the_engines_weigh_with_the_tables_weights_and_know_its_names() -> None:
    from mfcompute.data import elements

    assert {s: elements.atomic_weight(s) for s in ("H", "Ge", "Se", "V", "Tc", "Xx", "")} == {"H": 1.008, "Ge": 72.63, "Se": 78.971, "V": 50.9415, "Tc": 97.0, "Xx": 0.0, "": 0.0}
    names = {"iron": "Fe", " IRON ": "Fe", "fe": "Fe", "26": "Fe", "aluminium": "Al", "Aluminum": "Al", "caesium": "Cs", "sulphur": "S", "sulfur": "S", "Oganesson": "Og"}
    assert {name: record["symbol"] for name in names if (record := elements.named(name))} == names
    assert [name for name in ("", " ", "0", "119", "ammonium", "eisen", "irons") if elements.named(name)] == []


def test_numbers_carry_no_rounding_noise() -> None:
    for e in ELEMENTS:
        for field in QUANTITIES:
            value = e[field]["value"]
            assert value is None or len(repr(float(value)).replace("-", "").replace(".", "").lstrip("0")) <= 11, f"{e['symbol']}.{field}: {value}"
