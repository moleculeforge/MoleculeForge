"""Molecule, SCF and correlated energies with Gaussian's defaults (runs in the worker process).

The functions here import PySCF lazily: the sidecar imports this module only to describe the catalogue,
and the calculations run in a spawned worker process.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np

from . import catalog, frame, gaussian_basis, moving_grid
from . import dispersion as _disp
from .errors import QcError

# CODATA 2010, the constants Gaussian 16 uses (and PySCF's bohr): P. J. Mohr, B. N. Taylor and D. B.
# Newell, J. Phys. Chem. Ref. Data 41, 043109 (2012).
BOHR = 0.52917721092  # Å
HARTREE_EV = 27.21138503
HARTREE_KCAL = 627.5094743
DEBYE_AU = 0.3934302865  # 1 D in e·bohr


@dataclass
class Settings:
    method: catalog.Method
    basis: catalog.Basis
    charge: int = 0
    multiplicity: int = 1
    reference: str = "auto"  # auto | restricted | unrestricted | restricted-open
    grid: str = "ultrafine"
    scf: str = "tight"
    dispersion: str = "none"  # none | gd3 | gd3bj (GD2 and ωB97X-D's term come with their methods)
    solvent_model: str = "none"  # none | pcm | cpcm | smd
    solvent: str = "water"
    frozen_core: bool = True
    stable: bool = True
    max_memory: int = 4000  # MB

    def __post_init__(self) -> None:
        if self.reference in ("restricted", "restricted-open"):  # whether there are open shells, the multiplicity says
            self.reference = "restricted-open" if self.multiplicity > 1 else "restricted"

    @classmethod
    def from_payload(cls, p: dict[str, Any]) -> Settings:
        method, dispersion = catalog.method(p["method"]), p.get("dispersion", "none")
        if method.builtin_dispersion:  # it brings its own, and that only
            dispersion = "none"
        elif dispersion != "none" and dispersion not in method.dispersions:
            raise QcError("QC_DISPERSION_METHOD", dispersion=dispersion.upper(), method=method.keyword)
        return cls(method=method, basis=catalog.basis(p["basis"]), charge=int(p.get("charge", 0)),
                   multiplicity=int(p.get("multiplicity", 1)), reference=p.get("reference", "auto"),
                   grid=p.get("grid", "ultrafine"), scf=p.get("scf", "tight"), dispersion=dispersion,
                   solvent_model=p.get("solventModel", "none"), solvent=p.get("solvent", "water"),
                   frozen_core=bool(p.get("frozenCore", True)), stable=bool(p.get("stable", True)),
                   max_memory=int(p.get("maxMemoryMb", 4000)))

    @property
    def open_shell(self) -> bool:
        return self.multiplicity > 1

    @property
    def unrestricted(self) -> bool:
        if self.reference == "unrestricted":
            return True
        if self.reference in ("restricted", "restricted-open"):
            return False
        return self.open_shell

    def dispersion_parameters(self) -> _disp.Parameters | None:
        return _disp.for_method(self.dispersion, self.method.d3, self.method.builtin_dispersion)

    def label(self) -> str:
        """Gaussian-style level of theory, e.g. "UB3LYP-D3BJ/6-31G(d) SCRF(SMD, water)"."""
        m = self.method
        prefix = "U" if self.unrestricted else "RO" if self.open_shell else "R"
        if m.family == "wavefunction" and prefix == "R":
            prefix = ""  # MP2 is what everyone calls it
        name = prefix + m.keyword
        if self.dispersion == "gd3":
            name += "-D3"
        elif self.dispersion == "gd3bj":
            name += "-D3BJ"
        text = f"{name}/{self.basis.keyword}"
        if self.solvent_model != "none":
            text += f" SCRF({self.solvent_model.upper()}, {self.solvent})"
        return text


# Elements that take the basis set's effective core potential.
def _ecp_elements(basis: catalog.Basis, charges: list[int]) -> set[int]:
    if not basis.ecp:
        return set()
    lowest = 11 if basis.ecp == "lanl2dz" else 37
    return {z for z in charges if z >= lowest}


def build_mol(symbols: list[str], coords_angstrom: np.ndarray[Any, Any], s: Settings) -> Any:
    from pyscf import gto
    from pyscf.data import elements as pel

    charges = [pel.charge(sym) for sym in symbols]
    missing = [symbol for symbol in sorted(set(symbols)) if not _has_basis(symbol, s.basis)]
    if missing:
        raise QcError("QC_BASIS_ELEMENTS", basis=s.basis.keyword, elements=", ".join(missing))
    ecp_z = _ecp_elements(s.basis, charges)
    ecp = {pel.ELEMENTS[z]: s.basis.ecp for z in ecp_z} if ecp_z else {}
    electrons = sum(charges) - s.charge
    fits = electrons >= s.multiplicity - 1 and (electrons - s.multiplicity) % 2 == 1
    try:
        mol = gto.M(atom=[(sym, tuple(float(v) for v in xyz)) for sym, xyz in zip(symbols, coords_angstrom, strict=True)],
                    unit="Angstrom", basis=basis_for(s.basis, symbols), ecp=ecp, cart=s.basis.cartesian, charge=s.charge,
                    spin=s.multiplicity - 1, verbose=0, max_memory=s.max_memory)
    except Exception as exc:
        if fits:
            raise QcError("QC_BUILD_FAILED", reason=str(exc)) from None
    if not fits:
        raise QcError("QC_CHARGE_MULTIPLICITY", charge=s.charge, multiplicity=s.multiplicity, electrons=electrons)
    if max(mol.nelec) > mol.nao:  # triplet helium with STO-3G
        raise QcError("QC_BASIS_TOO_SMALL", basis=s.basis.keyword)
    return mol


def basis_for(basis: catalog.Basis, symbols: list[str]) -> dict[str, Any]:
    """PySCF basis per element: Gaussian's own definition where it differs from PySCF's library."""
    out: dict[str, Any] = {}
    for sym in set(symbols):
        override = gaussian_basis.element_basis(basis.keyword, sym)
        out[sym] = override if override is not None else basis.pyscf
    return out


def _has_basis(symbol: str, basis: catalog.Basis) -> bool:
    from pyscf import gto

    if gaussian_basis.element_basis(basis.keyword, symbol) is not None:
        return True
    if gaussian_basis.lacks_diffuse(basis.keyword, symbol):
        return False
    try:
        return bool(gto.basis.load(basis.pyscf, symbol))
    except Exception:
        return False


_registered = False


def register_functionals() -> None:
    """Register the catalogue's custom functionals (Gaussian's PBE constants) with PySCF, once per process."""
    global _registered
    if _registered:
        return
    from pyscf.dft import libxc

    for name, base in catalog.CUSTOM_FUNCTIONALS.items():
        ext = {xid: params for xid, params in catalog.GAUSSIAN_PBE_PARAMETERS.items()}
        libxc.register_custom_functional_(name, base, ext_params=ext)
    _registered = True


def make_scf(mol: Any, s: Settings, axes: np.ndarray[Any, Any] | None = None) -> Any:
    """The SCF object (not yet run) with Gaussian's grid, convergence and solvation settings. The grid and a solvent's cavity lie along
    ``axes`` (columns), the molecule's own (``frame.axes``) if none are given."""
    from pyscf import dft, scf

    register_functionals()
    m = s.method
    if axes is None:
        axes = frame.axes(np.array(_nuclear_charges(mol)), mol.atom_coords())
    restricted_open = s.reference == "restricted-open" and s.open_shell
    if m.xc is None:
        mf = scf.ROHF(mol) if restricted_open else scf.UHF(mol) if s.unrestricted else scf.RHF(mol)
    else:
        mf = dft.ROKS(mol) if restricted_open else dft.UKS(mol) if s.unrestricted else dft.RKS(mol)
        mf.xc = m.xc
        mf.grids.atom_grid = catalog.GRIDS[s.grid]
        frame.turn_grid(mf.grids, axes)
    mf.conv_tol, mf.conv_tol_grad = catalog.SCF_CONV[s.scf]
    mf.max_cycle = 256
    mf.diis_space = 12
    mf.max_memory = s.max_memory
    if s.solvent_model in ("pcm", "cpcm"):
        from pyscf.data import radii

        solvent = catalog.solvent(s.solvent)
        mf = mf.PCM()
        mf.with_solvent.method = "IEF-PCM" if s.solvent_model == "pcm" else "C-PCM"
        mf.with_solvent.eps = solvent.epsilon
        # Gaussian's cavity: UFF radii scaled by 1.1.
        mf.with_solvent.radii_table = 1.1 * radii.UFF
    elif s.solvent_model == "smd":
        solvent = catalog.solvent(s.solvent)
        mf = mf.SMD()
        mf.with_solvent.solvent = solvent.name
    if s.solvent_model != "none":
        mf.with_solvent = frame.turn_cavity(mf.with_solvent, axes)
    return mf


#: The integration grid has directions of its own: a radical whose electron hole can lie in either of two equal orbitals (OH, the
#: fluorine atom) changes its energy by up to about 1e-6 Eh when the hole is turned in the grid. Two solutions closer than this (Eh)
#: are one state.
SAME_STATE = 1e-5
#: Cycles of DIIS over which the orbital gradient has to fall by a fifth, once the energy changes by less than a hundred times its
#: threshold in each.
STALLED, CREEPING = 6, 100
#: Cycles after which DIIS is given up if the orbital gradient has not come down to a new least value.
WANDERING = 40
#: How far above its threshold the orbital gradient may be where it no longer falls: the energy is then right to 1e-9 hartree but
#: for the unevenness of the grid.
UNEVEN = 10
#: What a step of the second-order SCF that raised the energy leaves of the size of the next ones.
SHORTER = 0.25


class _Watch:
    """PySCF's test for the end of the SCF, which also ends it where it no longer gets on. The hole of OH or of an oxygen atom can
    turn at no cost but the integration grid's unevenness. DIIS has the energy to nine digits after ten cycles and then creeps along
    that direction for hundreds more, its orbital gradient just above the threshold. The second-order SCF can come to rest there as
    well; it is the ``last`` resort, so it may stop short only near the threshold. In that flat direction it also takes steps so long
    that the energy rises, falls back, and takes them again: they get shorter. DIIS can also wander for ever, between two orbitals
    that take turns in being the lower one."""

    def __init__(self, *, last: bool = False) -> None:
        self.gradients: list[float] = []
        self.least, self.idle = math.inf, 0
        self.ended = self.stalled = False
        self.last = last

    def __call__(self, scf: dict[str, Any]) -> bool:
        change, gradient = abs(float(scf["e_tot"] - scf["last_hf_e"])), float(scf["norm_gorb"])
        energy, orbitals = change < float(scf["conv_tol"]), gradient < float(scf["conv_tol_grad"])
        if scf["scf_conv"]:  # after the last diagonalisation, without the level shift: it can still go to other orbitals
            if self.ended:
                self.stalled = self.stalled or gradient > UNEVEN * scf["conv_tol_grad"]
                return change < CREEPING * float(scf["conv_tol"])
            return energy or orbitals  # as PySCF has it, with looser thresholds
        if energy and orbitals:
            return True
        if self.last and scf["e_tot"] - scf["last_hf_e"] > CREEPING * float(scf["conv_tol"]):
            scf["mf"].max_stepsize *= SHORTER
        self.least, self.idle = (gradient, 0) if gradient < 0.9 * self.least else (self.least, self.idle + 1)
        if self.idle >= WANDERING and not self.last:
            self.ended = True
        self.gradients = [*self.gradients[-STALLED:], gradient] if change < CREEPING * scf["conv_tol"] else []
        if len(self.gradients) > STALLED and gradient > 0.8 * self.gradients[0]:
            self.stalled = gradient > UNEVEN * scf["conv_tol_grad"]
            self.ended = not (self.last and self.stalled)
        return self.ended


def _diis(mf: Any, dm0: Any) -> bool:
    """Run the SCF by DIIS; whether it got to a solution."""
    watch = mf.check_convergence = _Watch()
    mf.kernel(dm0=dm0)
    mf.check_convergence = None
    return bool(mf.converged) and not watch.stalled


def _second_order(mf: Any, dm0: Any) -> None:
    """Run the SCF by PySCF's second-order solver."""
    newton = mf.newton()
    newton.check_convergence = _Watch(last=True)
    newton.ah_conv_tol = newton.ah_lindep = 1e-20  # with PySCF's own it takes steps of zero below a gradient of 1e-7
    newton.kernel(dm0=dm0)
    mf.mo_coeff, mf.mo_energy, mf.mo_occ = newton.mo_coeff, newton.mo_energy, newton.mo_occ
    mf.e_tot, mf.converged = newton.e_tot, newton.converged


def _converge(mf: Any, dm0: Any, log: Any) -> None:
    """DIIS, then DIIS with level shifting and damping, then the second-order SCF. Where DIIS stalls the shift would not help."""
    if _diis(mf, dm0):
        return
    if not mf.converged:
        if log:
            log("SCF did not converge with DIIS; retrying with level shifting and damping")
        mf.level_shift, mf.damp = 0.3, 0.3
        done = _diis(mf, mf.make_rdm1())
        mf.level_shift, mf.damp = 0.0, 0.0
        if done:
            return
    if log:
        log("finishing with second-order SCF (Newton)")
    _second_order(mf, mf.make_rdm1())


def run_scf(mf: Any, dm0: Any = None, *, stable: bool = False, log: Any = None, on_unstable: Any = None) -> Any:
    """Converge the SCF, trying harder when DIIS does not get there, then (optionally) make sure the solution is a
    minimum rather than a saddle point of the energy among solutions of the same kind: RHF among RHF, UHF
    among UHF (Gaussian's Stable=(Opt,Int)). ``on_unstable`` is told how far the energy fell (hartree) when an
    instability led to another state (see SAME_STATE)."""
    _converge(mf, dm0, log)
    if stable and mf.converged:
        start = float(mf.e_tot)
        for _ in range(3):
            try:
                mo, _, is_stable, _ = mf.stability(return_status=True)
            except Exception:  # some solvent/ROHF combinations have no stability analysis
                break
            if is_stable:
                break
            if log:
                log("SCF solution was unstable; following the instability to a lower solution")
            before = float(mf.e_tot)
            _converge(mf, mf.make_rdm1(mo, mf.mo_occ), log)
            if before - float(mf.e_tot) < SAME_STATE:
                break
        if start - float(mf.e_tot) > SAME_STATE and on_unstable is not None:
            on_unstable(start - float(mf.e_tot))
    return mf


def frozen_orbitals(mol: Any, s: Settings) -> int:
    """Gaussian's frozen core (FC), less the orbitals an ECP already removes."""
    if not s.frozen_core:
        return 0
    n = catalog.gaussian_frozen_core([int(z) for z in mol.atom_charges()], s.basis.keyword)
    if mol.has_ecp():
        # atom_charges() are effective charges with an ECP; count from the full nuclear charges.
        from pyscf.data import elements as pel

        full = [pel.charge(mol.atom_pure_symbol(i)) for i in range(mol.natm)]
        n = catalog.gaussian_frozen_core(full, s.basis.keyword) - sum(mol.atom_nelec_core(i) for i in range(mol.natm)) // 2
    return max(0, n)


@dataclass
class Energies:
    scf: float
    dispersion: float = 0.0
    correlation: float = 0.0
    correlation_label: str = ""  # English, for exports and the assistant
    correlation_method: str = ""  # the method the correlation energy is of (the interface names it in its language)
    correlation_scale: float | None = None  # a double hybrid's share of MP2 correlation
    triples: float = 0.0
    corr_object: Any = None

    @property
    def total(self) -> float:
        return self.scf + self.dispersion + self.correlation + self.triples


def _semicanonical(mf: Any) -> Any:
    """A restricted open-shell solution as an unrestricted one with the same energy, each spin's occupied and empty
    orbitals canonical among themselves, as ROMP2, ROCCSD(T) and their like are defined (Knowles et al., Chem. Phys.
    Lett. 186, 130 (1991); Watts, Gauss and Bartlett, J. Chem. Phys. 98, 8718 (1993)). PySCF does so for MP2 only; its
    triples from the orbitals as they are were off by up to 6e-5 Eh."""
    from pyscf.mp import romp2

    out = mf.to_uhf()
    out.mo_coeff, out.mo_energy, out.mo_occ, _ = romp2.semi_canonicalize(mf)
    return out


def _excitations(mf: Any, frozen: int) -> tuple[bool, bool]:
    """Whether two, and whether three electrons can be excited at once: not in H, H2+ or Li (one electron outside the
    core), nor where the basis set leaves no empty orbitals (the noble gases with STO-3G). Then a correlation energy,
    or its triples, is zero, which PySCF's programs do not say: they stop."""
    electrons = mf.mol.nelec
    empty = [np.shape(mf.mo_coeff)[-1] - n for n in electrons]
    most = [min(n - frozen, v) for n, v in zip(electrons, empty, strict=True)]  # per spin
    return (sum(min(k, 2) for k in most) >= 2, sum(min(k, 3) for k in most) >= 3)


def correlated(mf: Any, s: Settings, log: Any = None) -> Energies:
    """The method's energy on top of a converged SCF: dispersion, MP2 share, MP2/CISD/CCSD/CCSD(T)."""
    from pyscf import cc, ci, mp

    mol = mf.mol
    out = Energies(scf=float(mf.e_tot))
    disp = s.dispersion_parameters()
    if disp is not None:
        out.dispersion = _disp.energy_gradient([int(z) for z in _nuclear_charges(mol)], mol.atom_coords(), disp)[0]
    m = s.method
    nfc = frozen_orbitals(mol, s)
    frozen = nfc or None
    doubles, triples = _excitations(mf, nfc)
    if not doubles:
        return out
    if m.keyword in ("CISD", "CCSD", "CCSD(T)") and mf.istype("ROHF"):
        mf = _semicanonical(mf)
    if m.mp2_fraction:
        pt = mp.MP2(mf, frozen=frozen)
        e_corr = pt.kernel()[0]
        out.correlation = m.mp2_fraction * float(e_corr)
        out.correlation_label = f"{m.mp2_fraction:g} × MP2 correlation (Kohn–Sham orbitals)"
        out.correlation_method, out.correlation_scale = "MP2", float(m.mp2_fraction)
        out.corr_object = pt
    elif m.keyword == "MP2":
        pt = mp.MP2(mf, frozen=frozen)
        out.correlation = float(pt.kernel()[0])
        out.correlation_label = "MP2 correlation"
        out.correlation_method = "MP2"
        out.corr_object = pt
    elif m.keyword == "CISD":
        cisd = ci.CISD(mf, frozen=frozen)
        cisd.conv_tol = 1e-10
        cisd.kernel()
        if not cisd.converged:
            raise QcError("QC_NOT_CONVERGED", method="CISD")
        out.correlation = float(cisd.e_corr)
        out.correlation_label = "CISD correlation"
        out.correlation_method = "CISD"
        out.corr_object = cisd
    elif m.keyword in ("CCSD", "CCSD(T)"):
        ccsd = cc.CCSD(mf, frozen=frozen)
        ccsd.conv_tol = 1e-10
        ccsd.conv_tol_normt = 1e-8
        ccsd.max_cycle = 60
        if log:
            log("CCSD iterations")
        integrals = ccsd.ao2mo()
        ccsd.kernel(eris=integrals)
        if not ccsd.converged:
            # The amplitude that turns a hole between two almost equal orbitals (OH in a solvent's cavity) creeps for
            # hundreds of cycles after the energy stands still: go on, more slowly converging molecules too, to
            # PySCF's own threshold for the amplitudes.
            ccsd.conv_tol_normt, ccsd.max_cycle = 1e-6, 140
            ccsd.kernel(ccsd.t1, ccsd.t2, integrals)
        if not ccsd.converged:
            raise QcError("QC_NOT_CONVERGED", method="CCSD")
        out.correlation = float(ccsd.e_corr)
        out.correlation_label = "CCSD correlation"
        out.correlation_method = "CCSD"
        out.corr_object = ccsd
        if m.keyword == "CCSD(T)" and triples:
            if log:
                log("(T) triples correction")
            out.triples = float(ccsd.ccsd_t(eris=integrals))
    return out


def _nuclear_charges(mol: Any) -> list[int]:
    """Real nuclear charges (with an ECP, atom_charges() would give the effective ones)."""
    from pyscf.data import elements as pel

    return [pel.charge(mol.atom_pure_symbol(i)) for i in range(mol.natm)]


def nuclear_charges(mol: Any) -> list[int]:
    return _nuclear_charges(mol)


def total_gradient(mf: Any, s: Settings, energies: Energies) -> np.ndarray[Any, Any]:
    """Analytic gradient of the method's energy (Eh/bohr), dispersion included."""
    m = s.method
    if m.mp2_fraction:
        raise QcError("QC_NO_GRADIENT", method=m.keyword)
    if energies.corr_object is None:
        grad = moving_grid.gradient(mf)
    elif m.keyword != "CCSD(T)" or not _excitations(mf, frozen_orbitals(mf.mol, s))[1]:
        grad = energies.corr_object.nuc_grad_method().kernel()
    else:
        if s.unrestricted:
            from pyscf.grad import uccsd_t as grad_t
        else:
            from pyscf.grad import ccsd_t as grad_t
        grad = grad_t.Gradients(energies.corr_object).kernel()
    total: np.ndarray[Any, Any] = np.asarray(grad, dtype=float)
    disp = s.dispersion_parameters()
    if disp is not None:
        total = total + _disp.energy_gradient(_nuclear_charges(mf.mol), mf.mol.atom_coords(), disp)[1]
    return total


def spin_contamination(mf: Any) -> tuple[float, float] | None:
    """<S²> and the exact S(S+1) for unrestricted references."""
    if not hasattr(mf, "spin_square") or np.asarray(mf.mo_occ).ndim != 2:
        return None
    s2, _ = mf.spin_square()
    s = mf.mol.spin / 2
    return float(s2), s * (s + 1)
