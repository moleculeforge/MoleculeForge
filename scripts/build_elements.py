#!/usr/bin/env python3
"""Generate ``data/elements.json`` (spec 6.2) for all 118 elements.

Primary source: the ``mendeleev`` package (MIT), which aggregates IUPAC/CIAAW atomic
weights, NUBASE isotope data, Pyykkö covalent radii, Alvarez/Bondi van der Waals
radii, Shannon ionic radii, NIST ionisation energies and CRC thermophysical data.
Where independent tables showed gaps or mistakes in it, the reviewed values of
``element_values.py`` stand in its place, each with its own source.

Cross-check: ``Periodic-Table-JSON`` (Bowserinator, CC BY-SA) is downloaded at build
time only, never shipped; every numeric disagreement beyond tolerance is written to
``data/elements.crosscheck.json`` and summarised in BUILD_LOG.md.

Honesty rules (enforced here, asserted by tests):
* No value is invented. Unknown values are ``null`` with ``status: "unknown"``.
* What was calculated or estimated is labelled ``status: "predicted"``: bulk properties
  of elements with Z >= 100, of astatine and of francium, which nobody has had in
  weighable amounts, configurations from rutherfordium on, some electron affinities.

Run with: ``uv run --group data python ../scripts/build_elements.py`` from compute/.
"""

from __future__ import annotations

import itertools
import json
import math
import re
import sys
import urllib.request
from collections import Counter
from pathlib import Path
from typing import Any

import element_values as reviewed
from mendeleev import element as md_element

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "elements.json"
CROSSCHECK = ROOT / "data" / "elements.crosscheck.json"
EV_TO_KJMOL = 96.48533212331002
AVOGADRO = 6.02214076e23
PTJ_URL = "https://raw.githubusercontent.com/Bowserinator/Periodic-Table-JSON/master/PeriodicTableJSON.json"

CATEGORY = {
    "Nonmetals": "nonmetal",
    "Noble gases": "noble-gas",
    "Alkali metals": "alkali-metal",
    "Alkaline earth metals": "alkaline-earth-metal",
    "Metalloids": "metalloid",
    "Halogens": "halogen",
    "Poor metals": "post-transition-metal",
    "Transition metals": "transition-metal",
    "Lanthanides": "lanthanide",
    "Actinides": "actinide",
}

# Standard-state electrical behaviour (CRC Handbook classification of the stable
# allotrope at 298 K). Z >= 100: no bulk samples exist, so "unknown".
SEMICONDUCTORS = {"B", "Si", "Ge", "Se", "Te"}
INSULATORS = {"H", "He", "N", "O", "F", "Ne", "P", "S", "Cl", "Ar", "Br", "Kr", "I", "Xe", "Rn"}
CONDUCTOR_NONMETAL = {"C"}  # graphite, the standard-state allotrope, conducts in-plane

STATUS_PREDICTED_FROM = 100
# Elements below Z=100 that have likewise never been isolated in weighable bulk form.
NO_BULK_SAMPLE = {85, 87}

# Pauling electronegativities where mendeleev carries superseded values; Allred (1961),
# J. Inorg. Nucl. Chem. 17, 215, as tabulated in the CRC Handbook of Chemistry and Physics.
PAULING_ALLRED_1961 = {
    "Tc": 1.9, "Lu": 1.27, "W": 2.36, "Pt": 2.28, "Au": 2.54, "Hg": 2.00,
    "Tl": 1.62, "Pb": 1.87, "Bi": 2.02, "U": 1.38, "Np": 1.36,
}
# Electronegativity of these elements has never been measured; tabulated values are estimates.
PAULING_ESTIMATED = {"Fr", "Ra", "Pm", "At"}

# Density, transition temperatures, heat capacity, conductivity and electronegativity come to mendeleev from the
# CRC Handbook of Chemistry and Physics (Haynes 2014), with which they were compared.
HANDBOOK = "CRC Handbook of Chemistry and Physics (via mendeleev)"
# Notes shown under an element's values, in English; ui/src/locales/*/elements.json has them in every language.
NOTES: dict[str, dict[str, str]] = {
    "C": {"meltingPointK": "Graphite does not melt at 101.325 kPa; it sublimes near 3900 K (triple point about 4600 K at 10 MPa).",
          "boilingPointK": "Sublimation temperature region at 101.325 kPa; values in the literature range from about 3825 to 4100 K."},
    "As": {"meltingPointK": "Grey arsenic melts at its triple point (about 3.6 MPa); at 101.325 kPa it sublimes near 887 K.",
           "heatOfVaporization": "Heat of sublimation of grey arsenic."},
    "He": {"meltingPointK": "Helium does not solidify at 101.325 kPa; the value refers to about 2.5 MPa."},
    "P": {"meltingPointK": "White phosphorus."},
    "S": {"meltingPointK": "Monoclinic sulfur."},
    "Se": {"meltingPointK": "Grey (trigonal) selenium."},
    "Sn": {"meltingPointK": "White (beta) tin."},
}
NO_ANION_NOTE = "The atom does not bind an extra electron: its negative ion is not stable."
# Decay modes nobody has seen: allowed by the energies ("?" in NUBASE, a blank here), or with an upper limit only.
UNSEEN_RELATIONS = {"", "<"}


def num(value: Any) -> float | None:
    if value is None:
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def quantity(value: Any, unit: str, z: int, *, bulk: bool = False, calculated: bool = False, source: str = HANDBOOK,
             digits: int | None = None) -> dict[str, Any]:
    val = num(value)
    if val is not None:
        val = round(val, digits) if digits is not None else float(f"{val:.10g}")  # 0.0013080000000000001
    if val is None:
        status = "unknown"
    elif calculated or (bulk and (z >= STATUS_PREDICTED_FROM or z in NO_BULK_SAMPLE)):
        status = "predicted"
    else:
        status = "measured"
    return {"value": val, "unit": unit, "status": status, "source": source if val is not None else None}


def reviewed_quantity(table: dict[str, float], source: str, symbol: str, own: Any, unit: str, z: int, *,
                      digits: int | None = None) -> dict[str, Any]:
    """The value the table has for the element, with the table's source; otherwise mendeleev's."""
    if symbol in table:
        return quantity(table[symbol], unit, z, bulk=True, source=source, digits=digits)
    return quantity(own, unit, z, bulk=True, digits=digits)


def electron_affinity(symbol: str, z: int) -> dict[str, Any]:
    """None both for the atoms whose negative ion is not stable (a note says so) and for those nobody has measured."""
    measured = reviewed.ELECTRON_AFFINITY_EV.get(symbol)
    ev = measured if measured is not None else reviewed.ELECTRON_AFFINITY_CALCULATED_EV.get(symbol)
    return quantity(ev * EV_TO_KJMOL if ev is not None else None, "kJ/mol", z, digits=3, calculated=measured is None,
                    source=reviewed.ELECTRON_AFFINITY_SOURCE if measured is not None else "CRC Handbook of Chemistry and Physics")


def pauling(e: Any, symbol: str, z: int) -> dict[str, Any]:
    if symbol in PAULING_ALLRED_1961:
        return {"value": PAULING_ALLRED_1961[symbol], "unit": "Pauling", "status": "measured", "source": "Allred 1961 (CRC Handbook)"}
    record = quantity(e.en_pauling, "Pauling", z, digits=2)
    if record["value"] is not None and (symbol in PAULING_ESTIMATED or z >= STATUS_PREDICTED_FROM):
        record["status"] = "predicted"
    return record


def atomic_mass(symbol: str) -> dict[str, Any]:
    if symbol in reviewed.STANDARD_ATOMIC_WEIGHT:
        weight, uncertainty = reviewed.STANDARD_ATOMIC_WEIGHT[symbol]
        return {"value": float(weight), "uncertainty": float(uncertainty), "unit": "u", "isMassNumberOfLongestLived": False,
                "source": "IUPAC/CIAAW 2024"}
    return {"value": float(reviewed.LONGEST_LIVED[symbol]), "uncertainty": None, "unit": "u", "isMassNumberOfLongestLived": True,
            "source": "IUPAC periodic table of 4 May 2022"}


def configuration(e: Any, symbol: str, z: int) -> dict[str, Any]:
    """Every subshell with its number of electrons, a single one included ("[He] 2s1").

    The full configuration writes out the noble gas cores one by one, so that all elements have the same order.
    """
    core, _, outer = e.econf.rpartition("] ")
    outer = reviewed.OUTER_CONFIGURATION.get(symbol) or re.sub(r"(\d[spdf])(?=\s|$)", r"\g<1>1", outer)
    inner = md_element(core.lstrip("[")) if core else None
    full = f"{configuration(inner, inner.symbol, inner.atomic_number)['full']} {outer}" if inner else outer
    own = {f"{n}{subshell}{count}" for (n, subshell), count in e.ec.conf.items()}
    if symbol not in reviewed.OUTER_CONFIGURATION and set(full.split()) != own:
        raise ValueError(f"{symbol}: {full} is not {own}")
    return {"full": full, "nobleGasShorthand": f"{core}] {outer}" if core else outer,
            "status": "predicted" if z >= reviewed.CONFIGURATION_CALCULATED_FROM else "measured"}


def shell_electrons(full: str) -> list[int]:
    shells: Counter[int] = Counter()
    for shell, count in re.findall(r"(\d)[spdf](\d+)", full):
        shells[int(shell)] += int(count)
    return [shells[n] for n in sorted(shells)]


def ionisation_energies(e: Any, z: int) -> dict[str, Any]:
    """The stages from the first on, up to the first gap: mendeleev has meitnerium's fifth and eighth, but none before."""
    known = e.ionenergies or {}
    stages = itertools.takewhile(lambda stage: stage in known, itertools.count(1))
    values = [round(known[stage] * EV_TO_KJMOL, 3) for stage in stages]
    status = "unknown" if not values else "predicted" if z >= reviewed.CONFIGURATION_CALCULATED_FROM else "measured"
    return {"unit": "kJ/mol", "values": values, "status": status, "source": "NIST ASD" if values else None}


def electrical_type(symbol: str, category: str, z: int) -> dict[str, Any]:
    if z >= STATUS_PREDICTED_FROM or z in NO_BULK_SAMPLE:
        return {"value": None, "status": "unknown", "source": None}
    if symbol in SEMICONDUCTORS:
        kind = "semiconductor"
    elif symbol in INSULATORS:
        kind = "insulator"
    elif symbol in CONDUCTOR_NONMETAL or category not in ("nonmetal", "noble-gas", "halogen"):
        kind = "conductor"
    else:
        kind = "insulator"
    return {"value": kind, "status": "measured", "source": "CRC Handbook of Chemistry and Physics"}


def half_life_seconds(iso: Any) -> float | None:
    if iso.half_life is None:
        return None
    unit = (iso.half_life_unit or "s").strip()
    factors = {
        "ys": 1e-24, "zs": 1e-21, "zsec": 1e-21, "as": 1e-18, "fs": 1e-15, "ps": 1e-12, "ns": 1e-9, "us": 1e-6,
        "asec": 1e-18, "psec": 1e-12, "nsec": 1e-9, "usec": 1e-6, "ysec": 1e-24,
        "msec": 1e-3, "ms": 1e-3, "s": 1.0, "sec": 1.0, "m": 60.0, "min": 60.0, "minute": 60.0,
        "h": 3600.0, "hour": 3600.0, "d": 86400.0, "day": 86400.0,
        "y": 31556952.0, "year": 31556952.0, "kyear": 31556952e3, "Myear": 31556952e6, "Gyear": 31556952e9,
        "Tyear": 31556952e12, "Pyear": 31556952e15, "Eyear": 31556952e18, "Zyear": 31556952e21, "Yyear": 31556952e24,
        "ky": 31556952e3, "My": 31556952e6, "Gy": 31556952e9, "Ty": 31556952e12, "Py": 31556952e15, "Ey": 31556952e18,
        "Zy": 31556952e21, "Yy": 31556952e24,
    }
    factor = factors.get(unit)
    if factor is None:
        return None
    return float(iso.half_life) * factor


def decay_modes(iso: Any) -> list[str]:
    """The modes somebody has seen, in NUBASE's letters.

    Their shares are left out: mendeleev lost the powers of ten (1.64 for the 1.64e-9 percent of uranium-234 that split).
    """
    return [m.mode for m in iso.decay_modes if m.relation.strip() not in UNSEEN_RELATIONS]


def isotope_records(e: Any) -> list[dict[str, Any]]:
    given = reviewed.REPRESENTATIVE_ABUNDANCES.get(e.symbol, {})
    records = []
    for iso in sorted(e.isotopes, key=lambda i: i.mass_number):
        abundance = given.get(iso.mass_number, num(iso.abundance))
        # Every stable nucleus occurs in nature. The others without a half-life are only not measured (lithium-12).
        stable = iso.half_life is None and bool(abundance)
        records.append(
            {
                "massNumber": iso.mass_number,
                "mass": {"value": num(iso.mass), "uncertainty": num(iso.mass_uncertainty), "unit": "u"},
                "abundance": {"value": round(abundance / 100.0, 8) if abundance is not None else None, "unit": "fraction"},
                "halfLife": {"value": num(iso.half_life), "unit": iso.half_life_unit if iso.half_life is not None else None,
                             "seconds": half_life_seconds(iso), "stable": stable},
                "decayModes": [] if stable else decay_modes(iso),
                "nuclearSpin": iso.spin,
                "gFactor": num(iso.g_factor),
                "quadrupoleMomentBarn": num(iso.quadrupole_moment),
            }
        )
        isomer = reviewed.NATURAL_ISOMERS.get(e.symbol)
        if isomer and isomer["massNumber"] == iso.mass_number:
            records.append(
                {
                    "massNumber": iso.mass_number,
                    "isomer": "m",
                    "mass": {"value": isomer["mass"], "uncertainty": isomer["massUncertainty"], "unit": "u"},
                    "abundance": {"value": round(isomer["abundance"] / 100.0, 8), "unit": "fraction"},
                    "halfLife": {"value": None, "unit": None, "seconds": None, "stable": True},
                    "decayModes": [],
                    "nuclearSpin": isomer["spin"],
                    "gFactor": None,
                    "quadrupoleMomentBarn": None,
                }
            )
    return records


def transition_points(e: Any, symbol: str, z: int) -> tuple[dict[str, Any], dict[str, Any]]:
    """Melting and boiling point, of the reviewed form where the element has several (mendeleev then gives none itself)."""
    form = reviewed.TRANSITION_FORM.get(symbol)
    of = e if form is None else next(p for p in e.phase_transitions if p.allotrope == form)
    return (reviewed_quantity(reviewed.MELTING_POINT, reviewed.HEAT_SOURCE, symbol, of.melting_point, "K", z, digits=2),
            reviewed_quantity(reviewed.BOILING_POINT, reviewed.HEAT_SOURCE, symbol, of.boiling_point, "K", z, digits=2))


def density(e: Any, symbol: str, z: int) -> dict[str, Any]:
    if symbol in reviewed.CELLS:
        atoms, a, c, own_mass, source = reviewed.CELLS[symbol]
        volume = (a**3 if c is None else 3**0.5 / 2 * a * a * c) * 1e-30  # cm³
        mass = own_mass or float(reviewed.STANDARD_ATOMIC_WEIGHT.get(symbol, (reviewed.LONGEST_LIVED.get(symbol),))[0])
        return quantity(float(f"{atoms * mass / (AVOGADRO * volume):.4g}"), "g/cm³", z, source=source)
    if symbol in reviewed.DENSITY_CALCULATED:
        value, source = reviewed.DENSITY_CALCULATED[symbol]
        return quantity(value, "g/cm³", z, calculated=True, source=source)
    return quantity(e.density, "g/cm³", z, bulk=True)


def van_der_waals(e: Any, z: int) -> dict[str, Any]:
    if e.vdw_radius_alvarez is not None:
        return quantity(e.vdw_radius_alvarez, "pm", z, source="Alvarez 2013", digits=1, calculated=z >= STATUS_PREDICTED_FROM)
    if e.vdw_radius_truhlar is not None:
        return quantity(e.vdw_radius_truhlar, "pm", z, source="Mantina et al. 2009", digits=1)
    return quantity(e.vdw_radius, "pm", z, source="CRC Handbook of Chemistry and Physics", digits=1, calculated=z >= STATUS_PREDICTED_FROM)


def ionic_radii(e: Any, symbol: str) -> dict[str, Any]:
    """Shannon's radii by charge and coordination number, and those of the nine-coordinate actinide(III) ions from newer work."""
    entries = []
    for r in sorted(e.ionic_radii, key=lambda r: r.charge):
        ionic, crystal = reviewed.IONIC_RADIUS.get((symbol, r.charge, r.coordination), (r.ionic_radius, r.crystal_radius))
        ionic, crystal = round(ionic, 1), round(crystal, 1)
        # The two scales differ in the radius of the oxide ion.
        if round(crystal - ionic, 1) != (14 if r.charge > 0 else -14) and (symbol, r.charge, r.coordination) not in reviewed.IONIC_RADIUS_AS_PRINTED:
            raise SystemExit(f"{symbol}{r.charge:+d} {r.coordination}: crystal radius {crystal}, ionic radius {ionic}")
        entries.append({"charge": r.charge, "coordination": r.coordination, "spin": r.spin or None, "crystalRadius": crystal, "ionicRadius": ionic})
    newer = [r.charge == 3 and r.coordination == "IX" and symbol in reviewed.ACTINIDES for r in e.ionic_radii]
    sources = ([reviewed.IONIC_RADIUS_SOURCE] if not all(newer) else []) + ([reviewed.ACTINIDE_RADIUS_SOURCE] if any(newer) else [])
    return {"unit": "pm", "source": "; ".join(sources) or None, "entries": entries}


def oxidation_states(e: Any, symbol: str) -> dict[str, list[int]]:
    common = reviewed.OXIDATION_STATES.get(symbol) or sorted(e.oxistates or [])
    return {"common": common, "all": sorted({*common, *e.oxidation_states()})}


def crystal_structure(e: Any, symbol: str, z: int) -> dict[str, Any]:
    value = reviewed.CRYSTAL_STRUCTURE.get(symbol, e.lattice_structure)
    calculated = z >= STATUS_PREDICTED_FROM or symbol in reviewed.CRYSTAL_STRUCTURE_CALCULATED
    return {"value": value, "status": "unknown" if value is None else "predicted" if calculated else "measured"}


def notes(symbol: str) -> dict[str, str]:
    own = dict(NOTES.get(symbol, {}))
    if symbol in reviewed.NO_STABLE_ANION:
        own["electronAffinity"] = NO_ANION_NOTE
    return own


def build_element(z: int) -> dict[str, Any]:
    e = md_element(z)
    symbol = e.symbol
    category = reviewed.CATEGORY.get(symbol) or CATEGORY[e.series]
    electrons = configuration(e, symbol, z)
    allen_ev = num(e.en_allen)
    ancient = symbol in reviewed.ANCIENT
    discoverers, year = (None, None) if ancient else reviewed.DISCOVERY[symbol]
    melting, boiling = transition_points(e, symbol, z)
    # The gases, bromine and iodine are molecules: a mole of nitrogen is 28 g wherever heat is counted by the mole.
    per_mole = f" ({reviewed.DIATOMIC[symbol]})" if symbol in reviewed.DIATOMIC else ""
    unmeasured = z >= STATUS_PREDICTED_FROM
    record: dict[str, Any] = {
        "Z": z,
        "symbol": symbol,
        "name": f"element.{symbol}",
        "nameEn": e.name,
        "atomicMass": atomic_mass(symbol),
        "category": category,
        "group": int(e.group_id) if e.group_id is not None else None,
        "period": int(e.period),
        "block": e.block,
        "electronConfiguration": electrons,
        "shellElectrons": shell_electrons(electrons["full"]),
        "electronegativityPauling": pauling(e, symbol, z),
        "electronegativityAllen": {
            **quantity(allen_ev * 0.169 if allen_ev is not None else None, "Pauling units (Allen scale)", z, digits=3, calculated=unmeasured,
                       source="Mann, Meek & Allen 2000"),
            "eV": allen_ev,
        },
        "radiusCovalent": {
            "single": quantity(e.covalent_radius_pyykko, "pm", z, source="Pyykkö & Atsumi 2009", digits=1, calculated=unmeasured),
            "double": quantity(e.covalent_radius_pyykko_double, "pm", z, source="Pyykkö & Atsumi 2009", digits=1, calculated=unmeasured),
            "triple": quantity(e.covalent_radius_pyykko_triple, "pm", z, source="Pyykkö, Riedel & Patzschke 2005", digits=1, calculated=unmeasured),
        },
        "radiusVanDerWaals": van_der_waals(e, z),
        "radiusAtomic": quantity(e.atomic_radius, "pm", z, source="Slater 1964", digits=1),
        "ionicRadii": ionic_radii(e, symbol),
        "ionizationEnergies": ionisation_energies(e, z),
        "electronAffinity": electron_affinity(symbol, z),
        "oxidationStates": oxidation_states(e, symbol),
        "isotopes": isotope_records(e),
        "density": {**density(e, symbol, z),
                    "conditions": "gases at 298.15 K and 101.325 kPa; condensed phases near room temperature"},
        "meltingPointK": melting,
        "boilingPointK": boiling,
        "heatOfFusion": reviewed_quantity(reviewed.HEAT_OF_FUSION, reviewed.HEAT_SOURCE, symbol, None, "kJ/mol" + per_mole, z),
        "heatOfVaporization": reviewed_quantity(reviewed.HEAT_OF_VAPORISATION, reviewed.VAPORISATION_SOURCE, symbol, None,
                                                "kJ/mol" + per_mole, z),
        "molarHeatCapacity": reviewed_quantity(reviewed.MOLAR_HEAT_CAPACITY, reviewed.HEAT_SOURCE, symbol, e.molar_heat_capacity,
                                               "J/(mol·K)" + per_mole, z),
        "thermalConductivity": reviewed_quantity(reviewed.THERMAL_CONDUCTIVITY, reviewed.CONDUCTIVITY_SOURCE, symbol,
                                                 e.thermal_conductivity, "W/(m·K)", z),
        "electricalType": electrical_type(symbol, category, z),
        "crystalStructure": crystal_structure(e, symbol, z),
        "discoveredBy": {"value": discoverers, "knownSinceAntiquity": ancient},
        "yearDiscovered": {"value": year, "knownSinceAntiquity": ancient},
        "cpkColorHex": (e.cpk_color or e.jmol_color or "#ff1493").lower(),
        "commonUses": reviewed.COMMON_USES.get(symbol, "research").split(),
        "dipolePolarizability": quantity(e.dipole_polarizability, "a.u.", z, source="Schwerdtfeger & Nagle 2018", calculated=unmeasured),
        "notes": notes(symbol),
    }
    return record


def crosscheck(elements: list[dict[str, Any]]) -> dict[str, Any]:
    try:
        with urllib.request.urlopen(PTJ_URL, timeout=60) as resp:
            ptj = json.load(resp)["elements"]
    except Exception as exc:
        return {"status": "unavailable", "error": str(exc)}
    by_z = {item["number"]: item for item in ptj}
    fields = [
        ("atomicMass", lambda e: e["atomicMass"]["value"], "atomic_mass", 0.01),
        ("density", lambda e: e["density"]["value"], "density", 0.05),
        ("meltingPointK", lambda e: e["meltingPointK"]["value"], "melt", 0.02),
        ("boilingPointK", lambda e: e["boilingPointK"]["value"], "boil", 0.02),
        ("electronegativityPauling", lambda e: e["electronegativityPauling"]["value"], "electronegativity_pauling", 0.02),
        ("molarHeatCapacity", lambda e: e["molarHeatCapacity"]["value"], "molar_heat", 0.05),
        ("firstIonizationEnergy", lambda e: (e["ionizationEnergies"]["values"] or [None])[0], "ionization_energies", 0.01),
    ]
    discrepancies = []
    for el in elements:
        other = by_z.get(el["Z"])
        if other is None:
            discrepancies.append({"Z": el["Z"], "field": "*", "note": "missing in Periodic-Table-JSON"})
            continue
        if other.get("symbol") != el["symbol"]:
            discrepancies.append({"Z": el["Z"], "field": "symbol", "ours": el["symbol"], "theirs": other.get("symbol")})
        for field, getter, key, tol in fields:
            ours = getter(el)
            theirs = other.get(key)
            if isinstance(theirs, list):
                theirs = theirs[0] if theirs else None
            if field == "density" and theirs is not None and str(other.get("phase", "")).lower() == "gas":
                # g/L at 273.15 K (STP) -> g/cm3 at 298.15 K (ideal gas) to match our conditions
                theirs = float(theirs) / 1000.0 * 273.15 / 298.15
            if ours is None or theirs is None:
                continue
            ref = abs(float(theirs)) or 1.0
            if abs(float(ours) - float(theirs)) / ref > tol:
                discrepancies.append({"Z": el["Z"], "symbol": el["symbol"], "field": field, "ours": ours, "theirs": theirs, "tolerance": tol})
    return {"status": "ok", "source": PTJ_URL, "compared": len(elements), "discrepancies": discrepancies}


def main() -> None:
    elements = [build_element(z) for z in range(1, 119)]
    assert len(elements) == 118 and [e["Z"] for e in elements] == list(range(1, 119))
    payload = {
        "schema": "moleculeforge.elements/1",
        "generatedBy": "scripts/build_elements.py",
        "sources": {
            "primary": "mendeleev (https://github.com/lmmentel/mendeleev, MIT) aggregating IUPAC/CIAAW, NUBASE2020, NIST ASD, CRC, Pyykkö, Alvarez, Shannon",
            "reviewed": "scripts/element_values.py: electron affinities, heats, conductivities, compositions, discoveries and uses with their sources",
            "crosscheck": "Periodic-Table-JSON (build-time comparison only, not redistributed)",
        },
        "statusLegend": {
            "measured": "Experimental or evaluated value from the cited source",
            "predicted": "Calculated, estimated or extrapolated value; nobody has measured it",
            "unknown": "Not determined; deliberately left empty",
        },
        "elements": elements,
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    report = crosscheck(elements)
    CROSSCHECK.write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({OUT.stat().st_size / 1024:.0f} KiB); cross-check: {report.get('status')} "
          f"with {len(report.get('discrepancies', []))} discrepancies")


if __name__ == "__main__":
    sys.exit(main())
