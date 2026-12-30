# MoleculeForge user guide

MoleculeForge lets you draw a molecule, check it as you go, repair its 3D geometry in one click,
explore the elements, keep a library of structures, and compute their properties. Everything runs
on your computer: nothing is uploaded, and no internet connection is needed.

## Installing

Download from the project's **Releases** page on GitHub. Pick the file for your computer:

| Computer | Download | After downloading |
|---|---|---|
| Windows 10 (1809 or later) or 11, 64-bit | `MoleculeForge_2.0.0_x64-setup.exe` (or the `.msi`) | Run it. Installs for the current user; the WebView2 runtime is included. Installing can take several minutes. |
| Mac with Apple silicon (M1 or newer), macOS 14 or later | `MoleculeForge_2.0.0_aarch64.dmg`, in two parts | Join the parts (below), open the `.dmg`, drag MoleculeForge to Applications. |
| Mac with an Intel processor, macOS 14 or later | `MoleculeForge_2.0.0_x64.dmg`, in two parts | As above. |
| Linux, 64-bit (glibc 2.35 or later: Ubuntu 22.04, Debian 12, Fedora 36 or newer) | `MoleculeForge_2.0.0_amd64.deb` or `.AppImage`, in two parts each | Join the parts. `.deb`: `sudo apt install ./MoleculeForge_2.0.0_amd64.deb`. AppImage: make it executable and run it. |

Every installer contains all the calculation engines, the element and molecule data, and the AI
model, so nothing has to be downloaded after installation and the app never goes online.

**Joining parts.** GitHub limits each download to 2 GB, and the macOS and Linux installers are
larger because they include the bigger AI model, so they are published as `.part1` and `.part2`.
Put both parts in one folder, open Terminal there (for the Downloads folder, run `cd ~/Downloads`)
and join them, for example:

```bash
cat MoleculeForge_2.0.0_aarch64.dmg.part1 MoleculeForge_2.0.0_aarch64.dmg.part2 > MoleculeForge_2.0.0_aarch64.dmg
```

The release notes list the exact command for each file and a `SHA256SUMS.txt` to check the result.

**First launch.** The installers are not code-signed, so the system asks once:

* Windows: if SmartScreen shows *Windows protected your PC*, click **More info**, then **Run anyway**.
* macOS: if macOS says it cannot verify the app, or that the app *is damaged*, run
  `xattr -cr /Applications/MoleculeForge.app` in Terminal and open it again. This tells macOS you
  trust the app and the calculation engines inside it. (Alternatively, click **Done**, open
  **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.)
* Linux: nothing extra. Some distributions need FUSE 2 for AppImages (`libfuse2`).

The app needs about 7 GB of free disk space and 8 GB of memory (16 GB is more comfortable when the
assistant and a large simulation run together).

On Windows, one thing differs: Windows installers cannot be larger than 2 GB, so they bundle a
smaller model (Qwen3-1.7B). The larger model used on macOS and Linux (Qwen3-4B-Instruct-2507) can be
downloaded separately (`Qwen3-4B-Instruct-2507-Q4_K_M.gguf` from unsloth/Qwen3-4B-Instruct-2507-GGUF
on Hugging Face) and loaded from **Assistant → Language model**. The quantum-chemistry engine (PySCF)
is the same on every platform.

## Trying MoleculeForge Lite (web browser or Android)

MoleculeForge Lite is a free trial with the same screens. Its chemistry engine (RDKit and
OpenChemLib, compiled to WebAssembly) runs on your phone, tablet or computer: nothing you draw or
compute is uploaded.

* **In a browser:** open the trial's web address (the release notes link it). The first visit
  downloads the chemistry engine (several megabytes); after that it opens from the device and works
  offline. To keep it like an app, use the browser's **Install** or **Add to Home screen**. It needs
  Chrome or Edge 98, Firefox 114, Safari 16.4 or newer.
* **On Android (8.0 or newer):** download `MoleculeForge-Lite_…_android.apk` from the Releases page
  on the phone and open it. Allow installing apps from your browser or Files app when asked, then
  tap **Install**. If Google Play Protect warns about an unknown developer, tap **More details**,
  then **Install anyway**. The app has no internet access at all.

What the trial includes: drawing with live bond validation and automatic fixes, one-click repair
(MMFF94 geometry) with its report (exported as Markdown), molecular properties (descriptors,
drug-likeness rules, pKa estimates, an MMFF94 geometry, shape and surface areas), minimisation with
MMFF94 or MMFF94s, the periodic table, and the molecule library. Molecular dynamics, docking,
quantum chemistry (GFN2-xTB, PM7, B3LYP: energies, orbitals, IR spectra, thermochemistry), the AI
assistant, PDF reports and opening InChI, XYZ or PDB files are in the desktop app; the trial marks
each of them and links to the download. It opens and shows molecules that MMFF94 does not cover, such as
metal complexes, but minimising or repairing them needs the desktop app too. **About** (the ⓘ button in the top bar) lists the
open-source components and their licences.

**On a phone** the navigation moves to the bottom of the screen, and the drawing area shows 2D or 3D
(switch at the bottom of the canvas). Tap an element, then tap the canvas to place an atom; drag
outward from an atom to bond a new one; with two fingers, drag to move the view and pinch to zoom.
The bar under the tools shows whether all bonds are valid and the formula: tap it for the full
inspector (name, weight, selection, settings).

**Your saved molecules**, and the molecule open on the canvas, are kept by the browser (or the app)
on that device. Clearing the site's data, or uninstalling the app, removes them, so use **Library →
Export SDF** to keep a copy. A browser set to block site data keeps nothing: a notice at the top of
the page and in the library then says that what you save lasts only until the tab is closed. Files
you export are downloaded by the browser; on Android, a **Save as** screen asks where to put them.

## Your first molecule (about one minute)

The first time you open the app, and once after updating from version 1, a short guide builds
water with you:

1. Press **O**, then click the 3D view to place an oxygen atom.
2. The builder adds its two hydrogens at once, where VSEPR theory puts them. (With **Automatic
   hydrogens** off, press **H** and click the oxygen twice instead.)
3. Each edit is checked as soon as you make it. With **Live physics** on, the force field then
   relaxes the molecule into its real shape, with the H–O–H angle near 104°.

## Building in 3D (Build)

Build opens in the 3D builder: you build the molecule where it lives, in three dimensions, and the
2D sketch follows. Every atom you add arrives with a sensible geometry, so there is nothing to
"clean up" before a calculation.

| Action | How |
|---|---|
| Choose an element | Click it in the toolbar, press its key (**C H N O S P F**, **L** = Cl, **B** = Br, **I**), or open the full periodic table from the grid button |
| Place an atom | Click empty space in the 3D view. With **Automatic hydrogens** on, it comes with the hydrogens its valence needs: C gives CH₄, N gives NH₃, O gives H₂O |
| Grow the structure | Click a hydrogen to put the chosen element in its place, or Shift-click any atom to bond a new atom to it. Clicking an atom of the chosen element also grows from it. The new atom goes on the side of the atom you click; a translucent preview shows where before you click |
| Change an element | Click an atom of another element. Its hydrogens are adjusted to the new valence |
| Bond order | Keys **1–4** choose single, double, triple or aromatic for the bond tool. With the bond tool, click an atom to grow a carbon with that bond, or click a bond to give it that order (click again to cycle). Hydrogens are removed or added to match |
| Close a ring, join two molecules | With the bond tool, Shift-click an atom to bond it to the atom selected last (after growing a chain, its newest atom). Or select two atoms and press **Bond these atoms** in the inspector |
| Rings, groups and building blocks | The build palette (**Shift B**, or the shapes button): 14 rings, 21 functional groups, the 20 amino acids and 5 nucleobases, each with a force-field geometry. Choose one, then click an atom to attach it in place of one of the atom's hydrogens, on the side you click; or click empty space to add it on its own. The drawing at the bottom of the palette shows the atom it bonds through (the dashed stub); click a circled atom to bond through that one instead, for example 2-, 3- or 4-pyridyl. The search box finds fragments by name in your language or in English |
| Charge | **Q**, then click an atom (Shift-click lowers the charge). Hydrogens follow the charge: NH₃ becomes NH₄⁺ |
| Move | **G**, then drag an atom to move its whole molecule, or the selection if the atom is in it. Shift-drag turns it about its centre. Each drag is one undo step |
| Measure and set geometry | **M**, then pick 2, 3 or 4 atoms: the inspector shows the distance, angle or dihedral, and a box to type an exact value. **Set** meets the value exactly by moving the smaller side of the bond, so the bulk of the molecule stays put. Inside a ring, or between two atoms of one molecule that are not bonded, the last atom you picked moves, with the groups it carries; between two molecules, the second molecule moves whole. A decimal comma works as well as a point |
| Select | **V**, then click atoms (Shift-click adds more). **Delete** removes the selection; with automatic hydrogens, the neighbours get their hydrogens back |
| Erase | **E**, then click an atom or a bond |
| Turn, zoom, pan | Drag empty space to turn the view, scroll to zoom, right-drag to pan. From the keyboard, see below |
| Undo / redo | **Ctrl Z** / **Ctrl Y** (⌘ on macOS), back to the start of the session. On large structures the history keeps about 100 MB of steps and lets the oldest go (a 20,000-atom structure can be opened some thirty times over and each opening undone); the latest step can always be undone. Starting a new molecule, and opening one (a file, a library molecule, a calculation's structure), are steps too: the molecule they replace is one undo away, and the notice that reports them has an **Undo** button that brings it back |
| Clean up 3D geometry | The lightning button: one force-field relaxation of the whole structure, as its own undo step |
| Fit to view | **Shift F** (F on its own picks fluorine) |
| 2D sketch | The layout switch at the bottom: 2D only, 2D and 3D side by side, or 3D only. The choice is remembered. The sketch follows what you do in 3D: turn a double bond over, and it shows the other isomer. Edits made in 3D while the sketch was hidden are laid out afresh when it is shown again |
| Build from a SMILES | Type or paste a SMILES string in the inspector's **SMILES** field and press **Enter**: the structure is built in 3D in place of the one on the canvas, and **Undo** in the notice brings that one back. Text after the SMILES names the molecule (`c1ccccc1O phenol`). The field shows the SMILES of the structure on the canvas as you build; **Escape** puts it back after you have typed over it |

**Without a mouse.** Every control of Build is reached with **Tab**. The canvas itself takes a mouse,
a pen or touch, so from the keyboard you build and change a structure with the **SMILES** field.
Once the 3D view has the focus, the arrow keys turn the structure (in smaller steps with Shift),
**+** and **-** zoom, and **0** or **Home** fit it to the view. Screen readers are told the formula
and number of atoms each view shows. Changing a single atom, or setting a distance or angle, still
needs a pointer to pick the atoms.

**How the builder places atoms.** The geometry around each atom follows VSEPR theory: the number of
electron domains is the number of bonded neighbours plus the lone pairs left from the atom's
valence electrons (after its charge and bonds), and the domains take the ideal arrangement for
their number: linear, trigonal planar, tetrahedral, trigonal bipyramidal, octahedral or pentagonal
bipyramidal (so sp³ carbon is tetrahedral, the oxygen of water bent, an amide nitrogen planar, and
SF₆ octahedral). Bond lengths come from covalent radii for the bond order. New hydrogens are turned
about their bond to the least crowded position (the staggered conformation of ethane, for
example), and hydrogens that are already there stay where they are. This is a sound starting
geometry, not an optimised one: with **Live physics** on, the force field relaxes the structure
after every edit; for accurate geometries, optimise with a quantum-chemistry method (see
[QUANTUM.md](QUANTUM.md)).

A molecule built from a SMILES string is placed differently: of many possible forms (chairs, boats,
stretched and folded chains) the app keeps the lowest it finds, and always the same one. How that works,
and what it can miss, is explained in
[From a formula to a 3D structure](PRINCIPLES.md#from-a-formula-to-a-3d-structure). A stereoisomer that
cannot exist, or that is so strained that the force field turns it into another, is refused with that as the
reason, rather than changed to one that can be built.

Values you set by hand (a distance, angle or dihedral, a dragged molecule) are not relaxed away
straight after you set them. Live physics relaxes the whole structure again after your next edit,
so turn it off to keep exact values while you go on building.

### Symmetry

The inspector's **Symmetry** section shows the molecule's point group while you build: C₂ᵥ for
water, T<sub>d</sub> for methane, D₆ₕ for benzene, D∞ₕ for carbon dioxide. The symbols are Schoenflies
symbols, as Gaussian prints them. A symmetry counts when every atom is within the tolerance of the
place the symmetry puts it: **Tight** (0.01 Å), **Normal** (0.05 Å, the default) or **Loose**
(0.15 Å). Every point group from C₁ to Iₕ is recognised, linear molecules included.

**Symmetrise** moves the atoms to where the symmetry puts them, exactly, as one undo step. No atom
moves further than the tolerance, the centre of mass stays where it was, and the molecule is not
turned. In an exactly symmetric structure, symmetry-equivalent bonds are identical and degenerate
orbitals and vibrations are exactly degenerate, so results are clean to compare with tables and
with other programs. Symmetrise before an optimisation to keep the symmetry, or with **Loose** to
tidy a structure drawn by hand.

How the point group is found: candidate rotation axes and mirror planes come from the principal
axes of inertia and from the directions between like atoms. Each candidate is kept if it maps every
atom onto an atom of the same element, within twice the tolerance, after the operation is fitted to
the atoms; the operations kept are completed into a group, and the structure is averaged over that
group. The point group is shown once every hydrogen is in place: for a structure with implicit
hydrogens, the section offers **Add hydrogens** instead. Point groups and Symmetrise are part of the
desktop app.

### Drawing in 2D

The 2D sketch edits the same molecule; the 3D view follows it. Where a double bond has two different groups on each of
its atoms, the structure is the isomer you draw, *cis* or *trans*: what counts is the side on which you draw each group, in
rings of eight atoms or more as well. Drag an atom across the double bond (**V**) and the structure is turned over with it.
The sketch does not say which hand a stereocentre has. Look at the 3D view for that, or type a SMILES with its @ signs.

| Action | How |
|---|---|
| Place an atom | Click an empty spot |
| Grow a bond | Drag outward from an atom, or click an atom to add a bonded atom |
| Bond order | Keys **1–4**, or click an existing bond to cycle its order |
| Change an element | With the atom tool, click an atom of a different element |
| Select / move | **V**, then drag atoms or draw a selection box; with **G**, drag an atom to move its molecule, or drag empty space to pan |
| Rings | Benzene, cyclohexane and cyclopentane buttons in the toolbar: click to add one beside the drawing, or drag it onto the spot where you want it. Build palette fragments work in the sketch too |
| Add hydrogens | **Shift H** |
| Clean up 2D layout | The wand button |

The inspector on the right shows the formula, molecular weight, counts, live validation, and
switches for **Automatic hydrogens**, **Live physics**, **carbon labels** and **hydrogens on
carbon**. Live physics relaxes the 3D shape after each edit you make, for structures of up to 500
atoms (200 in MoleculeForge Lite, whose force field is slower); molecules you open and repaired
structures keep their coordinates until you press **Relax now**. Molecules opened from files or the library are drawn as skeletal formulas, with hydrogens on
carbon hidden; the switch shows them. Stereocentres from a file or the library appear as wedge and
hash bonds.

### Validation messages

Every edit is checked within a fraction of a second. Problems are outlined in red and explained in
plain language, for example *"C atom 1 has 5 bonds; the maximum with charge 0 is 4."* Atom
numbers match the numbers in the repair report and the measure tool. When a fix is unambiguous,
MoleculeForge applies it and tells you **"Bond connection fixed successfully."**, and **Undo**
reverses it. Undo and redo bring back the checks of the structure they restore (its hydrogens and
problems); a fix you undid is not made again.

## One-click repair

Click **Repair** (or press **Shift R**). MoleculeForge fixes valence, charge and aromaticity
problems, adds missing hydrogens, builds 3D coordinates if needed (for a flat sketch, or atoms on top of
each other), and optimises the geometry. Small hydrides and hydrogen peroxide are optimised with B3LYP
density-functional theory; other molecules with the GFN2-xTB quantum method, whose result is checked and
not used where that method is known to be wrong (long bonds to mercury or lead, for example). You can
watch the molecule move while it is optimised. The report lists:

* every connectivity fix and the reason for it;
* every bond length, angle and dihedral that changed (before and after, with units);
* a check of bond lengths and angles against reference ranges;
* the method used at each stage, convergence, and the final energy, with a note where a result was not
  used.

Run repair again on a repaired structure and the report says **Already optimal**: repair never
moves a structure that is already at the minimum. Your stereoisomer is kept; if a force field cannot
hold it, a warning says so. Use **Export PDF** or **Export Markdown** to keep
the report; it is written in the language the app is using.

## Elements

The periodic table shows all 118 elements. Colour the table by family, or by a property such as
electronegativity, atomic radius, ionisation energy, density or melting point. Click an element to
see its data: atomic mass, electron configuration and shells, oxidation states, radii,
electronegativities, ionisation energies, physical properties, isotopes, discovery and uses.

Every value shows its unit, and **Sources** at the end of the card names where each comes from. A value
that has only been calculated, such as the density of the heaviest elements, is marked **Predicted**, and
one that nobody knows **Unknown**; none is filled in with an invented number. Where a number needs a
word of explanation, a note under it says so: that arsenic sublimes, for example, or which form of
carbon a value is for.

## Library

The library holds more than 180 prebuilt molecules, from water and ions to drugs, sugars, amino
acids and solvents, plus everything you save. It is arranged like a periodic table of families.
You can search by name, formula or SMILES, filter to built-in molecules, your own molecules or
favourites, sort by name, recently saved or molecular weight, and star a molecule as a favourite. The open and insert buttons on each card load the
molecule into the editor, in place of the one there (the notice's **Undo** brings that one back), or
add it to the current drawing.

What you type is compared without case and accents, here as in every search of the app: "nuoc" finds
"Nước cất". Each word you type must begin a word of the name, the formula, the SMILES, a tag or the
family; in Chinese, Japanese, Korean and Thai names it is found anywhere. The built-in molecules have
English names in every language.

* **Save to library** (inspector) files your molecule into a family automatically. If an identical
  structure already exists, the app tells you and offers to save it anyway. Tautomers and charge states of a
  molecule are structures of their own; another shape (conformer) is not, but can be saved all the same.
* **Import / Export**: SDF or JSON, for moving collections between computers. JSON brings back everything the
  library holds for each molecule: its 2D drawing, tags, favourite mark and family. SDF, which other programs
  read, brings back the structures, their names and families. An import leaves out what the library already
  has, and keeps shapes of one molecule apart that you saved as separate entries.
* **A damaged library file** (after a crash or a failing disk) is set aside, never deleted, and a
  new library is started with the built-in molecules and the saved molecules and favourites that
  could still be read from it. For a week the library says so, and where the damaged file is kept.

## Simulate

Choose a job, then press **Run**:

| Job | What it computes |
|---|---|
| **Properties** | Formula, masses, charge, logP, polar surface area, drug-likeness (QED, Lipinski, Veber), estimated pKa; GFN2-xTB energies, orbitals and charges; dipole moment; surface area and volume. **Standard** and **Thorough** add vibrational frequencies and the IR spectrum, thermochemistry (ZPE, H, S, G at 298 K), the PM7 heat of formation and B3LYP dipole and polarisability for small molecules. Atoms labelled with an isotope (deuterium, carbon-13) have that isotope's mass in the frequencies and thermochemistry; the IR intensities are then left out, since GFN2-xTB gives nothing to recompute them with (the Quantum screen computes both). |
| **Minimise** | Force-field or quantum geometry optimisation, with live frames. |
| **Dynamics** | Molecular dynamics at a chosen temperature: energies, temperature and radius-of-gyration traces. With MMFF94 on the fastest processor in the computer, or with UFF, for up to 400 atoms, where MMFF94 does not cover the molecule. A run that flies apart is stopped and says why. |
| **Dock** | AutoDock Vina docking of the current molecule into a receptor, with binding modes, affinities and contacts. |

Every number shows its unit and the method that produced it (hover for details), and uncertainties
where they are known. Export results as CSV or JSON. Long jobs show their progress and can be
cancelled; a job keeps running while you work in another view, and coming back shows its progress
and its **Cancel** button. Results are shown for the structure they were computed for: after an edit
they are put aside, and an undo that brings that structure back shows them again. The hardware panel
shows how many CPU cores and which GPU are being used.

## Quantum chemistry (Quantum)

**Quantum** (Ctrl 5) runs ab initio and density-functional calculations on the molecule in Build.
Every setting starts where Gaussian 16 starts by default, so the same level of theory gives the same
energies as Gaussian (to within 10⁻⁵ hartree in the published comparisons; see the
[Validation report](VALIDATION_REPORT.md)). The molecule needs 3D coordinates and all its hydrogens as
atoms, and may have at most 500 atoms: the workspace says when something is missing or the structure is
too large, and offers **Add hydrogens**. Quantum
chemistry needs the desktop app; MoleculeForge Lite does not include the engine.

Set up the calculation on the left, from top to bottom:

| Setting | Choices |
|---|---|
| **Job** | **Energy** (a single point at this geometry), **Optimise** (the nearest minimum), **TS** (a transition state; start close to it), **Scan** (step one distance, angle or dihedral and optimise everything else at each step: click two, three or four atoms in the viewer, then **Use picked atoms**), **IRC** (the reaction path down from an optimised transition state: forward, backward or both, a set number of points each way) |
| **Method** | Hartree–Fock; 35 density functionals by family, from LSDA and PBE through B3LYP, PBE0, M06-2X, TPSSh, CAM-B3LYP and ωB97X-D to the double hybrid B2PLYP; MP2, CISD, CCSD and CCSD(T). ✓ marks methods whose energies were checked against Gaussian 16 |
| **Basis set** | STO-3G; 20 Pople sets from 3-21G to 6-311++G(3df,3pd); Dunning's cc-pVDZ to cc-pV5Z, aug-cc-pVDZ to aug-cc-pVQZ and the core-valence cc-pCVXZ; Karlsruhe def2-SVP to def2-QZVPP (with effective core potentials beyond krypton); LANL2DZ. Pople sets use Cartesian or spherical d and f functions exactly as Gaussian does |
| **Charge** and **Spin multiplicity** | Both start from the molecule itself: the charge is the sum of its formal charges, and the multiplicity follows from the electrons its structure leaves unpaired (1 for a closed shell, 2 for a radical, 3 for molecular oxygen or a triplet carbene, more for a metal complex). They follow the molecule until you set one yourself, and what you set then stays for that structure. An even number of electrons needs an odd multiplicity (1, 3, …) and an odd number an even one; the workspace explains any mismatch before you run |
| **Wavefunction** | Restricted for closed shells and unrestricted otherwise (automatic, as Gaussian chooses), or restricted, unrestricted or restricted open-shell on request |
| **Properties** | Vibrational frequencies and thermochemistry (temperature, pressure and frequency scale factor), Raman activities, NMR shielding (GIAO), excited states for UV-Vis (TD-DFT or Tamm–Dancoff, singlets or triplets), atomic charges (Mulliken, Löwdin, natural, CHelpG or Merz–Kollman; Hirshfeld and CM5 charges also appear when read from a Gaussian output file), Mayer bond orders and the polarisability. A property the chosen method cannot compute is greyed out with the reason. A scan or IRC gives the energy along its path and offers no properties: to compute them at one of its points, use that point's geometry and run **Energy** |
| **Solvent and dispersion** | PCM (IEF-PCM, Gaussian's default), C-PCM or SMD in any of 179 solvents; Grimme's D3 dispersion correction with zero or Becke–Johnson damping (methods that include their own dispersion, such as ωB97X-D, say so) |
| **Advanced** | Integration grid (Fine; UltraFine, Gaussian 16's default; SuperFine), SCF convergence (tight or very tight), optimisation convergence (loose, normal as Gaussian, tight, very tight) and maximum steps, force constants at the start (CalcFC), frozen core, Cartesian or spherical functions, a wavefunction stability check (on by default: the SCF at the starting structure is tested, an unstable solution is followed to a stable one of the same kind before the job starts, and the results say so), and the memory limit |

The **Gaussian route** box shows the same calculation as a Gaussian 16 route line. **Export .gjf**
saves it as a Gaussian input file, to run it in Gaussian and compare; **Read output…** opens an output
file of Gaussian (`.log`, `.out`) or of another program (ORCA, Q-Chem, Psi4's `output.dat`, NWChem, GAMESS
and others), or a Gaussian formatted checkpoint (`.fchk`), and shows its results here: the level of theory
and energy as the file states them, the structure — whose bonds, bond orders and charges are worked out from
its coordinates, so that **Open in Build** gives a molecule you can go on working with, not a set of loose
atoms — an optimisation's or scan's profile, frequencies,
thermochemistry, charges (ESP charges with their fit), NMR shieldings, the polarisability and spectra, so
results from both programs can be compared side by side. A file that ends before the program finished (a
failed or unfinished job) says so.

Press **Run**. The calculation log streams in as it runs (each SCF cycle and optimisation step), the
structure in the viewer follows an optimisation step by step, and **Cancel** stops the job at once,
also after you have worked in another view meanwhile. Results appear in tabs:

* **Summary**: level of theory, total energy and its parts, SCF convergence, HOMO, LUMO and their gap (for
  a radical, the highest occupied and the lowest empty level of either spin, each named with its spin),
  dipole moment, point group, ⟨S²⟩ for open shells, and time taken. Warnings (an optimisation that did not
  converge, spin contamination, a transition state without exactly one imaginary frequency) are
  listed above the tabs. A calculation whose SCF cannot converge stops with an explanation instead.
* **Vibrations**: every mode with its frequency, IR intensity, Raman activity, reduced mass and force
  constant; click a mode to animate it in the viewer. The IR and Raman spectra can be broadened and
  scaled. Imaginary frequencies are flagged: a minimum has none and a transition state exactly one.
* **Thermochemistry**: Gaussian's table (zero-point, thermal energy, enthalpy and free energy, and E,
  Cv and S by contribution), and Grimme's quasi-RRHO free energy beside the harmonic one.
* **Orbitals**: the orbital energies and occupations, for a radical those of the α and of the β electrons,
  each with their own gap; draw any orbital, the electron density or the electrostatic potential on the
  density surface in the viewer, with adjustable isovalue and opacity.
* **Charges**: atomic charges in the chosen schemes, with the fit statistics of ESP charges, and Mayer
  bond orders.
* **NMR**: isotropic shielding and anisotropy for each nucleus, and chemical shifts relative to a
  reference compound computed at the same level of theory (TMS for ¹H, ¹³C and ²⁹Si, CFCl₃ for ¹⁹F;
  NH₃, PH₃ and H₂O for ¹⁵N, ³¹P and ¹⁷O, whose measured scales start elsewhere, so those shifts are offset by
  a constant), with equivalent nuclei averaged.
* **UV-Vis**: excitation energies, wavelengths and oscillator strengths, the main orbital transitions,
  and the broadened spectrum.
* **Profile** (scans and IRC): the energy along the path; move the slider to see the structure at each
  point.
* **Log**: the full calculation log, which **Copy** puts on the clipboard.

**Use this geometry** puts an optimised (or chosen) structure back into Build as one undoable step;
it is offered only while Build holds the structure that was computed (the same atoms joined by the
same bonds). **Open in Build** opens an imported structure there, as one undoable step. How each method works, and which
to choose, is explained in [How MoleculeForge works](PRINCIPLES.md); every setting and its Gaussian
equivalent is listed in the [Quantum chemistry](QUANTUM.md) reference.

## Assistant

Open the assistant with the robot button or **Ctrl J**. Ask about the molecule on the canvas, an
element, or a result, for example *"Is this molecule drug-like?"* or *"Explain the repair."* The
assistant runs on your computer and works out answers by calling MoleculeForge's own tools; each
tool call is shown with its result. It names the methods it relied on, marks its confidence, and
flags any number that did not come from a tool. It answers in the language the interface is set to
(the language button in the top bar). It refuses requests that are unsafe or outside chemistry. On a
typical laptop CPU an answer takes from several seconds to a few minutes; a GPU makes it faster.

Write *this molecule* or its name when you ask for a value: the app then computes it from the open
structure (mass, logP, pKa, dipole moment, orbital energies, IR bands, heat of formation, bond lengths
and angles) before the assistant writes. It does the same for a molecule of the library when you give its
name, and for any structure whose SMILES you type. For a molar mass or for percentages by mass a formula
is enough: *"What is the molar mass of CuSO4·5H2O?"*

The library's names are English: a name in another language is translated by the language model first,
and the answer shows *medium* confidence at most, so check in the list of tools that the right substance
was looked up. Nothing is computed from a structure that the model remembers, as most of those are wrong.
For a substance that the library does not have, draw it in Build, open a file of it or type its SMILES,
then ask again. The assistant's explanations come from the language model, and the smaller one that
Windows installs explains less reliably, above all in languages other than English.

To use a different model, open **Language model** (the chip button in the assistant's header),
choose **Choose a model file…** and pick any GGUF language model on your computer. Larger models answer
better but need more memory. The choice is remembered; **Use the bundled model** switches back.

## Language and appearance

MoleculeForge is available in 12 languages: Bahasa Indonesia, Deutsch, English, Español, Français,
Português (Brasil), Tiếng Việt, Русский, ไทย, 日本語, 简体中文 and 한국어. On first start it uses
the first of your browser's or system's preferred languages that it has: Austrian German opens in
German, European Portuguese in Brazilian Portuguese, and Chinese for mainland China or Singapore in
Simplified Chinese (Traditional Chinese is not available yet, so it opens in English unless you
also prefer one of the others). Switch at any time with the language button in the top bar or the
command palette (**Ctrl K**); no restart is needed and the choice is remembered. The web edition
downloads only the language you use.

Numbers follow the language you choose (1,54 Å in German or Russian, for example), in results,
messages and repair reports, and where the decimal mark is a comma, lists of decimals are separated
by semicolons so that 0,12; 3,40 cannot be misread. Number fields take a comma or a point in every
language, and the arrow keys step their number up or down. Leave out thousands separators: where
1,000 could be 1 or 1000 and the field takes both, it is marked rather than guessed. A number outside
a field's range is marked in red; the last number the field could take stays in use, and comes back
when you leave the field. Files you export (MOL, SDF, XYZ, PDB, CSV, JSON and Gaussian input) always use the decimal
point, so other programs can read them. Element names follow each language's chemical nomenclature;
Vietnamese uses the names of the 2018 general-education programme (IUPAC names, with 13 traditional
ones kept, such as nitơ, natri and sắt). Names of molecules, from the library or from your files,
are shown as written. Repair reports, on screen and exported, are written in your language too, as are
the warnings and error messages of calculations and file imports; method names such as GFN2-xTB or
MMFF94s stay as they are. The PDF repair report embeds its fonts
for every language, so it looks the same in any PDF reader. Chinese characters take the forms of the
report's language: Chinese forms in Chinese reports, Japanese forms in Japanese and Korean reports,
and Chinese forms in the other languages. Chinese and Japanese lines never begin with closing
punctuation.

The translations follow each language's grammar and typographic conventions, but have not yet been
reviewed by native-speaking chemists; corrections are welcome. The chapters of this manual are in
English for now; its menus and search follow your language.

The moon and sun button switches between the light and dark themes.

MoleculeForge follows Windows high contrast and the other forced-colour modes: the tool, element,
screen and option you have chosen are shown in your system's selection colours, switches and
progress bars keep their outlines, and structures are drawn in your system's text colour. It also
fits narrow windows and zoom up to 400% (a phone, or **Ctrl +** in the desktop app): each screen
scrolls on its own, so nothing is pushed out of reach.

## Files

**Open** (Ctrl O, or from the command palette) reads MOL, SDF, SMILES, InChI, XYZ and PDB files of
up to 64 MB (MoleculeForge Lite opens MOL, SDF and SMILES). Opened files are treated as untrusted and checked before use. **Export** writes the
same formats. MOL and SDF keep everything the molecule holds: connectivity, charges, isotopes, radicals, stereochemistry and
coordinates. SMILES and InChI keep the structure but not the coordinates. XYZ and PDB keep the coordinates but have
no place for isotope labels (the app says so when an export leaves them out), and PDB none for radicals.

An XYZ file lists elements and positions, no bonds. Files of other programs are read too: with further columns
(charges, forces, extended XYZ), atomic numbers or labels for the elements, powers of ten or decimal commas; D and T
are hydrogen's isotopes. The app works the bonds out from the distances: which atoms
are bonded, and which bonds are double or triple, so that every atom has a full shell and the structure
carries as few charges as possible. A nitro group, a carboxylate, an aromatic ring and an amide come out
right even in a file that leaves the hydrogens out, as X-ray structures do; two tautomers that only a
hydrogen tells apart may come out as the other one. A molecule is taken as neutral unless it holds a group
that always carries a charge (an ammonium, a carboxylate, a perchlorate), or its bond lengths and rings are those
of an ion (pyridinium, protonated acetone, methylene blue); a salt is taken as neutral altogether, and a
metal complex as the ion in which its metal has a usual oxidation number: iron(III) with six cyanides,
copper(II) with four ammonias. Positions do not tell every ion: phenolate and methoxide look like the
radicals with the same atoms, ferrocyanide like ferricyanide. When a file that states no charge is
read as an ion or with unpaired electrons, the notice says so. If that is wrong,
write the charge on the file's second line, as in `charge=-1`, and open it again. The app writes it there too, and also for a
molecule with an odd number of electrons, so that a radical is not read as an ion. In a file without hydrogens a
stated charge says how many protons the strongest acids have lost, or the strongest bases taken up. Several molecules in one
structure or text (a salt, a drug and its hydrochloride) open side by side; of a file that holds several structures,
such as an SDF library or the path of an optimisation, the first opens, and the notice says how many there are.

A PDB file from the Protein Data Bank opens with its residues bonded by name, its ligands and cofactors
with their real bond orders, and its metals bonded to what holds them. Where an atom is in two places, the
one that most of the molecules occupy is kept; of several models (an NMR structure) the first is read.
Water, ions and ligands come as separate molecules in the same structure. A file that lists only one atom
per residue (a Cα trace) is refused with that as the reason, since it is a course, not a structure.

**How large a structure may be.** A file may hold at most 20,000 atoms. A structure built from text that
has no coordinates of its own — a SMILES string, an InChI, a drawing — may have at most 1,000 atoms with
its hydrogens, since building one takes minutes beyond that; open a larger molecule from a file that holds
3D coordinates. An InChI covers at most 1,024 atoms, those of hydrogen aside. In a crystal or a sheet of
graphene every ring shares atoms with others; a structure may have at most 2,500 rings joined like that (a
diamond of 2,900 atoms, a sheet of graphene of 5,000), in the web trial 1,000, because more would need more
memory than most computers have. A structure of more than 500 atoms is drawn in 2D as its 3D shape looks from
its widest side, without wedges, instead of being laid out anew.

**Your work is kept.** The molecule on the canvas is kept on your computer or phone as you work (a
moment after each change, and at once when you switch to another app), and it opens again the next
time you start MoleculeForge or reload the web trial: unsaved changes are still marked (•), and it
is checked again but not changed. Its undo history is not kept. Structures of more than about 9,000
atoms are not kept, so save them to the library or export them. With the web trial open in several
windows, a window you reload (as an update does to all of them) opens its own molecule, and the next
start opens the molecule of the window you left last.

## The manual (Manual)

**Manual** (Ctrl 6 or F1; on a phone, the book button in the top bar) holds this guide,
[How MoleculeForge works](PRINCIPLES.md) (the system and the science behind every method), the
[Quantum chemistry](QUANTUM.md) reference, the [Validation report](VALIDATION_REPORT.md) and the
[Architecture](ARCHITECTURE.md), all included with the app and readable offline.

* **Contents** on the left lists every chapter; the open chapter shows its sections. On a phone,
  choose the chapter from the list at the top.
* **Search** looks through every document at once, ignoring case and accents. Results show where the
  words occur; open one and the matches are highlighted. Press Enter to open the first result and
  Escape to clear the search.
* **F1** opens the part of this guide about the screen you are on, and the **?** buttons beside
  settings open the section about them.
* Links between documents work as in a web browser; **Previous** and **Next** at the end of each
  chapter read on through the whole manual.

The manual follows the language of the app. A part that has not been translated yet is shown in
English, with a note saying so.

## The game: Molecular Alchemy Lab (Play)

Press **Ctrl 7** or choose *Play*. The game is in Thai and English; with the app in another language it
opens in English. You build with 28 elements on the same 3D stage as in *Build*, and the molecule you
had open waits there unchanged. The game checks drawings by rules of its own, without the calculation
engines: a molecule has to be complete, and every atom needs a possible number of bonds and a possible
charge. Where something is wrong, Orbit, the little mascot, says what and points at the atom.

**Your first molecule takes about half a minute.** Orbit shows you how to make water: tap the stage to
put down an oxygen, pick the vial marked H, tap the oxygen twice, and press *Synthesize and score*. One
question follows (who holds the shared electrons closer, and do the two pulls cancel?), then your score,
and water has its place in your Codex.

**Five ways to play.**

* **Story Clinic**: twelve visitors, each with a wish that one molecule answers.
* **Daily Mystery**: one hidden molecule a day. Its six clues come out within two and a half minutes, and
  a hint brings the next one at once. There is no time limit: after the last clue, take as long as you like.
* **Ranked Arena**: pick a challenge one step above what you have built so far, or build anything else.
  Each molecule counts once a month, with its best score.
* **Sticker Albums**: eight collections, with a gift in each.
* **Zen Sandbox**: no target and no clock. What you build goes into your Codex, but not on the monthly table.

**How a score is made.** Every molecule is worth between 1 and 1000 points: water 30, caffeine 584. One
that the catalogue does not know is judged by its size, rings, groups and shape. Three factors then change
that number:

* *Precision*: 3% less for every attempt that did not hold together, 12% at most.
* *Calculation*: the puzzle keeps the full number. A formula that is right the first time adds 8%, or 12%
  above 600 points. Skipping the calculation, or a formula that needed another look, takes 6% off.
* *Without hints*: 5% less for each of the three hints.

**Your Codex and your lab.** The Codex lists all 167 molecules of the catalogue; the story of each opens
when you build it. Every molecule you have built can also stand in your lab, a small 3D room, in a terrarium
of its own. Completed albums and the monthly pass, which is free, bring furniture, clothes for Orbit, music and
new looks for the atoms: they wait in *Profile > Wardrobe*. The first step of the pass opens flashcards of
your own molecules, on your profile.

**Playing alone, or with other people.** In the desktop app, in MoleculeForge Lite and on Android the game
is entirely offline: no account, no network, and you race against your own earlier months. Where someone
hosts the game server and serves the page from it, you can play as a guest or make an account with a chemist
name, an email address and a password (or with Google, Microsoft or Apple, where the host has set that up).
What you built as a guest in the same browser moves into your account when you sign in. If the server cannot
be reached, the game says so and tries again as soon as the connection is back. With an account come

* the monthly tables of chemists and schools. A month ends at midnight in Bangkok (UTC+7) with a ceremony;
* medals for the ten best chemists of the month, and certificates with a QR code that anyone can check;
* visits: a link lets others look around your lab. The three best of a month may leave tips in the Codex.

**Look and sound.** The button with the sliders holds the game's settings. It has three looks (Quantum
Midnight, Cozy Botanical and Daylight Studio), and music and effects have a volume each. *Letters on atoms*
writes every element's symbol on its atoms, so that nobody has to tell elements apart by colour; it is on
from the start. *Calculations* come as puzzles or as formulas. When your system asks for less motion, the
game moves less. On a phone the bench is below the stage; turn the phone on its side and it stands next to it.
*Back*, on a phone or in a browser, closes what is open and then leads to the lab. A molecule on the stage is
safe from a swipe that was meant to turn it: the first Back only warns, and the second puts it away.

## Keyboard shortcuts

On macOS, use ⌘ wherever Ctrl is written.

Shortcuts work on any keyboard. Where it types Latin letters, a letter shortcut is the letter on the
key (Z on a German keyboard, A on a French one); where it types another script (Russian, Greek, Thai,
Korean, Arabic and others), it is the key in that letter's place on an English keyboard, as in other
apps. Number shortcuts are the keys of the number row, whatever they type without Shift (é, & or ě
on French and Czech keyboards). What you type with AltGr is never a shortcut. While an input method
composes text (Japanese, Chinese, Korean, Vietnamese), Enter and Escape are its own: Enter chooses
the conversion and Escape drops it, and only the next Enter sends a question, renames the molecule
or opens a search result.

| Anywhere | |
|---|---|
| Ctrl K | Command palette: every action, view and library molecule by name |
| Ctrl 1 … Ctrl 7 | Build, Elements, Library, Simulate, Quantum, Manual, Play |
| F1 | Help for the screen you are on |
| Ctrl J | Open or close the assistant |
| Ctrl O | Open a molecule file |
| Ctrl + ; Ctrl − ; Ctrl 0 | Zoom the whole interface in, out, and back to 100% (in the desktop app; in a browser, use the browser's zoom). Ctrl and the mouse wheel zoom too, except over the 2D drawing and the 3D view, where the wheel and a touchpad pinch zoom the structure |

| Build | |
|---|---|
| C, H, N, O, S, P, F, I; L = Cl; B = Br | Choose an element |
| 1, 2, 3, 4 | Single, double, triple or aromatic bond |
| V, G, M, Q, E | Select, move, measure, charge, erase |
| Ctrl Z; Ctrl Y or Ctrl Shift Z | Undo; redo |
| Ctrl A | Select everything |
| Delete or Backspace | Delete the selection |
| Escape | Clear the selection |
| Shift B | Show or hide the build palette (rings, groups, building blocks). While you move with Tab, showing it puts the focus in its search box |
| Enter, in the SMILES field | Build the SMILES typed in place of the structure on the canvas (Escape puts back the structure's own) |
| Shift H | Add missing hydrogens |
| Shift R | One-click repair |
| Shift F | Fit the structure to the view |

| 3D view, once it has the focus | |
|---|---|
| Arrow keys | Turn the structure; with Shift, in smaller steps |
| + and - | Zoom in and out |
| 0 or Home | Fit the structure to the view |

| The game's studio (Play) | |
|---|---|
| 1 … 8 | Pick a vial: H, C, N, O and so on, in the order they stand |
| 9 | Pick the metal; press it again for the next one |
| B | Next kind of bond: single, double, triple, ionic |
| F | Fill with hydrogen |
| R | Relax the shape |
| V, E | Select, erase |
| + and - | Raise or lower the charge of the chosen atoms, or of the atom you tap next |
| Ctrl Z; Ctrl Y or Ctrl Shift Z | Undo; redo |
| Delete or Backspace | Remove the selection |
| H | Ask Orbit for a hint |
| Space or Enter | Synthesize and score |

While you play, the command palette, the assistant, F1 and opening files are at rest, so that no key takes the
molecule off your stage by surprise. Ctrl 1 … Ctrl 7 still lead to the other parts of MoleculeForge.

## Troubleshooting

* **"Compute engine stopped"**: restart MoleculeForge. The engine log is in your user data folder
  (`logs/compute.log`): `%APPDATA%\org.moleculeforge.desktop` on Windows,
  `~/Library/Application Support/org.moleculeforge.desktop` on macOS and
  `~/.local/share/org.moleculeforge.desktop` on Linux.
* **The 3D view is empty**: your graphics driver does not provide WebGL. Everything else still works.
* **The 3D view is slow**: without a graphics processor the program draws the view on the main processor,
  with simpler atoms and bonds from 100 atoms up.
* **"No 3D structure with the stated stereochemistry could be built"**: the stereocentres or double bonds
  of the text or drawing describe an isomer that cannot exist, such as a bridge across the outside of a small
  cage, or one so strained that the force field turns it into another. Check the @ signs and slashes of the SMILES string.
* **"This part of the app hit an error"**: press **Try again**. Where the open molecule is shown
  (Build, Simulate, Quantum), the panel also offers **New molecule**, for a molecule that this part
  cannot show: the molecule is put away, one **Undo** away, rather than opened again at every start.
* **The assistant is slow**: the local model runs on the CPU unless a supported GPU is found. The
  hardware panel in Simulate shows which is in use.
