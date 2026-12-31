"""Audit loop 57: bonds in which an atom gives a metal both electrons (``chem/donors.py``).

Files write them as they please, and opening one gave ammonia's nitrogen a valence error, a phosphine an extra hydrogen,
and ferrocene ten carbons with too many bonds. Whatever the file says, molecules here hold them in one way.
"""

from __future__ import annotations

import pytest
from rdkit import Chem

from mfcompute.chem import convert, validate
from mfcompute.models import Molecule
from mfcompute.rpc import RpcError

S, D, T, A = 1, 2, 3, 4


def read(text: str, fmt: str = "smiles") -> Molecule:
    return convert.parse(fmt, text, embed3d=False)[0]


def charge(molecule: Molecule) -> int:
    return sum(a.charge for a in molecule.atoms)


def mol_file(atoms: list[str], bonds: list[tuple[int, int, int]], charges: dict[int, int] | None = None, v3000: bool = False) -> str:
    """A MOL file with its atoms on a spiral in space (atoms and charges counted from 1)."""
    places = [(1.7 * (k % 5) - 3, 1.9 * (k // 5) - 2, 0.7 * k) for k in range(len(atoms))]
    if v3000:
        rows = [f"M  V30 {k} {el} {x} {y} {z} 0" for k, (el, (x, y, z)) in enumerate(zip(atoms, places, strict=True), 1)]
        links = [f"M  V30 {k} {order} {a} {b}" for k, (a, b, order) in enumerate(bonds, 1)]
        return "\n".join(["x", "     TEST            3D", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB",
                          f"M  V30 COUNTS {len(atoms)} {len(bonds)} 0 0 0", "M  V30 BEGIN ATOM", *rows, "M  V30 END ATOM", "M  V30 BEGIN BOND",
                          *links, "M  V30 END BOND", "M  V30 END CTAB", "M  END", ""])
    rows = [f"{x:10.4f}{y:10.4f}{z:10.4f} {el:<3} 0  0  0  0  0  0  0  0  0  0  0  0" for el, (x, y, z) in zip(atoms, places, strict=True)]
    links = [f"{a:3d}{b:3d}{order:3d}  0" for a, b, order in bonds]
    signs = [f"M  CHG  1{atom:4d}{value:4d}" for atom, value in (charges or {}).items()]
    return "\n".join(["x", "     TEST            3D", "", f"{len(atoms):3d}{len(bonds):3d}  0  0  0  0  0  0  0  0999 V2000", *rows, *links, *signs, "M  END", ""])


CISPLATIN = "[NH3+][Pt-2]([NH3+])([Cl])[Cl]"
CARBONYL = "O=[C]=[Fe](=[C]=O)(=[C]=O)(=[C]=O)=[C]=O"


@pytest.mark.parametrize(("text", "formula", "smiles"), [
    # Ammonia, however the bond and its charges are written: plain, as an arrow, with the ions' charges, with those kept here.
    ("[H]N([H])([H])[Pt](Cl)(Cl)N([H])([H])[H]", "H6Cl2N2Pt", CISPLATIN),
    ("N->[Pt](Cl)(Cl)<-N", "H6Cl2N2Pt", CISPLATIN),
    ("[NH3]->[Pt+2]([Cl-])([Cl-])<-[NH3]", "H6Cl2N2Pt", CISPLATIN),
    ("[NH3+][Pt-2](Cl)(Cl)[NH3+]", "H6Cl2N2Pt", CISPLATIN),
    ("N~[Pt](~N)(Cl)Cl", "H6Cl2N2Pt", CISPLATIN),
    # A phosphine and a thioether gained a hydrogen each; a phosphine oxide's phosphorus has a valence to spare.
    ("Cl[Pt]1(Cl)S(C)CCS1C", "C4H10Cl2PtS2", "C[S+]1CC[S+](C)[Pt-2]1([Cl])[Cl]"),
    ("FP(F)(F)[Ni](P(F)(F)F)(P(F)(F)F)P(F)(F)F", "F12NiP4", "F[P+](F)(F)[Ni-4]([P+](F)(F)F)([P+](F)(F)F)[P+](F)(F)F"),
    ("O=P(C)(C)[Pd]Cl", "C2H6ClOPPd", "C[P](C)(=O)[Pd][Cl]"),
    ("CS[Hg]SC", "C2H6HgS2", "C[S][Hg][S]C"),
    # The nitrogen of pyridine gives its lone pair; that of pyrrole, imidazole's N-H and a pyrazolate's have none to give.
    ("Cl[Pt](Cl)(n1ccccc1)n1ccccc1", "C10H10Cl2N2Pt", "[Cl][Pt-2]([Cl])([n+]1ccccc1)[n+]1ccccc1"),
    ("Cl[Pt](Cl)(N1=CC=CC=C1)N1=CC=CC=C1", "C10H10Cl2N2Pt", "[Cl][Pt-2]([Cl])([n+]1ccccc1)[n+]1ccccc1"),
    ("Cl[Zn](Cl)(n1cc[nH]c1)n1cc[nH]c1", "C6H8Cl2N4Zn", "[Cl][Zn-2]([Cl])([n+]1cc[nH]c1)[n+]1cc[nH]c1"),
    ("Cl[Zn]n1cccn1", "C3H3ClN2Zn", "[Cl][Zn][n]1cccn1"),
    ("Cl[Pd](Cl)(n1ccsc1)n1ccsc1", "C6H6Cl2N2PdS2", "[Cl][Pd-2]([Cl])([n+]1ccsc1)[n+]1ccsc1"),
    # Chelates: the ring that bipyridine closes with its metal is no aromatic five-membered ring.
    ("Cl[Pd]1(Cl)[n]2ccccc2-c2cccc[n]12", "C10H8Cl2N2Pd", "[Cl][Pd-2]1([Cl])[n+]2ccccc2-c2cccc[n+]21"),
    ("Cl[Pd]12n3ccccc3-c3cccc(n31)-c1ccccn12", "C15H11ClN3Pd", "[Cl][Pd-3]12[n+]3ccccc3-c3cccc([n+]31)-c1cccc[n+]12"),
    ("O=C1O[Zn]n2ccccc12", "C6H4NO2Zn", "O=C1[O][Zn-][n+]2ccccc21"),
    # Halides between two metals give each a pair; both rings of a dimer come out alike.
    ("Cl[Al]1(Cl)Cl[Al](Cl)(Cl)Cl1", "Al2Cl6", "[Cl][Al-]1([Cl])[Cl+][Al-]([Cl])([Cl])[Cl+]1"),
    ("Cl1[Rh]Cl[Rh]1", "Cl2Rh2", "[Cl+]1[Rh-][Cl+][Rh-]1"),
    # Carbon monoxide in three spellings, an isocyanide, a cyanide (an anion, which has an electron for the bond), a nitrosyl.
    ("O#C[Fe](C#O)(C#O)(C#O)C#O", "C5FeO5", CARBONYL),
    ("[O+]#[C-]->[Fe](<-[C-]#[O+])(<-[C-]#[O+])(<-[C-]#[O+])<-[C-]#[O+]", "C5FeO5", CARBONYL),
    ("[O+]#[C-][Fe]([C-]#[O+])([C-]#[O+])([C-]#[O+])[C-]#[O+]", "C5FeO5", CARBONYL),
    ("CC(C)(C)N#C[Au]Cl", "C5H9AuClN", "CC(C)(C)N=[C]=[Au][Cl]"),
    ("[K+].N#C[Ag-]C#N", "C2AgKN2", "N#[C][Ag-][C]#N.[K+]"),
    ("O#N[Fe]", "FeNO", "O=[N][Fe]"),
    ("CC#N[Pd](Cl)(Cl)N#CC", "C4H6Cl2N2Pd", "CC#[N+][Pd-2]([Cl])([Cl])[N+]#CC"),
    # Boron takes a lone pair the way a metal does. Borazine's has none to take.
    ("[H]N([H])([H])B([H])([H])[H]", "H6BN", "[BH3-][NH3+]"),
    ("B([H])([H])([H])O1CCCC1", "C4H11BO", "[BH3-][O+]1CCCC1"),
    ("B1NBNBN1", "H6B3N3", "B1NBNBN1"),
    # Plain bonds stay plain.
    ("C[Mg](Br)(O(CC)CC)O(CC)CC", "C9H23BrMgO2", "CC[O+](CC)[Mg-2]([CH3])([Br])[O+](CC)CC"),
    ("CC(C)(C)[Li]", "C4H9Li", "[Li][C](C)(C)C"),
    ("Cl[Fe](Cl)O[Fe](Cl)Cl", "Cl4Fe2O", "[Cl][Fe]([Cl])[O][Fe]([Cl])[Cl]"),
])
def test_smiles_of_metal_compounds(text: str, formula: str, smiles: str) -> None:
    molecule = read(text)
    assert (molecule.formula, molecule.meta.smiles) == (formula, smiles)
    assert read(molecule.meta.smiles).meta.smiles == smiles
    checked = validate.validate(convert.parse("smiles", text)[0], [], [], True)  # in 3D, as the app opens it
    assert (checked["status"], checked["fixes"]) == ("valid", [])


def test_ions_keep_their_charge() -> None:
    assert (charge(read("[Mg+2]([OH2])([OH2])([OH2])([OH2])([OH2])[OH2]")), charge(read("C1CCCO1[Li+](O1CCCC1)(O1CCCC1)O1CCCC1"))) == (2, 1)
    zeise = read("Cl[Pt-]1(Cl)(Cl)C([H])([H])=C1([H])[H]")
    assert (charge(zeise), zeise.formula, zeise.meta.smiles) == (-1, "C2H4Cl3Pt-", "[Cl][Pt-]1([Cl])([Cl])[CH2][CH2]1")


@pytest.mark.parametrize(("kind", "v3000"), [(0, False), (5, False), (8, False), (9, False), (0, True), (8, True), (9, True), (10, True)])
def test_mdl_bond_types_without_an_order(kind: int, v3000: bool) -> None:
    """Coordinate bonds as type 9 (V3000), or as "any" (8), "zero" or a hydrogen bond, for want of it. They stayed bonds of no
    kind, and the molecule could not be used."""
    molecule = read(mol_file(["Pt", "Cl", "Cl", "N", "N"], [(1, 2, S), (1, 3, S), (4, 1, kind), (5, 1, kind)], v3000=v3000), "mol")
    assert molecule.meta.smiles == CISPLATIN or Chem.CanonSmiles(molecule.meta.smiles.replace("@SP1", "").replace("@SP2", "").replace("@SP3", "")) == CISPLATIN
    assert sorted((molecule.atoms[i].el, molecule.atoms[i].charge) for i in range(5)) == [("Cl", 0), ("Cl", 0), ("N", 1), ("N", 1), ("Pt", -2)]
    assert {b.order for b in molecule.bonds} == {"single"}


def test_hydrogen_bonds_of_a_file_are_not_kept() -> None:
    water = mol_file(["O", "H", "H", "O", "H", "H"], [(1, 2, S), (1, 3, S), (4, 5, S), (4, 6, S), (2, 4, 10)], v3000=True)
    assert read(water, "mol").meta.smiles == "O.O"


def ring(first: int, orders: list[int]) -> list[tuple[int, int, int]]:
    n = len(orders)
    return [(first + k, first + (k + 1) % n, order) for k, order in enumerate(orders)]


FERROCENE = ["Fe", *["C"] * 10, *["H"] * 10]
FERROCENE_BONDS = [*((1, k, S) for k in range(2, 12)), *((k, k + 10, S) for k in range(2, 12))]


@pytest.mark.parametrize(("orders", "charges"), [([D, S, D, S, S], {}), ([D, S, D, S, S], {1: 2, 6: -1, 11: -1}), ([A] * 5, {})])
def test_ferrocene(orders: list[int], charges: dict[int, int]) -> None:
    """Ten bonds to the iron and, whatever the file has in the rings, single bonds there: every carbon has its four."""
    molecule = read(mol_file(FERROCENE, [*ring(2, orders), *ring(7, orders), *FERROCENE_BONDS], charges), "mol")
    assert (molecule.formula, charge(molecule), {b.order for b in molecule.bonds}, len(molecule.bonds)) == ("C10H10Fe", 0, {"single"}, 30)
    assert molecule.meta.inchikey.startswith("DFRHTHSZMBROSH")
    assert validate.validate(molecule, [], [], True)["fixes"] == []


def test_benzene_and_ethene_held_side_on() -> None:
    bonds = [*ring(2, [D, S, D, S, D, S]), *((1, k, S) for k in range(2, 8)), *((k, k + 6, S) for k in range(2, 8))]
    bonds += [bond for k in (14, 16, 18) for bond in ((1, k, S), (k, k + 1, T))]
    arene = read(mol_file(["Cr", *["C"] * 6, *["H"] * 6, *["C", "O"] * 3], bonds), "mol")
    assert (arene.formula, charge(arene), sorted(b.order for b in arene.bonds)) == ("C9H6CrO3", 0, ["double"] * 6 + ["single"] * 18)
    zeise = read(mol_file(["Pt", "Cl", "Cl", "Cl", "C", "C", "H", "H", "H", "H", "K"],
                          [(1, 2, S), (1, 3, S), (1, 4, S), (5, 6, D), (1, 5, S), (1, 6, S), (5, 7, S), (5, 8, S), (6, 9, S), (6, 10, S)], {1: -1, 11: 1}), "mol")
    assert (zeise.meta.smiles, charge(zeise)) == ("[Cl][Pt-]1([Cl])([Cl])[CH2][CH2]1.[K+]", 0)


def test_groups_between_two_metals_keep_one_bond() -> None:
    """(AlMe₃)₂ and diborane: one electron pair for two bonds, which no structure of two-electron bonds shows."""
    methyls = [(1, 3, S), (1, 4, S), (2, 5, S), (2, 6, S), (1, 7, S), (2, 7, S), (1, 8, S), (2, 8, S)]
    dimer = read(mol_file(["Al", "Al", *["C"] * 6, *["H"] * 18], [*methyls, *((3 + k // 3, 9 + k, S) for k in range(18))]), "mol")
    assert dimer.meta.smiles == "[CH3][Al]([CH3])[CH3].[CH3][Al]([CH3])[CH3]"
    diborane = read(mol_file(["B", "B", *["H"] * 6], [(1, 3, S), (1, 4, S), (2, 5, S), (2, 6, S), (1, 7, S), (2, 7, S), (1, 8, S), (2, 8, S)]), "mol")
    assert diborane.meta.smiles == "B.B"


def test_a_carbon_with_five_bonds_is_still_refused() -> None:
    """Only bonds to metals are divided: a real valence error stays one."""
    with pytest.raises(RpcError) as error:
        read("CC(C)(C)(C)C")
    assert error.value.data is not None and error.value.data["code"] == "SANITIZE_FAILED"


def test_the_checker_gives_a_lone_pair_instead_of_taking_a_hydrogen() -> None:
    """Drawing the bond from ammonia to platinum in the builder: the fix took one of its hydrogens."""
    sketch = read("[H]N([H])([H])[Pt]Cl")
    neutral = sketch.model_copy(update={"atoms": [a.model_copy(update={"charge": 0}) for a in sketch.atoms]})
    nitrogen = next(a.i for a in neutral.atoms if a.el == "N")
    bond = next(i for i, b in enumerate(neutral.bonds) if {neutral.atoms[b.a].el, neutral.atoms[b.b].el} == {"N", "Pt"})
    fixed = validate.validate(neutral, [], [bond], True)
    assert fixed["status"] == "fixed"
    assert [(f["fix"]["op"], f["fix"]["charge"]) for f in fixed["fixes"]] == [("setCharge", 1), ("setCharge", -1)]
    assert fixed["molecule"].atoms[nitrogen].charge == 1
    assert sum(a.el == "H" for a in fixed["molecule"].atoms) == 3


@pytest.mark.parametrize(("text", "smiles"), [
    ("O=Cl(=O)(=O)F", "[O-][Cl+3]([O-])([O-])F"),
    ("O=Cl(=O)F", "[O-][Cl+2]([O-])F"),
    ("O=Cl(F)(F)F", "[O-][Cl+](F)(F)F"),
    ("O=Br(=O)(=O)F", "[O-][Br+3]([O-])([O-])F"),
    ("O=Cl(=O)(=O)c1ccccc1", "[O-][Cl+3]([O-])([O-])c1ccccc1"),
    ("O=I(F)(F)(F)(F)F", "[O-][I+](F)(F)(F)(F)F"),
    ("O=[Xe](=O)(=O)=O", "[O-][Xe+4]([O-])([O-])[O-]"),
    ("[O-][Xe]([O-])([O-])([O-])(=O)=O", "[O-][Xe+2]([O-])([O-])([O-])([O-])[O-]"),
    # An electron is left over. As RDKit has the same molecule typed [O]Cl=O.
    ("O=[Cl]=O", "[O][Cl+][O-]"),
    ("O=Cl=O", "[O][Cl+][O-]"),
    # These have room for their double bonds, and perchloric acid RDKit restates itself.
    ("O=I(=O)c1ccccc1", "O=I(=O)c1ccccc1"),
    ("O=[Xe](=O)=O", "O=[Xe](=O)=O"),
    ("O=Cl(=O)(=O)O", "[O-][Cl+3]([O-])([O-])O"),
])
def test_oxygen_on_a_full_halogen_or_xenon_has_a_charge(text: str, smiles: str) -> None:
    """Databases write these with double bonds, and all but the last were refused as "not chemically valid", from the positions of
    their atoms too."""
    def plain(name: str) -> str:
        return Chem.MolToSmiles(Chem.MolFromSmiles(name), isomericSmiles=False)

    typed = convert.parse("smiles", text)[0]
    assert plain(typed.meta.smiles) == Chem.CanonSmiles(smiles)
    from_file = read("\n".join(["", "", "", *Chem.MolToMolBlock(Chem.MolFromSmiles(text, sanitize=False), kekulize=False).splitlines()[3:], ""]), "mol")
    assert plain(from_file.meta.smiles) == plain(typed.meta.smiles)
    rows = [f"{a.el} {a.x} {a.y} {a.z}" for a in typed.atoms]
    from_places = read("\n".join([str(len(rows)), f"charge={charge(typed)}", *rows]), "xyz")
    assert plain(from_places.meta.smiles) == plain(typed.meta.smiles)
