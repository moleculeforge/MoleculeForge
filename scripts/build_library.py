#!/usr/bin/env python3
"""Build the prebuilt molecule library (spec 7.6) from data/molecules/catalog.json.

For every catalogue entry:
1. parse SMILES, assert identity (InChIKey) and stereochemistry (CIP labels) when declared;
2. build many conformers, optimise the lowest by GFN2-xTB and take the one that SCS-MP2 finds lowest; the small hydrides,
   which have one form, are optimised by B3LYP;
3. run the same one-click repair pipeline users get on it, which has to agree;
4. assert that the result is a minimum, still the same stereoisomer, validates with zero corrections,
   that every bond and angle is usual for its kind and that a second repair is a no-op;
5. store canonical JSON (spec 6.1), a CoordGen 2D layout and summary descriptors.

The bonds of an entry with "measured" get the experimental length after step 3: those of uranium hexafluoride, as no method
in the app knows uranium, and of a few metal halides, osmium tetroxide, chlorine, ozone, nitrous oxide and sulfur hexafluoride,
which GFN2-xTB has 0.03 to 0.09 Å off.

Outputs data/molecules/library.json and data/molecules/library.sdf. An entry that fails keeps its former version, and the exit
status is 1: mend it and run this again with --only. All of it takes about an hour on four processors and up to 8 GB of memory.
Run from compute/:  uv run python ../scripts/build_library.py [--only NAME …] [--layout-only]
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
from typing import Any

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")  # read as NumPy loads; every process here has its own share of the processors

import numpy as np
from pyscf import gto, lib, mp, scf
from rdkit import Chem

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "compute"))

from mfcompute import capabilities  # noqa: E402
from mfcompute.chem import convert, descriptors, geometry, shapes, validate  # noqa: E402
from mfcompute.chem.depict import layout_2d, wedges  # noqa: E402
from mfcompute.data.categorize import CATEGORY_IDS  # noqa: E402
from mfcompute.jobs import JobContext  # noqa: E402
from mfcompute.models import Atom, Molecule  # noqa: E402
from mfcompute.rpc import RpcError  # noqa: E402
from mfcompute.sim import dft, forcefield, xtb  # noqa: E402

CATALOG = ROOT / "data" / "molecules" / "catalog.json"
OUT_JSON = ROOT / "data" / "molecules" / "library.json"
OUT_SDF = ROOT / "data" / "molecules" / "library.sdf"
#: Conformers built of each molecule, and how many of them GFN2-xTB optimises: the lowest by the force field, within NEAR
#: kcal/mol. Two are the same form when no distance between two atoms differs by more than ALIKE (Å).
BUILT, COMPARED, NEAR, ALIKE = 60, 20, 6.0, 0.1
#: How far (kcal/mol) above the lowest form another may be to be looked at by the next better method: by GFN2-xTB, which is
#: up to 3.5 off for two forms of one molecule, and by SCS-MP2 with the small basis set, up to 1.0 off.
BY_XTB, BY_SMALL = 4.0, 1.0
#: Basis functions above which the small basis set decides (cholesterol), and above which a molecule is computed alone.
TOO_MANY, ALONE = 1000, 550
#: The library is written each time this many molecules are done, so that a build cut short loses no more.
SAVED_EVERY = 20
KCAL = 627.5094740631


def slug(name: str) -> str:
    return "pre-" + re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def stereo_smiles_from_3d(molecule: Molecule) -> str:
    """Canonical SMILES with stereo perceived from the 3D coordinates alone.

    Compared with the catalogue SMILES this catches an embedding that picked a
    stereoisomer the catalogue never named (racemic ibuprofen turning into one
    enantiomer) or flipped a named centre. InChI from 3D is not used for this
    because it reports relative /t layers for achiral cage compounds such as
    adamantane, which would be a false alarm.
    """
    rd = convert.to_rdkit(molecule)
    convert.assign_stereo(rd)
    # The orientation of a terminal =N-H (amidine, guanidine, imine) is fixed by any
    # 3D structure but is not part of the compound's identity (standard InChI ignores it).
    for bond in rd.GetBonds():
        if bond.GetBondType() == Chem.BondType.DOUBLE and bond.GetStereo() != Chem.BondStereo.STEREONONE:
            ends = (bond.GetBeginAtom(), bond.GetEndAtom())
            if any(sum(1 for n in atom.GetNeighbors() if n.GetAtomicNum() > 1) == 1 for atom in ends):
                bond.SetStereo(Chem.BondStereo.STEREONONE)
                for atom in ends:
                    for nb in atom.GetBonds():
                        if nb.GetBondType() == Chem.BondType.SINGLE:
                            nb.SetBondDir(Chem.BondDir.NONE)
    return Chem.MolToSmiles(Chem.RemoveHs(rd))


def relayout_only() -> int:
    """Recompute layout2d (and stereo wedges) for an existing library.json without re-optimising geometry."""
    payload = json.loads(OUT_JSON.read_text(encoding="utf-8"))
    catalog = {spec["name"]: spec for spec in json.loads(CATALOG.read_text(encoding="utf-8"))["molecules"]}
    for entry in payload["molecules"]:
        rd = convert.to_rdkit(Molecule.model_validate(entry["molecule"]))
        entry["layout2d"] = layout_2d(rd)
        entry["wedges"] = wedges(rd, entry["layout2d"])
        spec = catalog[entry["molecule"]["name"]]
        entry["molecule"]["meta"]["stereo"] = convert.stereo_origin(Chem.MolFromSmiles(spec["smiles"]))  # as ``build`` has it
    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"re-laid out {len(payload['molecules'])} molecules")
    return 0


def cip_labels(mol: Chem.Mol) -> list[str]:
    from rdkit.Chem import rdCIPLabeler

    rdCIPLabeler.AssignCIPLabels(mol)
    return [a.GetProp("_CIPCode") for a in mol.GetAtoms() if a.HasProp("_CIPCode")]


def at_measured_length(molecule: Molecule, bond: float | dict[str, float]) -> Molecule:
    """A molecule of one atom and its neighbours, its bonds at their measured length: one for all, or one for each element."""
    centre = molecule.atoms[next(iter({b.a for b in molecule.bonds} & {b.b for b in molecule.bonds} or {molecule.bonds[0].a}))]
    if any(centre.i not in (b.a, b.b) for b in molecule.bonds):
        raise ValueError("measured lengths are for one atom and its neighbours")
    middle = np.array([centre.x, centre.y, centre.z])

    def moved(atom: Atom) -> Atom:
        way, length = np.array([atom.x, atom.y, atom.z]) - middle, bond[atom.el] if isinstance(bond, dict) else bond
        x, y, z = (middle + way * (length / max(float(np.linalg.norm(way)), length / 2))).round(6).tolist()
        return atom.model_copy(update={"x": x, "y": y, "z": z})

    return molecule.model_copy(update={"atoms": [atom if atom.i == centre.i else moved(atom) for atom in molecule.atoms]})


def distances(rd: Chem.Mol) -> np.ndarray:
    """Every distance between two atoms, in an order that does not depend on how like atoms are numbered."""
    at, kinds = rd.GetConformer().GetPositions(), [a.GetAtomicNum() for a in rd.GetAtoms()]
    pairs = sorted((min(kinds[i], kinds[j]), max(kinds[i], kinds[j]), float(np.linalg.norm(at[i] - at[j])))
                   for i in range(len(kinds)) for j in range(i))
    return np.array([d for *_, d in pairs])


def forms(rd: Chem.Mol) -> list[Chem.Mol]:
    """Different conformers, the lowest by the force field first; those far above it are left out."""
    found: list[tuple[float, np.ndarray, Chem.Mol]] = []
    try:
        method: str | None = forcefield.choose_force_field(rd, "MMFF94s")
    except RpcError:
        method = None
    for k in range(BUILT):
        form = convert.embed_3d(Chem.Mol(rd), seed=convert.EMBED_SEED + k, most=1)
        energy = 0.0 if method is None else float(forcefield.build_force_field(form, method).CalcEnergy())
        shape = distances(form)
        if not any(abs(energy - e) < 0.1 and np.abs(shape - s).max() < ALIKE for e, s, _ in found):
            found.append((energy, shape, form))
    found.sort(key=lambda f: f[0])
    return [form for energy, _, form in found if energy < found[0][0] + NEAR][:COMPARED]


def in_basis(atoms: list[tuple[str, tuple[float, float, float]]], basis: str, **options: Any) -> gto.Mole:
    """The molecule for PySCF; def2 basis sets replace the inner electrons of what comes after krypton."""
    number = Chem.GetPeriodicTable().GetAtomicNumber
    return gto.M(atom=atoms, basis=basis, ecp={symbol: basis for symbol, _ in atoms if number(symbol) > 36}, verbose=0, **options)


def functions(symbols: list[str]) -> int:
    """How many the larger basis set has for a molecule."""
    return sum(in_basis([(symbol, (0.0, 0.0, 0.0))], "def2-tzvp", spin=None).nao for symbol in symbols)


def scs_mp2(form: Chem.Mol, basis: str) -> float:
    """The spin-component-scaled MP2 energy (Grimme 2003) in kcal/mol, without the inner electrons, with density fitting."""
    atoms = [(a.GetSymbol(), p) for a, p in zip(form.GetAtoms(), form.GetConformer().GetPositions().tolist(), strict=True)]
    mol = in_basis(atoms, basis, charge=Chem.GetFormalCharge(form), max_memory=8000)
    hartree_fock = scf.RHF(mol).density_fit()
    hartree_fock.conv_tol = 1e-9
    hartree_fock.kernel()
    pairs = mp.dfmp2.DFMP2(hartree_fock)
    pairs.set_frozen()
    pairs.kernel(with_t2=False)
    return float(hartree_fock.e_tot + 1.2 * pairs.e_corr_os + pairs.e_corr_ss / 3) * KCAL


def near_the_lowest(found: list[Chem.Mol], energies: list[float], within: float) -> list[Chem.Mol]:
    order = sorted(range(len(found)), key=energies.__getitem__)
    return [found[k] for k in order if energies[k] < energies[order[0]] + within]


def lowest_form(molecule: Molecule, ctx: JobContext) -> Molecule:
    """The conformer that SCS-MP2/def2-TZVP finds lowest of those GFN2-xTB has optimised.

    That gives the order known from experiment (ethanol, 2-propanol, diethyl ether, hydrazine, butane) within 0.4 kcal/mol.
    GFN2-xTB has hydrazine in the anti form, 3 kcal/mol above the gauche one, and most alcohols with the O–H the wrong way."""
    rd = convert.to_rdkit(molecule)
    found: list[Chem.Mol] = []
    energies: list[float] = []
    known: list[tuple[float, np.ndarray]] = []
    for form in forms(rd):
        result = xtb.run(form, ctx, task="opt", gfn="2", opt_level="tight", held=xtb.flat_diones(form))
        xtb.place(form, result.coordinates)
        if not result.converged or result.energy_hartree is None or shapes.strayed(form):
            continue
        energy, shape = result.energy_hartree * KCAL, distances(form)
        if not any(abs(energy - e) < 0.1 and np.abs(shape - s).max() < ALIKE for e, s in known):
            known.append((energy, shape))
            found.append(form)
            energies.append(energy)
    if not found:
        return molecule
    found = near_the_lowest(found, energies, BY_XTB)
    for basis, within in (("def2-svp", BY_SMALL), ("def2-tzvp", 0.0)):
        if len(found) > 1 and (basis == "def2-svp" or functions([a.GetSymbol() for a in rd.GetAtoms()]) < TOO_MANY):
            found = near_the_lowest(found, [scs_mp2(form, basis) for form in found], within) or found[:1]
    return convert.from_rdkit(found[0], mol_id=molecule.id, name=molecule.name, source=molecule.meta.source, category=molecule.meta.category)


def by_dft(molecule: Molecule, ctx: JobContext) -> Molecule:
    """A small hydride at the very minimum: Repair leaves one alone that is within 0.05 kcal/mol of it."""
    rd = convert.to_rdkit(molecule)
    xtb.place(rd, dft.optimize(rd, ctx, threads=capabilities.recommended_threads(), percent_from=0, percent_to=100)["coordinates"])
    return convert.from_rdkit(rd, mol_id=molecule.id, name=molecule.name, source=molecule.meta.source, category=molecule.meta.category)


def at_minimum(molecule: Molecule, ctx: JobContext) -> bool:
    """Whether no vibration is imaginary, beyond the noise of GFN2-xTB's second derivatives."""
    rd = convert.to_rdkit(molecule)
    result = xtb.run(rd, ctx, task="hess", gfn="2", held=xtb.flat_diones(rd))
    return min(result.frequencies) > -xtb.NOISE


def build(spec: dict[str, Any], released: str, ctx: JobContext) -> dict[str, Any]:
    """One library entry, or ValueError saying what is wrong with it."""
    name = spec["name"]
    if spec["category"] not in CATEGORY_IDS:
        raise ValueError(f"unknown category {spec['category']}")
    mol2d = Chem.MolFromSmiles(spec["smiles"])
    if mol2d is None:
        raise ValueError("unparseable SMILES")
    labels = cip_labels(Chem.Mol(mol2d))
    if "cip" in spec and sorted(labels) != sorted(spec["cip"]):
        raise ValueError(f"CIP labels {labels} != expected {spec['cip']}")
    if "cipCounts" in spec and {k: labels.count(k) for k in spec["cipCounts"]} != spec["cipCounts"]:
        raise ValueError(f"CIP labels {labels} != expected counts {spec['cipCounts']}")
    molecule = convert.parse("smiles", spec["smiles"], name=name)[0]
    key = molecule.meta.inchikey
    if "inchikey" in spec and key != spec["inchikey"]:
        raise ValueError(f"InChIKey {key} != expected {spec['inchikey']}")
    if "inchikeyPrefix" in spec and not key.startswith(spec["inchikeyPrefix"]):
        raise ValueError(f"InChIKey {key} lacks prefix {spec['inchikeyPrefix']}")
    if len(molecule.atoms) > 1:
        rd = convert.to_rdkit(molecule)
        by_xtb = xtb.supports(rd) and not dft.tiny_hydride(rd)
        if by_xtb:
            molecule = lowest_form(molecule, ctx)
        elif dft.can_optimize(rd):
            molecule = by_dft(molecule, ctx)
        report = geometry.repair(molecule, refine="auto", force_field="auto", ctx=ctx)
        if report["status"] == "failed":
            raise ValueError(f"repair failed: {report.get('reason')}")
        molecule = report["molecule"]
        # 3D embedding must not silently choose (or flip) a stereoisomer the catalogue did not name.
        expected, got = Chem.MolToSmiles(mol2d), stereo_smiles_from_3d(molecule)
        if got != expected:
            raise ValueError(f"3D stereochemistry {got} differs from catalogue {expected}; name the stereoisomer")
        if by_xtb and not at_minimum(molecule, ctx):
            raise ValueError("the geometry is at a saddle point")
        if "measured" in spec:  # where no method in the app is good enough
            molecule = at_measured_length(molecule, spec["measured"]["bond"])
        check = validate.validate(molecule, [], [], True)
        if check["fixes"] or check["status"] != "valid":
            raise ValueError(f"prebuilt geometry needed corrections: {check['fixes'] or check['message']}")
        tables = geometry.geometry_tables(convert.to_rdkit(molecule))
        unusual = [row for row in tables["bondTable"] + tables["angleTable"] if not row["withinRange"]]
        if unusual:
            raise ValueError(f"unusual bond lengths or angles: {unusual}")
        if "measured" not in spec:
            rerun = geometry.repair(molecule, refine="auto", force_field="auto", ctx=ctx)
            if rerun["status"] != "already-optimal":
                raise ValueError(f"repair not idempotent (rmsd={rerun['rmsd']})")
    meta = molecule.meta.model_copy(update={"category": spec["category"], "source": "prebuilt", "created": released,
                                            "stereo": convert.stereo_origin(mol2d)})  # what the 3D structure adds to it is nothing
    molecule = molecule.model_copy(update={"id": slug(name), "name": name, "meta": meta})
    rd = convert.to_rdkit(molecule)
    layout = layout_2d(rd)
    props = descriptors.compute_rdkit(rd)
    summary = {k: props[k]["value"] for k in ("molecularWeight", "exactMass", "logP", "tpsa", "hBondDonors",
                                              "hBondAcceptors", "rotatableBonds", "qed")}
    return {"molecule": molecule.model_dump(mode="json"), "layout2d": layout, "wedges": wedges(rd, layout),
            "tags": spec.get("tags", []), "descriptors": summary}


def threads(each: int) -> None:
    capabilities.recommended_threads = lambda: each
    lib.num_threads(each)


def attempt(job: tuple[dict[str, Any], str]) -> tuple[str, dict[str, Any] | None, str]:
    """``build`` for a process of its own: name, entry, and what went wrong instead."""
    spec, released = job
    try:
        return spec["name"], build(spec, released, JobContext("library-build")), ""
    except Exception as exc:
        return spec["name"], None, str(exc)


def main(only: list[str]) -> int:
    """Build every entry, or those named; the others, and any that fails, stay as they were."""
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    kept = {e["molecule"]["name"]: e for e in json.loads(OUT_JSON.read_text(encoding="utf-8"))["molecules"]} if OUT_JSON.exists() else {}
    if unknown := set(only) - {spec["name"] for spec in catalog["molecules"]}:
        print(f"not in {CATALOG.name}: {', '.join(sorted(unknown))}")
        return 1
    started = time.time()
    processors = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count() or 1
    jobs: dict[bool, list[tuple[dict[str, Any], str]]] = {False: [], True: []}
    for spec in catalog["molecules"]:
        if not only or spec["name"] in only:
            symbols = [a.GetSymbol() for a in Chem.AddHs(Chem.MolFromSmiles(spec["smiles"])).GetAtoms()]
            jobs["measured" not in spec and functions(symbols) > ALONE].append((spec, catalog["released"]))
    built: dict[str, dict[str, Any]] = {}
    failures: list[dict[str, str]] = []
    for large, workers in ((False, processors), (True, 1)):
        with ProcessPoolExecutor(max_workers=workers, initializer=threads, initargs=(processors // workers,)) as pool:
            for done in as_completed([pool.submit(attempt, job) for job in jobs[large]]):
                name, entry, error = done.result()
                if entry is None:
                    failures.append({"name": name, "error": error})
                else:
                    built[name] = entry
                print(f"  FAIL {name}: {error}" if entry is None else f"  ok  {name:32} {entry['molecule']['formula']:12} {entry['molecule']['meta']['category']}", flush=True)
                if large or len(built) % SAVED_EVERY == 0:
                    save(catalog, built, kept)
    count, twice = save(catalog, built, kept)
    failures += twice
    print(f"\n{len(built)} molecules built in {time.time() - started:.0f}s, {count} written")
    for failure in failures:
        print("  as it was, if it was there at all:", failure)
    return 1 if failures else 0


def save(catalog: dict[str, Any], built: dict[str, dict[str, Any]], kept: dict[str, dict[str, Any]]) -> tuple[int, list[dict[str, str]]]:
    """Write the library: what is built and, of the rest, what there was. Gives the number of entries and those left out as the
    double of another."""
    entries, failures = [], []
    seen_keys: dict[str, str] = {}
    for spec in catalog["molecules"]:
        entry = built.get(spec["name"], kept.get(spec["name"]))
        if entry is None:
            continue
        key = entry["molecule"]["meta"]["inchikey"]
        if key in seen_keys:
            failures.append({"name": spec["name"], "error": f"duplicate of {seen_keys[key]}"})
            continue
        seen_keys[key] = spec["name"]
        entries.append(entry)
    payload = {"version": catalog["version"], "count": len(entries), "molecules": entries}
    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    OUT_SDF.write_text(convert.write("sdf", [Molecule.model_validate(e["molecule"]) for e in entries]), encoding="utf-8")
    return len(entries), failures


if __name__ == "__main__":
    sys.exit(relayout_only() if "--layout-only" in sys.argv[1:] else main([a for a in sys.argv[1:] if a != "--only"]))
