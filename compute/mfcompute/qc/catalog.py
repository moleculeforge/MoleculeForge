"""The methods, basis sets and solvents of the Quantum workspace, defined as Gaussian 16 defines them.

Every entry names the Gaussian keyword it reproduces. ``validated`` marks the entries whose energies were
checked against Gaussian results in NIST CCCBDB (tests/chem-validation/test_gaussian_parity.py); the
others follow the published definition but have no Gaussian reference in that database. B3P86, BP86 and
BHandHLYP are held to energies published elsewhere (the same file).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from . import dispersion

Family = Literal["hf", "lda", "gga", "meta-gga", "hybrid", "meta-hybrid", "range-separated", "double-hybrid", "wavefunction"]


@dataclass(frozen=True)
class Method:
    keyword: str  # Gaussian route keyword
    family: Family
    xc: str | None = None  # PySCF/libxc definition (DFT only)
    d3: str | None = None  # name of Grimme's D3 parameters (s-dftd3), when the functional has them
    builtin_dispersion: Literal["chg", "d2", "d3bj"] | None = None  # dispersion that is part of the method
    mp2_fraction: float = 0.0  # double hybrids: share of MP2 correlation
    validated: bool = False
    hessian: bool = True  # analytic second derivatives available
    nmr: bool = False  # GIAO shielding available
    note: str = ""
    aliases: tuple[str, ...] = ()

    @property
    def dispersions(self) -> list[str]:
        """The empirical corrections that can be added to it: none to a method that brings its own."""
        return [] if self.builtin_dispersion else dispersion.d3_offered(self.d3)


def _m(keyword: str, family: Family, xc: str | None = None, **kw: object) -> Method:
    return Method(keyword, family, xc, **kw)  # type: ignore[arg-type]


# Gaussian evaluates PBE with the constants printed in the paper (Perdew, Burke and Ernzerhof, Phys. Rev.
# Lett. 77, 3865 (1996)): μ = 0.21951, β = 0.066725, γ = 0.031091; libxc derives them to full precision.
# The difference is about 2e-5 Eh for a small molecule. These functionals are registered with libxc's
# parameters replaced (scf.register_functionals), giving Gaussian's PBEPBE and PBE1PBE energies to ~2e-6 Eh.
GAUSSIAN_PBE_PARAMETERS = {101: {"_mu": 0.21951}, 130: {"_beta": 0.066725, "_gamma": 0.031091}}  # gga_x_pbe, gga_c_pbe
CUSTOM_FUNCTIONALS = {"gaussian_pbe": "GGA_X_PBE, GGA_C_PBE", "gaussian_pbe0": "0.25*HF + 0.75*GGA_X_PBE, GGA_C_PBE"}

# libxc has no B2PLYP entry: Grimme's definition (J. Chem. Phys. 124, 034108 (2006)), written out
_B2PLYP = "0.53*HF + 0.47*B88, 0.73*LYP"

# Gaussian's B3P86 has VWN's functional III as its whole local correlation and adds 0.81 of Perdew's gradient
# correction to it (gaussian.com/dft). libxc's own b3p86 takes 0.81 of P86 with its local part (Perdew and
# Zunger's) and 0.19 of functional III: another functional, 0.16 Eh higher for water. libxc's P86 being the
# sum of the two parts, the local one is taken off again.
_B3P86 = "0.2*HF + 0.08*SLATER + 0.72*B88, VWN_RPA + 0.81*P86 - 0.81*PZ"

METHODS: tuple[Method, ...] = (
    _m("HF", "hf", validated=True, nmr=True, note="Hartree–Fock (RHF for closed shells, UHF otherwise)"),
    # Local and semi-local functionals
    _m("LSDA", "lda", "slater,vwn_rpa", validated=True, nmr=True, aliases=("SVWN",),
       note="Slater exchange with VWN functional III correlation, as Gaussian's SVWN"),
    _m("SVWN5", "lda", "slater,vwn5", nmr=True, note="Slater exchange with VWN5 correlation"),
    _m("BLYP", "gga", "b88,lyp", validated=True, d3="blyp", nmr=True),
    _m("BP86", "gga", "b88,p86", d3="bp86", nmr=True),
    _m("BPW91", "gga", "b88,pw91", nmr=True),
    _m("PW91PW91", "gga", "pw91,pw91", nmr=True),
    _m("PBEPBE", "gga", "gaussian_pbe", d3="pbe", validated=True, nmr=True, aliases=("PBE",),
       note="with the constants as printed in the PBE paper (μ = 0.21951, β = 0.066725), as Gaussian"),
    _m("HCTH407", "gga", "hcth_407", nmr=True, aliases=("HCTH",)),
    _m("B97D", "gga", "gga_xc_b97_d", builtin_dispersion="d2", nmr=True,
       note="Grimme's B97-D with its D2 dispersion (s6 = 1.25)"),
    _m("B97D3", "gga", "gga_xc_b97_d", validated=True, builtin_dispersion="d3bj", d3="b97d", nmr=True,
       note="Grimme's B97-D with D3(BJ) dispersion"),
    _m("M06L", "meta-gga", "m06_l", d3="m06l", aliases=("M06-L",)),
    _m("TPSSTPSS", "meta-gga", "tpss,tpss", d3="tpss", aliases=("TPSS",)),
    _m("MN15L", "meta-gga", "mn15_l", aliases=("MN15-L",)),
    # Global hybrids
    _m("B3LYP", "hybrid", "b3lyp", d3="b3lyp", validated=True, nmr=True,
       note="20% HF exchange; VWN functional III in the correlation, as Gaussian"),
    _m("B3PW91", "hybrid", "b3pw91", validated=True, d3="b3pw91", nmr=True),
    _m("B3P86", "hybrid", _B3P86, nmr=True,
       note="20% HF exchange; VWN functional III with 0.81 of P86's gradient correction, as Gaussian"),
    _m("PBE1PBE", "hybrid", "gaussian_pbe0", d3="pbe0", validated=True, nmr=True, aliases=("PBE0",),
       note="25% HF exchange (PBE0)"),
    _m("mPW1PW91", "hybrid", "hyb_gga_xc_mpw1pw", validated=True, d3="mpw1pw", nmr=True),
    _m("B1B95", "meta-hybrid", "b1b95", validated=True, d3="b1b95"),
    _m("TPSSh", "meta-hybrid", "tpssh", validated=True, d3="tpssh"),
    _m("X3LYP", "hybrid", "x3lyp", nmr=True),
    _m("O3LYP", "hybrid", "o3lyp", nmr=True),
    _m("BHandHLYP", "hybrid", "bhandhlyp", d3="bhlyp", nmr=True, note="50% HF exchange"),
    _m("M06", "meta-hybrid", "m06", d3="m06"),
    _m("M062X", "meta-hybrid", "m06_2x", d3="m062x", validated=True, aliases=("M06-2X",),
       note="54% HF exchange"),
    _m("M06HF", "meta-hybrid", "m06_hf", aliases=("M06-HF",)),
    _m("MN15", "meta-hybrid", "mn15"),
    # Range-separated hybrids
    _m("HSEh1PBE", "range-separated", "hse06", d3="hse06", nmr=True, aliases=("HSE06",),
       note="screened hybrid, ω = 0.11 bohr⁻¹; libxc's screened exchange differs from Gaussian's by ~2e-4 Eh"),
    _m("CAM-B3LYP", "range-separated", "camb3lyp", d3="camb3lyp", nmr=True),
    _m("LC-wPBE", "range-separated", "lc_wpbe", d3="lcwpbe", nmr=True, aliases=("LC-ωPBE",)),
    _m("wB97X", "range-separated", "wb97x", nmr=True, aliases=("ωB97X",)),
    _m("wB97", "range-separated", "wb97", nmr=True, aliases=("ωB97",)),
    _m("wB97XD", "range-separated", "hyb_gga_xc_wb97x_d", builtin_dispersion="chg", validated=True, nmr=True,
       aliases=("wB97X-D", "ωB97X-D"), note="with Chai and Head-Gordon's damped dispersion"),
    # Double hybrids: an MP2 share computed with the Kohn–Sham orbitals (frozen core, as Gaussian)
    _m("B2PLYP", "double-hybrid", _B2PLYP, validated=True, d3="b2plyp", mp2_fraction=0.27, hessian=False,
       note="Grimme's double hybrid: 53% HF exchange, 27% MP2 correlation"),
    _m("B2PLYPD3", "double-hybrid", _B2PLYP, d3="b2plyp", builtin_dispersion="d3bj", mp2_fraction=0.27, hessian=False,
       note="B2PLYP with D3(BJ) dispersion"),
    # Correlated wavefunction methods (Gaussian's frozen core unless "full")
    _m("MP2", "wavefunction", validated=True, hessian=False, note="second-order Møller–Plesset, frozen core"),
    _m("CISD", "wavefunction", validated=True, hessian=False, note="configuration interaction, singles and doubles, frozen core"),
    _m("CCSD", "wavefunction", validated=True, hessian=False, note="coupled cluster, singles and doubles, frozen core"),
    _m("CCSD(T)", "wavefunction", validated=True, hessian=False, note="CCSD with perturbative triples, frozen core"),
)

_BY_KEY: dict[str, Method] = {}
for _method in METHODS:
    for _name in (_method.keyword, *_method.aliases):
        _BY_KEY[_name.upper()] = _method


def method(name: str) -> Method:
    try:
        return _BY_KEY[name.strip().upper()]
    except KeyError:
        raise ValueError(f"unknown method {name!r}") from None


def is_dft(m: Method) -> bool:
    return m.xc is not None


@dataclass(frozen=True)
class Basis:
    keyword: str  # Gaussian name
    pyscf: str
    cartesian: bool  # Gaussian's default 6D (Cartesian d) for this family
    family: str
    ecp: str | None = None  # effective core potential used with it (heavy elements)
    validated: bool = False
    gaussian_extra: str = ""  # route keywords Gaussian needs to run the same basis
    aliases: tuple[str, ...] = ()


def _b(keyword: str, pyscf: str, cartesian: bool, family: str, **kw: object) -> Basis:
    return Basis(keyword, pyscf, cartesian, family, **kw)  # type: ignore[arg-type]


BASES: tuple[Basis, ...] = (
    _b("STO-3G", "sto-3g", False, "minimal"),  # Gaussian: 5D for STO-3G (matters from K on)
    _b("3-21G", "3-21g", True, "Pople"),
    _b("3-21G*", "3-21g*", True, "Pople", validated=True, aliases=("3-21G(d)",)),
    _b("6-31G", "6-31g", True, "Pople"),
    _b("6-31G(d)", "6-31g*", True, "Pople", validated=True, aliases=("6-31G*",)),
    _b("6-31G(d,p)", "6-31g**", True, "Pople", aliases=("6-31G**",)),
    _b("6-31+G(d)", "6-31+g*", True, "Pople", aliases=("6-31+G*",)),
    _b("6-31+G(d,p)", "6-31+g**", True, "Pople", validated=True, aliases=("6-31+G**",)),
    _b("6-31++G(d,p)", "6-31++g**", True, "Pople", aliases=("6-31++G**",)),
    # Gaussian runs 6-31G(2df,p) as 6D 7F; PySCF cannot mix Cartesian d with spherical f, so it runs 6D 10F.
    _b("6-31G(2df,p)", "6-31g(2df,p)", True, "Pople", gaussian_extra="6D 10F"),
    _b("6-311G", "6-311g", False, "Pople"),
    _b("6-311G(d)", "6-311g*", False, "Pople", aliases=("6-311G*",)),
    _b("6-311G(d,p)", "6-311g**", False, "Pople", aliases=("6-311G**",)),
    _b("6-311+G(d)", "6-311+g*", False, "Pople", aliases=("6-311+G*",)),
    _b("6-311+G(d,p)", "6-311+g**", False, "Pople", aliases=("6-311+G**",)),
    _b("6-311++G(d,p)", "6-311++g**", False, "Pople", aliases=("6-311++G**",)),
    _b("6-311+G(2d,p)", "6-311+g(2d,p)", False, "Pople"),
    _b("6-311++G(2d,2p)", "6-311++g(2d,2p)", False, "Pople"),
    _b("6-311+G(2df,2p)", "6-311+g(2df,2p)", False, "Pople"),
    _b("6-311+G(3df,2p)", "6-311+g(3df,2p)", False, "Pople", validated=True),
    _b("6-311++G(3df,3pd)", "6-311++g(3df,3pd)", False, "Pople"),
    _b("cc-pVDZ", "cc-pvdz", False, "Dunning"),
    _b("cc-pVTZ", "cc-pvtz", False, "Dunning", validated=True),
    _b("cc-pVQZ", "cc-pvqz", False, "Dunning"),
    _b("cc-pV5Z", "cc-pv5z", False, "Dunning"),
    _b("aug-cc-pVDZ", "aug-cc-pvdz", False, "Dunning"),
    _b("aug-cc-pVTZ", "aug-cc-pvtz", False, "Dunning", validated=True),
    _b("aug-cc-pVQZ", "aug-cc-pvqz", False, "Dunning"),
    _b("cc-pCVDZ", "cc-pcvdz", False, "Dunning"),
    _b("cc-pCVTZ", "cc-pcvtz", False, "Dunning"),
    _b("cc-pCVQZ", "cc-pcvqz", False, "Dunning"),
    _b("def2-SVP", "def2-svp", False, "Karlsruhe", ecp="def2-svp"),
    _b("def2-SVPD", "def2-svpd", False, "Karlsruhe", ecp="def2-svpd"),
    _b("def2-TZVP", "def2-tzvp", False, "Karlsruhe", ecp="def2-tzvp"),
    _b("def2-TZVPD", "def2-tzvpd", False, "Karlsruhe", ecp="def2-tzvpd"),
    _b("def2-TZVPP", "def2-tzvpp", False, "Karlsruhe", ecp="def2-tzvpp"),
    _b("def2-QZVP", "def2-qzvp", False, "Karlsruhe", ecp="def2-qzvp"),
    _b("def2-QZVPP", "def2-qzvpp", False, "Karlsruhe", ecp="def2-qzvpp"),
    _b("LANL2DZ", "lanl2dz", False, "ECP", ecp="lanl2dz"),
)

_BASIS_BY_KEY: dict[str, Basis] = {}
for _basis in BASES:
    for _name in (_basis.keyword, *_basis.aliases):
        _BASIS_BY_KEY[_name.upper()] = _basis


def basis(name: str) -> Basis:
    try:
        return _BASIS_BY_KEY[name.strip().upper()]
    except KeyError:
        raise ValueError(f"unknown basis set {name!r}") from None


# Gaussian's integration grids (radial, angular) and the PySCF equivalent.
GRIDS: dict[str, tuple[int, int]] = {"fine": (75, 302), "ultrafine": (99, 590), "superfine": (150, 974)}

# Gaussian's optimisation criteria: maximum force, RMS force (Eh/bohr), maximum displacement, RMS
# displacement (bohr), for Opt=Loose, the default, Opt=Tight and Opt=VeryTight.
OPT_CONVERGENCE: dict[str, tuple[float, float, float, float]] = {
    "loose": (2.5e-3, 1.7e-3, 1.0e-2, 6.7e-3), "normal": (4.5e-4, 3.0e-4, 1.8e-3, 1.2e-3),
    "tight": (1.5e-5, 1.0e-5, 6.0e-5, 4.0e-5), "verytight": (2e-6, 1e-6, 6e-6, 4e-6)}

# SCF convergence: Gaussian's SCF=Tight converges the density to 1e-8 (RMS); PySCF converges on the
# energy and the orbital gradient. These values give energies stable to 1e-9 Eh.
SCF_CONV = {"tight": (1e-10, 1e-6), "verytight": (1e-12, 1e-7)}


# Gaussian 16's default frozen core (FC) is FreezeG2 for the 6-31G and 6-311G basis sets and
# FreezeNobleGasCore for all others (Gaussian 16 manual, FC keyword). They differ in two places, as G2
# theory defines its core: FreezeG2 also freezes the filled d shell of the p-block atoms after a transition
# series (3d for Ga–Kr) and leaves the outer s and p core shells of the alkali and alkaline-earth atoms from
# K on active. Checked against Gaussian results in CCCBDB: Ga, Ge, As, Se and Br MP2 energies match with
# 3d frozen for 6-31G*/6-311G* and correlated for 3-21G and cc-pVnZ; Ca MP2 and CCSD(T)/cc-pVTZ match with
# 3s3p frozen, and Ca MP2/6-31G* comes ten times closer with them active.
_ALKALI_ALKALINE_EARTH = {19, 20, 37, 38, 55, 56, 87, 88}


def freezes_g2(basis_keyword: str) -> bool:
    """Whether Gaussian's FC means FreezeG2 for this basis (the 6-31G and 6-311G families)."""
    return basis_keyword.upper().startswith("6-31")


def gaussian_frozen_core(charges: list[int], basis_keyword: str = "") -> int:
    """Number of core orbitals Gaussian 16 freezes by default (FC) for these nuclear charges and basis."""
    g2 = freezes_g2(basis_keyword)
    n = 0
    for z in charges:
        if z <= 2:
            core = 0
        elif z <= 10:
            core = 1  # [He]
        elif z <= 18:
            core = 5  # [Ne]
        elif z <= 30:
            core = 9  # [Ar]
        elif z <= 36:
            core = 14 if g2 else 9  # [Ar]3d10 with FreezeG2
        elif z <= 48:
            core = 18  # [Kr]
        elif z <= 54:
            core = 23 if g2 else 18  # [Kr]4d10 with FreezeG2
        elif z <= 71:
            core = 27  # [Xe]
        elif z <= 80:
            core = 34  # [Xe]4f14
        elif z <= 86:
            core = 39 if g2 else 34  # [Xe]4f14 5d10 with FreezeG2
        else:
            core = 43  # [Rn]
        if g2 and z in _ALKALI_ALKALINE_EARTH:
            core -= 4  # G2 correlates the outer s and p core shells
        n += core
    return n


@dataclass(frozen=True)
class Solvent:
    name: str  # display name, as in the Minnesota solvent descriptor database
    key: str  # PySCF's own name for it in that table, which its solvent models are set to
    epsilon: float
    gaussian: str  # Gaussian SCRF solvent keyword ("" when Gaussian has none: written as Generic)
    descriptors: tuple[float, ...] = field(default=())


#: Three of PySCF's table names have lost their spaces (``formicacid``); shown as the database writes them.
SOLVENT_NAMES = {"formicacid": "formic acid", "hexanoicacid": "hexanoic acid",
                 "N-methylformamide(E/Zmixture)": "N-methylformamide (E/Z mixture)"}

# Gaussian's SCRF solvent keywords for the database names that differ (case-insensitive match otherwise).
GAUSSIAN_SOLVENT_NAMES = {
    "water": "Water", "acetonitrile": "Acetonitrile", "methanol": "Methanol", "ethanol": "Ethanol",
    "chloroform": "Chloroform", "dichloromethane": "Dichloromethane", "dimethylsulfoxide": "DiMethylSulfoxide",
    "N,N-dimethylformamide": "N,N-DiMethylFormamide", "tetrahydrofuran": "TetraHydroFuran", "toluene": "Toluene",
    "benzene": "Benzene", "acetone": "Acetone", "carbon tetrachloride": "CarbonTetraChloride",
    "diethylether": "DiethylEther", "n-hexane": "n-Hexane", "n-heptane": "Heptane", "cyclohexane": "CycloHexane",
    "1-octanol": "n-Octanol", "pyridine": "Pyridine", "aniline": "Aniline", "nitromethane": "NitroMethane",
    "chlorobenzene": "ChloroBenzene", "1,4-dioxane": "1,4-Dioxane", "1,2-dichloroethane": "1,2-DiChloroEthane",
    "ethylethanoate": "EthylEthanoate", "formamide": "Formamide", "acetic acid": "AceticAcid",
    "2-propanol": "2-Propanol", "1-butanol": "1-Butanol", "carbon disulfide": "CarbonDiSulfide",
}


def solvents() -> list[Solvent]:
    """The 179 solvents of the SMD parameter set (Minnesota Solvent Descriptor Database)."""
    from pyscf.solvent import _solvent_data

    out = []
    for name, desc in sorted(_solvent_data.solvent_db.items(), key=lambda kv: kv[0].lower()):
        if not name:
            continue
        out.append(Solvent(name=SOLVENT_NAMES.get(name, name), key=name, epsilon=float(desc[5]),
                           gaussian=GAUSSIAN_SOLVENT_NAMES.get(name, ""), descriptors=tuple(float(v) for v in desc)))
    return out


def solvent(name: str) -> Solvent:
    key = name.strip().lower()
    for s in solvents():
        # Its own name, the name PySCF's table has (settings saved before the spaces were put back), or Gaussian's keyword.
        if key in (s.name.lower(), s.key.lower()) or s.gaussian.lower() == key:
            return s
    raise ValueError(f"unknown solvent {name!r}")


def as_json() -> dict[str, object]:
    """The catalogue as sent to the interface."""
    return {
        "methods": [{"keyword": m.keyword, "family": m.family, "validated": m.validated, "hessian": m.hessian,
                     "nmr": m.nmr, "dispersions": m.dispersions, "builtinDispersion": m.builtin_dispersion,
                     "note": m.note, "aliases": list(m.aliases)} for m in METHODS],
        "bases": [{"keyword": b.keyword, "family": b.family, "cartesian": b.cartesian, "ecp": b.ecp,
                   "validated": b.validated, "gaussianExtra": b.gaussian_extra, "aliases": list(b.aliases)} for b in BASES],
        "solvents": [{"name": s.name, "epsilon": s.epsilon, "gaussian": s.gaussian} for s in solvents()],
        "grids": list(GRIDS),
    }
