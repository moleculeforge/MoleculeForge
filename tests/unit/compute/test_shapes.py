"""Audit loop 57: the shape around atoms the 3D generator and the force fields do not know (``chem/shapes.py``).

SF₆ opened with fluorines 1 Å apart, XeF₄ and cisplatin as something near a tetrahedron, SO₃ as a pyramid, ferrocene as a
tangle, and the drawings of cisplatin and transplatin each as the other. A sketch drawn flat stayed flat in Repair and in
every calculation.
"""

from __future__ import annotations

import itertools
import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import rdMolTransforms
from rdkit.Geometry import Point3D

from mfcompute.chem import convert, geometry, reference, shapes, validate
from mfcompute.jobs import JobContext
from mfcompute.models import Atom, Bond, Molecule

ROOT = Path(__file__).resolve().parents[3]
#: Molecules and their shapes, read by the web edition's tests too (tests/unit/lite/shapes.test.ts).
SHAPES: dict[str, dict[str, list[list[Any]]]] = json.loads((ROOT / "tests" / "fixtures" / "shapes.json").read_text(encoding="utf-8"))


def rows(table: str) -> list[list[Any]]:
    return SHAPES[table]["rows"]


#: The complexes with chelate rings or ligands held side on, by name.
COMPLEXES: dict[str, str] = {row[0]: row[1] for table in ("chelates", "sideOn") for row in rows(table)}


def read(smiles: str) -> Molecule:
    return convert.parse("smiles", smiles)[0]


def places(molecule: Molecule) -> np.ndarray:
    return np.array([(a.x, a.y, a.z) for a in molecule.atoms])


def neighbours(molecule: Molecule, i: int) -> list[int]:
    return sorted(b.b if b.a == i else b.a for b in molecule.bonds if i in (b.a, b.b))


def centre_of(molecule: Molecule, element: str) -> int:
    return max((i for i, a in enumerate(molecule.atoms) if a.el == element), key=lambda i: len(neighbours(molecule, i)))


def angle(u: np.ndarray, v: np.ndarray) -> float:
    return math.degrees(math.acos(max(-1.0, min(1.0, float(u @ v) / float(np.linalg.norm(u) * np.linalg.norm(v))))))


def angles(molecule: Molecule, element: str) -> list[float]:
    i = centre_of(molecule, element)
    p = places(molecule)
    return sorted(angle(p[a] - p[i], p[b] - p[i]) for a, b in itertools.combinations(neighbours(molecule, i), 2))


def job() -> JobContext:
    return JobContext("test", emit=lambda *_: None)


OCTAHEDRON = [90.0] * 12 + [180.0] * 3
SQUARE = [90.0] * 4 + [180.0] * 2
BIPYRAMID = [90.0] * 6 + [120.0] * 3 + [180.0]
TETRAHEDRON = [109.5] * 6


# ---------------------------------------------------------------------------
# Around one atom
# ---------------------------------------------------------------------------


#: The last one is the desktop's alone: the web edition cannot correct the MMFF94 it has.
@pytest.mark.parametrize(("smiles", "element", "expected", "tolerance"), [*rows("angles"), ("CN(F)F", "N", [101.0, 104.6, 104.6], 3)])
def test_angles_around_an_atom(smiles: str, element: str, expected: list[float], tolerance: float) -> None:
    molecule = read(smiles)
    found = angles(molecule, element)
    assert len(found) == len(expected)
    assert max(abs(a - b) for a, b in zip(found, expected, strict=True)) <= tolerance, [round(a) for a in found]
    assert not [i.code for i in validate.geometry_issues(molecule)]


@pytest.mark.parametrize(("smiles", "middle", "low", "high"), rows("middles"))
def test_which_middle_atoms_are_bent(smiles: str, middle: str, low: float, high: float) -> None:
    """Carbenes, vinyl and acyl radicals and (until audit loop 59) anions were drawn straight, sulfur diimides had no structure at
    all; CO₂, nitriles and the cations are straight."""
    molecule = read(smiles)
    p = places(molecule)
    two = [i for i, a in enumerate(molecule.atoms) if a.el == middle and len(neighbours(molecule, i)) == (3 if smiles == "C[CH2]" else 2)]
    found = [angle(p[n[0]] - p[i], p[n[1]] - p[i]) for i in two for n in [neighbours(molecule, i)]]
    assert found and all(low <= a <= high for a in found), found


def test_most_electronegative_neighbours_take_the_poles() -> None:
    molecule = read("CP(F)(F)(F)F")
    p, i = places(molecule), centre_of(molecule, "P")
    poles = next((a, b) for a, b in itertools.combinations(neighbours(molecule, i), 2) if angle(p[a] - p[i], p[b] - p[i]) > 170)
    assert {molecule.atoms[a].el for a in poles} == {"F"}
    oxide = read("O=S(F)(F)(F)F")
    p, i = places(oxide), centre_of(oxide, "S")
    poles = next((a, b) for a, b in itertools.combinations(neighbours(oxide, i), 2) if angle(p[a] - p[i], p[b] - p[i]) > 170)
    assert {oxide.atoms[a].el for a in poles} == {"F"}


# ---------------------------------------------------------------------------
# Complexes with chelate rings, and ligands held side on
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(("name", "smiles", "element", "lengths"), rows("chelates"))
def test_chelates_and_bulky_ligands(name: str, smiles: str, element: str, lengths: list[float]) -> None:
    """Every donor at its distance, none on another, and no two atoms of the ligands in each other."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, element)
    near = neighbours(molecule, i)
    assert all(lengths[0] <= np.linalg.norm(p[a] - p[i]) <= lengths[1] for a in near), [round(float(np.linalg.norm(p[a] - p[i])), 2) for a in near]
    assert angles(molecule, element)[0] > 55
    assert not [i.code for i in validate.geometry_issues(molecule)]


@pytest.mark.parametrize(("name", "smiles", "element", "measured"), rows("bites"))
def test_a_chelate_ring_sets_its_own_angle(name: str, smiles: str, element: str, measured: float) -> None:
    """The distance between the two donors is the ligand's, so the angle at the metal is the narrower the longer the metal's
    bonds. All rings of five were held at 88°, which drew the ligands out: a C–C bond of 1.64 Å in the calcium complex."""
    molecule = read(smiles)
    p, i, rd = places(molecule), centre_of(molecule, element), convert.to_rdkit(molecule)
    rings = [ring for ring in rd.GetRingInfo().AtomRings() if i in ring]
    assert rings
    for ring in rings:
        k = ring.index(i)
        assert angle(p[ring[k - 1]] - p[i], p[ring[(k + 1) % len(ring)]] - p[i]) == pytest.approx(measured, abs={"Ca": 9, "Ni": 2.5}.get(element, 5))
    carbon = [np.linalg.norm(p[b.a] - p[b.b]) for b in molecule.bonds if molecule.atoms[b.a].el == molecule.atoms[b.b].el == "C"]
    assert min(carbon) > 1.36 and max(carbon) < 1.57
    assert not [i.code for i in validate.geometry_issues(molecule)]


@pytest.mark.parametrize(("name", "smiles", "element", "measured", "off", "form"), rows("fours"))
def test_a_ring_of_four_leaves_a_metals_other_ligands_in_place(name: str, smiles: str, element: str, measured: float, off: float, form: str) -> None:
    """A square through which such a ring passes collapsed into something like a tetrahedron, and an octahedron was twisted."""
    molecule = read(smiles)
    p, rd = places(molecule), convert.to_rdkit(molecule)
    for i in (a.GetIdx() for a in rd.GetAtoms() if a.GetSymbol() == element):
        near = neighbours(molecule, i)
        own = {frozenset(ring) & frozenset(near) for ring in rd.GetRingInfo().AtomRings() if i in ring and len(ring) == 4}
        away = p[near] - p[i]
        between = {frozenset(pair): angle(p[pair[0]] - p[i], p[pair[1]] - p[i]) for pair in itertools.combinations(near, 2)}
        assert own and all(between[pair] == pytest.approx(measured, abs=off) for pair in own), [round(between[pair]) for pair in own]
        others = [between[pair] for pair in between if pair not in own]
        flat = float(np.linalg.svd(away / np.linalg.norm(away, axis=1, keepdims=True), compute_uv=False)[-1])
        if form == "tetrahedron":
            assert all(105 < a < 120 for a in others)
        else:
            assert (flat < 0.12) == (form == "square")
            assert all(84 < a < 108 or a > 164 for a in others), sorted(map(round, others))
            assert sum(a > 164 for a in others) == len(near) // 2
    assert not [i.code for i in validate.geometry_issues(molecule)]


def test_two_ligands_opposite_each_other_in_a_ring_of_four_come_together() -> None:
    """Of a metal with two neighbours, whose corners are opposite: the angle that the ring leaves, on either side."""
    assert angles(read("O=C1O[Zn]O1"), "Zn")[0] == pytest.approx(76, abs=5)  # 74 by B3LYP/def2-TZVP


@pytest.mark.parametrize("smiles", ["CN(C)C1=[S+][Ni-2]2(S1)SC(N(C)C)=[S+]2", "CN(C)C=[S+][Pt-](Cl)(Cl)Cl", "CN(C)C=[Se+][Pt-](Cl)(Cl)Cl"])
def test_nitrogen_beside_the_carbon_of_a_sulfur_donor_lies_flat(smiles: str) -> None:
    """As in the free thioamide. RDKit had it as an amine's there, across the plane of the ligand."""
    molecule = read(smiles)
    rd = convert.to_rdkit(molecule)
    for nitrogen in (a.GetIdx() for a in rd.GetAtoms() if a.GetSymbol() == "N"):
        near = neighbours(molecule, nitrogen)
        carbon = next(n for n in near if rd.GetAtomWithIdx(n).GetDegree() == 3)
        methyl = next(n for n in near if n != carbon)
        beyond = next(n for n in neighbours(molecule, carbon) if n != nitrogen)
        turn = abs(rdMolTransforms.GetDihedralDeg(rd.GetConformer(), methyl, nitrogen, carbon, beyond))
        assert min(turn, 180 - turn) < 25, round(turn)


@pytest.mark.parametrize("smiles", ["FS(F)(F)(F)(F)c1ccc[se]1", "FI(F)CC(=[Se])N", "Cl[Pd-2](c1ccc[se]1)([P+](C)(C)C)[P+](C)(C)C"])
def test_selenium_with_a_double_bond_beside_an_unusual_centre(smiles: str) -> None:
    """RDKit's UFF has no type for it, and the whole molecule stayed as the generator had left it: C–Se off by 0.11 to 0.18 Å."""
    molecule = read(smiles)
    p, rd = places(molecule), convert.to_rdkit(molecule)
    for bond in rd.GetBonds():
        a, b = bond.GetBeginAtom(), bond.GetEndAtom()
        if {a.GetSymbol(), b.GetSymbol()} == {"C", "Se"}:
            usual = reference.bond_type(bond)[2].typical
            assert float(np.linalg.norm(p[a.GetIdx()] - p[b.GetIdx()])) == pytest.approx(usual, abs=0.05)


def test_planar_macrocycles_and_opposite_donors() -> None:
    for name, element in (("zinc porphine", "Zn"), ("magnesium porphine", "Mg"), ("nickel salen", "Ni"), ("chloro(terpyridine)palladium", "Pd")):
        found = angles(read(COMPLEXES[name]), element)
        assert found[-2] > 155, (element, [round(a) for a in found])  # four in a plane: two pairs opposite each other
        assert sum(found[:4]) == pytest.approx(360, abs=3)
    crown = angles(read(COMPLEXES["potassium in 18-crown-6"]), "K")
    assert sum(a < 75 for a in crown) == 6 and sum(a > 150 for a in crown) == 3


def groups(molecule: Molecule, i: int) -> list[list[int]]:
    """The neighbours of atom ``i``, those bonded to each other together."""
    left, out = neighbours(molecule, i), []
    while left:
        group = [left.pop(0)]
        for a in group:
            for b in [b for b in neighbours(molecule, a) if b in left]:
                left.remove(b)
                group.append(b)
        out.append(group)
    return out


@pytest.mark.parametrize(("name", "smiles", "element", "sizes", "expected"), rows("sideOn"))
def test_ligands_held_side_on(name: str, smiles: str, element: str, sizes: list[int], expected: list[float]) -> None:
    """All atoms of a ring or a double bond as far from the metal, their middle at a corner of the shape, the ring flat."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, element)
    found = groups(molecule, i)
    assert sorted(map(len, found)) == sizes
    for group in found:
        if len(group) > 1:
            away = [float(np.linalg.norm(p[a] - p[i])) for a in group]
            assert max(away) - min(away) < 0.06 and 1.95 < min(away) < 2.55, away
        if len(group) > 3:
            flat = p[group] - p[group].mean(axis=0)
            assert np.linalg.svd(flat, compute_uv=False)[2] < 0.1
            assert len({round(float(np.linalg.norm(p[a] - p[b])), 1) for a, b in itertools.combinations(group, 2)}) <= 3
    middles = [p[group].mean(axis=0) - p[i] for group in found]
    between = sorted(angle(u, v) for u, v in itertools.combinations(middles, 2))
    assert max(abs(a - b) for a, b in zip(between, expected, strict=True)) < 12, [round(a) for a in between]
    assert not [i.code for i in validate.geometry_issues(molecule)]


def test_ethene_lies_across_the_plane_of_a_square() -> None:
    molecule = read(COMPLEXES["Zeise's salt"])
    p, i = places(molecule), centre_of(molecule, "Pt")
    carbons = [a for a in neighbours(molecule, i) if molecule.atoms[a].el == "C"]
    chlorides = [a for a in neighbours(molecule, i) if molecule.atoms[a].el == "Cl"]
    normal = np.cross(p[chlorides[0]] - p[i], p[chlorides[1]] - p[i])
    if np.linalg.norm(normal) < 1:
        normal = np.cross(p[chlorides[0]] - p[i], p[chlorides[2]] - p[i])
    assert min(angle(p[carbons[0]] - p[carbons[1]], normal), 180 - angle(p[carbons[0]] - p[carbons[1]], normal)) < 15


# ---------------------------------------------------------------------------
# Lengths of metals' bonds
# ---------------------------------------------------------------------------

def test_metal_bond_lengths_are_near_the_measured_ones() -> None:
    """They were 0.13 Å off on average: the sum of two radii, whatever the metal's charge and number of ligands; then 0.06 for
    those of chromium to nickel, whose electrons most ligands leave unpaired, and for the small ions of the main groups."""
    off = {}
    for smiles, metal, ligand, measured in rows("metalBonds"):
        molecule = read(smiles)
        p, i = places(molecule), centre_of(molecule, metal)
        found = [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i) if molecule.atoms[a].el == ligand]
        off[f"{metal}-{ligand} {measured}"] = float(np.mean(found)) - measured
        assert max(found) - min(found) < 0.05, smiles
    assert {name: round(d, 2) for name, d in off.items() if abs(d) > 0.17} == {}
    assert np.mean(np.abs(list(off.values()))) < 0.035


def test_iron_ii_holds_unsaturated_nitrogens_closely() -> None:
    """With its electrons paired: Fe–N is 1.97 Å in Fe(bpy)₃²⁺ and 2.2 in Fe(NH₃)₆²⁺."""
    molecule = read("[Fe-4]123([n+]4ccccc4-c4cccc[n+]14)([n+]1ccccc1-c1cccc[n+]12)[n+]1ccccc1-c1cccc[n+]13")
    p, i = places(molecule), centre_of(molecule, "Fe")
    assert [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i)] == pytest.approx([1.97] * 6, abs=0.06)


@pytest.mark.parametrize(("smiles", "element", "ligand", "expected"), rows("calculated"))
def test_small_molecules_outside_mmff94(smiles: str, element: str, ligand: str, expected: float) -> None:
    """Silicon dioxide opened bent, with bonds of 1.6 Å, and metaboric acid as an ordinary boronic acid's."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, element)
    found = [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i) if molecule.atoms[a].el == ligand]
    assert np.mean(found) == pytest.approx(expected, abs=0.045)


@pytest.mark.parametrize(("smiles", "measured"), rows("twoAtoms"))
def test_a_molecule_of_two_atoms_has_its_measured_length(smiles: str, measured: float) -> None:
    """The rules are for larger ones: sodium fluoride's bond was 0.18 Å too short, sodium hydride's 0.4."""
    first, second = places(read(smiles))
    assert np.linalg.norm(first - second) == pytest.approx(measured, abs=0.006)


@pytest.mark.parametrize(("smiles", "carbons", "expected"), rows("silyl"))
def test_carbon_on_silicon(smiles: str, carbons: int, expected: float) -> None:
    """MMFF94's softest bond gives way to a crowd: the tert-butyl group of every TBDMS ether stood 2.08 Å from its silicon."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, "Si")
    beside = [a for a in neighbours(molecule, i) if molecule.atoms[a].el == "C" and sum(molecule.atoms[k].el == "C" for k in neighbours(molecule, a)) == carbons]
    assert beside
    assert [float(np.linalg.norm(p[a] - p[i])) for a in beside] == pytest.approx([expected] * len(beside), abs=0.015)


@pytest.mark.parametrize(("smiles", "metal", "ligand", "measured"), rows("actinides"))
def test_bonds_of_actinides(smiles: str, metal: str, ligand: str, measured: float) -> None:
    """UF₆ opened with bonds of 2.11 Å, and Repair made those of the library's 0.11 Å longer."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, metal)
    found = [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i) if molecule.atoms[a].el == ligand]
    assert np.mean(found) == pytest.approx(measured, abs=0.055)


def test_bonds_to_oxo_sulfido_and_imido_ligands() -> None:
    """All were double bonds: V–O of VO²⁺ and U–O of UO₂²⁺ were 0.11 and 0.14 Å too long."""
    off = {}
    for smiles, metal, ligand, measured in rows("oxo"):
        molecule = read(smiles)
        p, i = places(molecule), centre_of(molecule, metal)
        found = [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i) if molecule.atoms[a].el == ligand]
        off[f"{smiles} {measured}"] = float(np.mean([d for d in found if d < (2.4 if ligand == "S" else 1.85)])) - measured
    assert {name: round(d, 3) for name, d in off.items() if abs(d) > 0.075} == {}
    assert np.mean(np.abs(list(off.values()))) < 0.035


def test_bonds_beside_an_oxo_or_a_nitrido_ligand_are_longer() -> None:
    """The rule shared a metal's electrons out over all its bonds alike, and uranyl's water stood 0.2 Å too near."""
    off = {}
    for smiles, metal, ligand, measured in rows("besideOxo"):
        molecule = read(smiles)
        p, i = places(molecule), centre_of(molecule, metal)
        found = [float(np.linalg.norm(p[b.a] - p[b.b])) for b in molecule.bonds  # permanganate's kind of O⁻ left out
                 if i in (b.a, b.b) and b.order == "single" and molecule.atoms[b.a + b.b - i].el == ligand and molecule.atoms[b.a + b.b - i].charge >= 0]
        off[f"{smiles} {measured}"] = float(np.mean(found)) - measured
    assert {name: round(d, 2) for name, d in off.items() if abs(d) > 0.13} == {}
    assert np.mean(np.abs(list(off.values()))) < 0.06


# ---------------------------------------------------------------------------
# Lengths where ligands lie opposite each other on a main-group atom
# ---------------------------------------------------------------------------


def bonds_to(molecule: Molecule, element: str, ligand: str) -> list[tuple[int, int]]:
    i = centre_of(molecule, element)
    return [(i, b.a + b.b - i) for b in molecule.bonds if i in (b.a, b.b) and b.order == "single" and molecule.atoms[b.a + b.b - i].el == ligand]


def test_ligands_that_share_a_pair_of_electrons_are_farther_off() -> None:
    """Triiodide opened with I₂'s bond (2.67 Å, measured 2.92), PhI(OAc)₂ with bonds 0.26 Å too short."""
    off = {}
    for smiles, element, ligand, measured in rows("opposite"):
        molecule = read(smiles)
        p = places(molecule)
        off[smiles] = float(np.mean([np.linalg.norm(p[i] - p[j]) for i, j in bonds_to(molecule, element, ligand)])) - measured
    assert {name: round(d, 3) for name, d in off.items() if abs(d) > 0.11} == {}
    assert np.mean(np.abs(list(off.values()))) < 0.045


@pytest.mark.parametrize(("rule", "smiles", "element", "ligand", "measured"), rows("rules"), ids=[row[0] for row in rows("rules")])
def test_each_rule_for_a_bond_s_length_is_needed(rule: str, smiles: str, element: str, ligand: str, measured: float) -> None:
    """The limits above are wide enough for any one of the rules to go missing: WF₆ would be 0.08 Å off, SnS₄⁴⁻ 0.14 and the
    Te–C bonds of (C₆H₅)₂TeCl₂ 0.27."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, element)
    found = [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i) if molecule.atoms[a].el == ligand]
    assert np.mean(found) == pytest.approx(measured, abs=0.05), rule


@pytest.mark.parametrize(("smiles", "element", "measured"), rows("oxides"))
def test_oxygen_on_a_halogen_or_on_xenon(smiles: str, element: str, measured: list[float]) -> None:
    """A perchlorate on copper opened with Cl–O bonds of 1.90 to 1.96 Å; those of chlorate, bromate, periodate and xenon trioxide
    were 0.1 Å too long, in the reports as well."""
    molecule = read(smiles)
    p, i = places(molecule), centre_of(molecule, element)
    found = sorted(float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i) if molecule.atoms[a].el == "O")
    assert found == pytest.approx(measured, abs=0.045)
    assert all(row["withinRange"] for row in geometry.geometry_tables(convert.to_rdkit(molecule))["bondTable"])


@pytest.mark.parametrize(("smiles", "element", "end", "measured"), rows("sharing"))
def test_atoms_that_share_a_charge_are_equally_far(smiles: str, element: str, end: str, measured: float) -> None:
    """Carbonate opened with one C–O bond of 1.21 Å and two of 1.39, ozone with bonds of 1.21 and 1.36, and the two halves of
    copper's acetylacetonate, which could change places, with C–O bonds of 1.21 and 1.39."""
    molecule, p = read(smiles), places(read(smiles))
    found = [float(np.linalg.norm(p[b.a] - p[b.b])) for b in molecule.bonds if sorted((molecule.atoms[b.a].el, molecule.atoms[b.b].el)) == sorted((element, end))]
    assert len(found) > 1
    assert max(found) - min(found) < 0.02
    assert found == pytest.approx([measured] * len(found), abs=0.03)
    assert all(row["withinRange"] for row in geometry.geometry_tables(convert.to_rdkit(molecule))["bondTable"])


@pytest.mark.parametrize(("name", "smiles", "metal", "measured", "apart"), rows("wheels"), ids=[row[0] for row in rows("wheels")])
def test_carboxylates_hold_two_metals_like_a_paddle_wheel(name: str, smiles: str, metal: str, measured: float, apart: list[float]) -> None:
    """Rhodium acetate opened with its metals 3.7 Å apart and angles of 80 to 132° between its oxygens."""
    molecule = read(smiles)
    p = places(molecule)
    one, other = (i for i, a in enumerate(molecule.atoms) if a.el == metal)
    assert apart[0] < np.linalg.norm(p[one] - p[other]) < apart[1]
    for i in (one, other):
        around = [a for a in neighbours(molecule, i) if molecule.atoms[a].charge == 0 or any(molecule.atoms[k].el == "C" for k in neighbours(molecule, a))]
        assert [float(np.linalg.norm(p[a] - p[i])) for a in around] == pytest.approx([measured] * 4, abs=0.06)
        assert sorted(angle(p[a] - p[i], p[b] - p[i]) for a, b in itertools.combinations(around, 2)) == pytest.approx(SQUARE, abs=12)
    for b in molecule.bonds:
        ends = {molecule.atoms[b.a].el, molecule.atoms[b.b].el}
        if ends in ({"C", "O"}, {"C", "H"}):
            assert np.linalg.norm(p[b.a] - p[b.b]) == pytest.approx(1.27 if "O" in ends else 1.10, abs=0.04), ends


@pytest.mark.parametrize("smiles", [row[0] for row in rows("dithiolates")])
def test_the_rings_of_dithiolates_lie_flat(smiles: str) -> None:
    """UFF turns whatever stands on an unsaturated carbon's sulfur out of the plane, and folded them by 35°."""
    rd = convert.to_rdkit(read(smiles))
    turns = [abs(rdMolTransforms.GetDihedralDeg(rd.GetConformer(), *match)) for match in rd.GetSubstructMatches(Chem.MolFromSmarts("[S,C,c]~[C,c;X3]-[S;X2]-[!#6]"))]
    assert turns
    assert max(min(t, 180 - t) for t in turns) < 16


@pytest.mark.parametrize(("smiles", "end", "expected"), rows("carbenes"))
def test_a_carbenes_bonds_are_partly_double(smiles: str, end: str, expected: float) -> None:
    """CF₂ opened with bonds of 1.38 Å and an N-heterocyclic carbene with 1.46, as long as plain single ones."""
    molecule = read(smiles)
    carbene = next(a.GetIdx() for a in convert.to_rdkit(molecule).GetAtoms() if reference.is_carbene(a))
    for m in (molecule, geometry.quick_relax(molecule, job())):
        p = places(m)
        found = [float(np.linalg.norm(p[carbene] - p[n])) for n in neighbours(m, carbene) if m.atoms[n].el == end]
        assert found == pytest.approx([expected] * len(found), abs=0.03)
        assert found
        assert all(row["withinRange"] for row in geometry.geometry_tables(convert.to_rdkit(m))["bondTable"])


def test_what_lends_a_carbene_its_lone_pair_lies_flat() -> None:
    assert sum(angles(read("CN(C)[C]N(C)C"), "N")) > 355


@pytest.mark.parametrize("smiles", ["[C]=C", "[C]=CC", "[C]=C(C)C", "[C]=C1CCCC1"])
def test_the_end_of_a_double_bond_is_no_isocyanides(smiles: str) -> None:
    """Vinylidene has 1.30 Å. MMFF94 takes its carbon for an isocyanide's and gave it a C=C of 1.54."""
    molecule = read(smiles)
    p = places(molecule)
    double = next(b for b in molecule.bonds if b.order == "double")
    assert float(np.linalg.norm(p[double.a] - p[double.b])) == pytest.approx(1.31, abs=0.03)


def test_a_hydrogen_that_is_not_drawn_counts() -> None:
    """Perchloric acid's long bond is right without its hydrogen, too."""
    molecule = read("O[Cl+3]([O-])([O-])[O-]")
    hydrogen = centre_of(molecule, "H")
    assert hydrogen == len(molecule.atoms) - 1
    molecule.atoms[neighbours(molecule, hydrogen)[0]].hCount = 1
    molecule.atoms.pop()
    molecule.bonds = [b for b in molecule.bonds if hydrogen not in (b.a, b.b)]
    assert all(row["withinRange"] for row in geometry.geometry_tables(convert.to_rdkit(molecule))["bondTable"])


def test_perchlorate_opens_where_mmff94_has_it() -> None:
    """Held in shape instead, as other halogens are, its bonds were 0.02 Å longer than Minimise leaves them."""
    molecule = read("[O-][Cl+3]([O-])([O-])[O-]")
    p, i = places(molecule), centre_of(molecule, "Cl")
    assert [float(np.linalg.norm(p[a] - p[i])) for a in neighbours(molecule, i)] == pytest.approx([1.45] * 4, abs=0.005)


@pytest.mark.parametrize(("smiles", "element", "ligand", "measured"), rows("opposite"))
def test_the_measured_lengths_are_within_the_range_for_their_kind(smiles: str, element: str, ligand: str, measured: float) -> None:
    """Repair's table called the measured bonds of I₃⁻, ICl₄⁻, TeCl₆²⁻ and (CH₃)₂SeCl₂ wrong."""
    molecule = read(smiles)
    p = places(molecule)
    for i, j in bonds_to(molecule, element, ligand):  # the ligand's atom alone is moved: only its bond to the centre counts
        atom = molecule.atoms[j]
        atom.x, atom.y, atom.z = (float(x) for x in p[i] + (p[j] - p[i]) * measured / np.linalg.norm(p[j] - p[i]))
    table = geometry.geometry_tables(convert.to_rdkit(molecule))["bondTable"]
    row = next(r for r in table if r["type"] == "–".join(sorted((element, ligand))))
    assert row["withinRange"] and row["reference"]["low"] <= measured <= row["reference"]["high"], row


def test_an_ordinary_atom_s_bonds_are_as_usual() -> None:
    found = {}
    for smiles in ("OS(O)(=O)=O", "[O-]Cl(=O)(=O)=O", "F[B-](F)(F)F", "[CH3-]", "C[NH-]", "CS(C)=O", "FP(F)F", "II", "FS(F)(F)(F)(F)F",
                   "C[I+]C", "O=P(Cl)(Cl)Cl", "O=[Xe](=O)=O"):
        rd = convert.to_rdkit(read(smiles))
        found[smiles] = max(max(shapes.longer(b.GetBeginAtom(), b.GetEndAtom()), shapes.longer(b.GetEndAtom(), b.GetBeginAtom())) for b in rd.GetBonds())
    assert found == dict.fromkeys(found, 0.0)
    rd = Chem.MolFromSmiles("I[I-2]I", sanitize=False)  # nothing left to share: no division by it
    centre = rd.GetAtomWithIdx(1)
    assert shapes.longer(centre, centre.GetNeighbors()[0]) == pytest.approx(0.37 * math.log(3))


# ---------------------------------------------------------------------------
# Which ligand is where: stated, or shown by a drawing
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("smiles", "chlorides"), rows("arrangements"))
def test_a_stated_arrangement_is_built(smiles: str, chlorides: float) -> None:
    molecule = read(smiles)
    p, i = places(molecule), next(k for k, a in enumerate(molecule.atoms) if a.el in ("Pt", "Co"))
    a, b = [k for k, atom in enumerate(molecule.atoms) if atom.el == "Cl"]
    assert angle(p[a] - p[i], p[b] - p[i]) == pytest.approx(chlorides, abs=6)
    assert read(molecule.meta.smiles).meta.smiles == molecule.meta.smiles == convert.annotate(molecule).meta.smiles


End = tuple[str, float, int]  # element, direction in the drawing (°), wedge (1: towards the reader, 6: away)


def drawing(centre: str, ends: list[End], charges: dict[int, int] | None = None, extra: list[tuple[str, float, float]] | None = None,
            bonds: list[tuple[int, int]] | None = None, v3000: bool = False) -> str:
    rows = [(centre, 0.0, 0.0), *((el, 1.5 * math.cos(math.radians(a)), 1.5 * math.sin(math.radians(a))) for el, a, _ in ends), *(extra or [])]
    links = [(1, k, wedge) for k, (_, _, wedge) in enumerate(ends, 2)] + [(a, b, 0) for a, b in bonds or []]
    signs = charges or {}
    if v3000:
        atoms = [f"M  V30 {k} {el} {x:.4f} {y:.4f} 0 0" + (f" CHG={signs[k - 1]}" if k - 1 in signs else "") for k, (el, x, y) in enumerate(rows, 1)]
        lines = [f"M  V30 {k} 1 {a} {b}" + ({1: " CFG=1", 6: " CFG=3"}.get(w, "")) for k, (a, b, w) in enumerate(links, 1)]
        return "\n".join(["x", "     TEST            2D", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", f"M  V30 COUNTS {len(rows)} {len(links)} 0 0 0",
                          "M  V30 BEGIN ATOM", *atoms, "M  V30 END ATOM", "M  V30 BEGIN BOND", *lines, "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""])
    return ("x\n     TEST            2D\n\n" + f"{len(rows):3d}{len(links):3d}  0  0  0  0  0  0  0  0999 V2000\n"
            + "".join(f"{x:10.4f}{y:10.4f}{0:10.4f} {el:<3} 0  0  0  0  0  0  0  0  0  0  0  0\n" for el, x, y in rows)
            + "".join(f"{a:3d}{b:3d}  1{w:3d}\n" for a, b, w in links) + "".join(f"M  CHG  1{i + 1:4d}{q:4d}\n" for i, q in signs.items()) + "M  END\n")


def octahedron(elements: str, wedges: bool = True, mirror: bool = False) -> list[End]:
    """Six ligands as chemists draw them: one up, one down, two in front and two behind."""
    where = [(90, 0), (-90, 0), (210, 1), (330, 1), (150, 6), (30, 6)]
    return [(el, a, 0 if not wedges else {1: 6, 6: 1, 0: 0}[w] if mirror else w) for el, (a, w) in zip(elements.split(), where, strict=True)]


@pytest.mark.parametrize(("name", "text", "opposite"), rows("drawings"), ids=[row[0] for row in rows("drawings")])
def test_a_flat_drawing_says_which_ligands_are_opposite(name: str, text: str, opposite: list[list[int]]) -> None:
    molecule = convert.parse("mol", text)[0]
    p = places(molecule)
    found = [[a, b] for a, b in itertools.combinations(neighbours(molecule, 0), 2) if angle(p[a] - p[0], p[b] - p[0]) > 150]
    assert found == opposite
    assert np.ptp(p[:, 2]) > 0.3 or len(neighbours(molecule, 0)) == 4


def test_isomers_drawn_beside_each_other_stay_themselves() -> None:
    """They have one SMILES, and like molecules are built only once."""
    text = {row[0]: row[1] for row in rows("drawings")}
    trans, cis = (Chem.MolFromMolBlock(text[name], sanitize=False) for name in ("transplatin", "cisplatin"))
    molecule = convert.parse("mol", Chem.MolToMolBlock(Chem.CombineMols(trans, cis, Point3D(6, 0, 0)), kekulize=False))[0]
    p = places(molecule)
    chlorine = [[a for a in neighbours(molecule, i) if molecule.atoms[a].el == "Cl"] for i in (0, 5)]
    assert [round(angle(p[a] - p[i], p[b] - p[i]), -1) for i, (a, b) in zip((0, 5), chlorine, strict=True)] == [180, 90]


@pytest.mark.parametrize("v3000", [False, True])
def test_wedges_give_the_handedness(v3000: bool) -> None:
    charges = {0: -2, 5: 1, 6: 1}
    one, other = (convert.parse("mol", drawing("Co", octahedron("F Cl Br I N P", mirror=mirror), charges, v3000=v3000))[0] for mirror in (False, True))
    hands = []
    for molecule in (one, other):
        p = places(molecule)
        hands.append(float(np.linalg.det([p[1] - p[0], p[3] - p[0], p[4] - p[0]])))
    # Up, then front left, then front right: seen from the front a right-handed triple.
    assert hands[0] > 1 and hands[1] < -1
    assert convert.annotate(one).meta.smiles != convert.annotate(other).meta.smiles


def test_what_a_drawing_does_not_say() -> None:
    """A sulfate drawn with right angles is a tetrahedron, PF₃Cl₂ has its fluorines at the poles wherever they are drawn."""
    sulfate = convert.parse("mol", drawing("S", [("O", 0, 0), ("O", 90, 0), ("C", 180, 0), ("C", 270, 0)], {0: 2, 1: -1, 2: -1}))[0]
    assert "@" not in sulfate.meta.smiles
    assert max(angles(sulfate, "S")) < 130
    zincate = convert.parse("mol", drawing("Zn", [("Cl", a, 0) for a in (0, 90, 180, 270)], {0: -2}))[0]
    assert max(angles(zincate, "Zn")) < 113
    phosphorane = convert.parse("mol", drawing("P", [("Cl", 90, 0), ("Cl", 270, 0), ("F", 180, 0), ("F", 330, 1), ("F", 30, 6)]))[0]
    p = places(phosphorane)
    poles = [(a, b) for a, b in itertools.combinations(range(1, 6), 2) if angle(p[a] - p[0], p[b] - p[0]) > 170]
    assert [{phosphorane.atoms[a].el for a in pair} for pair in poles] == [{"F"}]


# ---------------------------------------------------------------------------
# Sketches: flat coordinates of molecules that are not flat
# ---------------------------------------------------------------------------


def flat(centre: str, ligand: str, n: int, *, charge: int = 0, length: float = 1.5, order: str = "single") -> Molecule:
    """What the 2D canvas holds after drawing: every atom at z = 0."""
    atoms = [Atom(i=0, el=centre, x=0, y=0, z=0, charge=charge)]
    atoms += [Atom(i=k + 1, el=ligand, x=length * math.cos(2 * math.pi * k / n + 0.2), y=length * math.sin(2 * math.pi * k / n + 0.2), z=0) for k in range(n)]
    return convert.annotate(Molecule(id="sketch", atoms=atoms, bonds=[Bond(a=0, b=k + 1, order=order) for k in range(n)]))  # type: ignore[arg-type]


SKETCHES = [("C", "F", 4, 0, TETRAHEDRON, 1.36), ("P", "Cl", 4, 1, TETRAHEDRON, 1.95), ("Ti", "Cl", 4, 0, TETRAHEDRON, 2.17), ("S", "F", 6, 0, OCTAHEDRON, 1.56), ("P", "F", 5, 0, BIPYRAMID, 1.55)]


@pytest.mark.parametrize(("centre", "ligand", "n", "charge", "expected", "length"), SKETCHES)
def test_a_flat_sketch_gets_its_shape(centre: str, ligand: str, n: int, charge: int, expected: list[float], length: float) -> None:
    """In live physics, in Repair, and before a calculation: no force leads out of a plane, and Repair called some "already optimal"."""
    sketch = flat(centre, ligand, n, charge=charge)
    assert shapes.is_drawing(convert.to_rdkit(sketch))
    relaxed = geometry.quick_relax(sketch, job())
    prepared = convert.from_rdkit(convert.with_hydrogens(convert.to_rdkit(sketch)))
    repaired = geometry.repair(sketch, refine="fast", force_field="auto", ctx=job())
    for molecule in (relaxed, prepared, repaired["molecule"]):
        found = angles(molecule, centre)
        assert max(abs(a - b) for a, b in zip(found, expected, strict=True)) < 6, [round(a) for a in found]
        p = places(molecule)
        assert np.mean([np.linalg.norm(p[a] - p[0]) for a in neighbours(molecule, 0)]) == pytest.approx(length, abs=0.2)  # UFF's are long
    assert repaired["status"] == "repaired"


def test_a_relaxed_sketch_stays_where_it_was_drawn() -> None:
    sketch = flat("S", "F", 6)
    moved = sketch.model_copy(update={"atoms": [a.model_copy(update={"x": a.x + 20, "y": a.y - 7}) for a in sketch.atoms]})
    middle = places(geometry.quick_relax(moved, job())).mean(axis=0)
    assert np.linalg.norm(middle - (20, -7, 0)) < 0.5


def test_a_square_complex_and_flat_molecules_are_no_sketches() -> None:
    for molecule in (flat("Pt", "Cl", 4, charge=-2, length=2.3), flat("Xe", "F", 4, length=1.95), flat("B", "F", 3, length=1.3), flat("Fe", "Cl", 3, length=2.1)):
        rd = convert.to_rdkit(molecule)
        assert not shapes.is_drawing(rd) and not shapes.misshapen(rd)
    for smiles in ("c1ccccc1", "NC(N)=O", "C=C", "O=C=O", "O"):
        assert not shapes.is_drawing(convert.to_rdkit(read(smiles)))
    assert shapes.is_drawing(convert.to_rdkit(convert.parse("smiles", "C1CCCCC1", embed3d=False)[0]))


def test_hydrogens_are_added_where_no_force_field_can_place_them() -> None:
    """"Add hydrogens" on a sketch of cisplatin did nothing."""
    sketch = convert.parse("smiles", "[NH3+][Pt-2]([NH3+])(Cl)Cl", embed3d=False)[0]
    done = geometry.quick_relax(sketch, job(), add_hydrogens=True)
    assert sum(a.el == "H" for a in done.atoms) == 6
    assert not [i.code for i in validate.geometry_issues(done)]


def test_no_library_molecule_passes_for_a_sketch() -> None:
    library = json.loads((ROOT / "data" / "molecules" / "library.json").read_text(encoding="utf-8"))["molecules"]
    marked = []
    for entry in library:
        molecule = Molecule.model_validate(entry["molecule"])
        rd = convert.to_rdkit(molecule)
        if shapes.is_drawing(rd) or shapes.misshapen(rd):
            marked.append(molecule.name)
    assert marked == []


#: The uranium hexafluoride of earlier releases' library: two fluorines 30° apart, which Repair called "already optimal".
OLD_UF6 = [(0.079796, -0.000262, 0.276681), (0.959697, -0.866726, -1.430573), (1.807187, -1.389841, 0.200778), (-1.239232, 1.508646, -0.320765),
           (-1.642762, 1.032738, 0.545644), (-1.45974, -1.64302, 0.696294), (1.495056, 1.358464, 0.031942)]


def test_a_structure_with_ligands_on_each_other_is_made_again() -> None:
    old = flat("U", "F", 6)
    heap = old.model_copy(update={"atoms": [a.model_copy(update=dict(zip("xyz", at, strict=True))) for a, at in zip(old.atoms, OLD_UF6, strict=True)]})
    assert "CLASH" in {i.code for i in validate.geometry_issues(heap)}
    result = geometry.repair(heap, refine="fast", force_field="auto", ctx=job())
    for molecule in (result["molecule"], geometry.quick_relax(heap, job())):
        assert max(abs(a - b) for a, b in zip(angles(molecule, "U"), OCTAHEDRON, strict=True)) < 3
    assert result["status"] == "repaired"


@pytest.mark.parametrize(("smiles", "planar", "pyramid", "open_"), [
    ("O=S(=O)=O", True, False, False), ("O=P(=O)[O-]", True, False, False), ("C[Si+](C)C", True, False, False), ("CS(C)=O", False, False, False), ("CP(C)C", False, True, False),
    ("N", False, True, False), ("NC=O", False, False, False), ("NB", False, False, False), ("[CH3-]", False, True, True), ("[CH3+]", False, False, False), ("[CH3]", False, False, False),
    ("C=[CH]", False, False, True), ("CN1C=CN(C)[C]1", False, False, True), ("CC#N", False, False, False),
    ("C=[CH-]", False, False, True), ("C[C-]=O", False, False, True), ("C=[CH+]", False, False, False), ("C[C+]=O", False, False, False), ("CC#[C-]", False, False, False), ("c1cccc[c-]1", False, False, False),
])
def test_what_kind_of_centre_an_atom_is(smiles: str, planar: bool, pyramid: bool, open_: bool) -> None:
    rd = Chem.AddHs(Chem.MolFromSmiles(smiles))
    found = tuple(any(rule(a) for a in rd.GetAtoms() if a.GetSymbol() != "H" and (a.GetDegree() == 3 or rule is shapes.open_carbon))
                  for rule in (shapes.trigonal, shapes.pyramid, shapes.open_carbon))
    assert found[0] == planar and found[2] == open_
    if smiles in ("CP(C)C", "N", "NC=O", "NB", "[CH3-]", "[CH3+]", "[CH3]"):
        assert found[1] == pyramid
