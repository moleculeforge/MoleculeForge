# How MoleculeForge works

This part of the manual explains what happens behind each button: how the parts of the program fit
together, how a molecule is represented and checked, and the science of every method it offers, from
the rules that place atoms while you build to coupled-cluster theory. It says what each method can and
cannot do, and how accurate its numbers are, so that you can choose the right one and judge what it
tells you. The [User guide](USER_GUIDE.md) says how to use each screen; the
[Quantum chemistry](QUANTUM.md) reference gives every setting of the quantum engine.

## The system at a glance

MoleculeForge is a desktop program in three parts, and all of them run on your computer:

| Part | What it does | Built with |
|---|---|---|
| Interface | Everything you see: the 3D builder and 2D sketcher, the views, charts and spectra, undo and redo, translations | React and TypeScript, Three.js for 3D graphics, in a web view |
| Shell | The window, file dialogs, and a gatekeeper between the interface and the engine | Tauri and Rust |
| Compute engine | All chemistry and physics: checking structures, geometry, force fields, quantum chemistry, dynamics, docking, the assistant | Python with RDKit, OpenMM, PySCF, xtb, MOPAC, AutoDock Vina and llama.cpp |

The interface and the engine talk in short messages (JSON-RPC): "check this molecule", "optimise it
with B3LYP/6-31G(d)", and back come results, progress reports and error messages. The shell passes on
only the requests the engine is known to accept, checks their size and form first, and never lets the
interface reach the network or the file system directly. Long calculations run as jobs in separate
processes: they report their progress, can be cancelled at any time, and cannot freeze the interface.

Nothing is sent anywhere. There is no account, no telemetry and no cloud: molecules, results and the
assistant's language model all stay on your computer, and the program works without an internet
connection.

**MoleculeForge Lite** (the web trial and the Android app) runs the same interface on a smaller engine
written in TypeScript and WebAssembly, inside the browser: RDKit and OpenChemLib for chemistry and the
MMFF94 force field. Its results for checking, repair, descriptors and the library are tested to match
the desktop engine's. Quantum chemistry, semi-empirical methods, molecular dynamics, docking, point
groups and the assistant need the desktop engines, and Lite says so where they would appear. So do
minimising and repairing the geometry of molecules MMFF94 does not cover (metal complexes, SF₆): Lite
opens and shows them, with coordinates built by the same rules.

## Molecules as data

A molecule is stored as a **graph**: atoms are the nodes, bonds the edges. Each atom has an element, a
position in space (x, y, z in ångström, 1 Å = 10⁻¹⁰ m), a formal charge and, optionally, an isotope.
Each bond has an order (single, double, triple or aromatic) and, where it matters, a stereo flag. The
2D drawing is a separate set of coordinates for the same atoms, so the sketch and the 3D structure are
always the same molecule.

**Valence and hydrogens.** Every element has the numbers of bonds it normally forms: four for carbon,
three for nitrogen, two for oxygen, one for hydrogen and the halogens, more for the heavier elements
that can expand their octet (phosphorus 3 or 5, sulfur 2, 4 or 6). A formal charge changes the count
(N⁺ forms four bonds, O⁻ one). Hydrogens can be explicit atoms, with positions of their own, or
**implicit**: a count on the heavy atom, filled in from its valence. The 3D builder places every
hydrogen explicitly; a drawing can leave them implicit.

**Aromaticity.** A ring of alternating single and double bonds, such as benzene's, is perceived as
aromatic when it has 4n + 2 π electrons (Hückel's rule, as RDKit applies it), and its bonds are then
stored as aromatic. A drawing with Kekulé double bonds and one with aromatic bonds become the same
molecule.

**Radicals and complexes.** An atom with a stated number of hydrogens and too few bonds has an unpaired
electron, as the carbon of CH₃ has. A coordinate bond, for which the ligand gives both electrons
(NH₃ → Pt), is a single bond with a positive charge on the donor and a negative one on the metal, so that
every atom's electrons add up; a carbonyl is M=C=O. A ligand held side on (a ring of ferrocene, the
ethene of Zeise's salt) has a bond to the metal from each of its atoms.

**How many electrons are unpaired.** The open valences of a structure are not the same as its unpaired
electrons, and every calculation needs the second number: how many electrons the lowest state leaves
unpaired decides the spin multiplicity. MoleculeForge counts them from the structure. A free atom follows
Hund's rule (carbon 2, nitrogen 3, iron 4). Molecular oxygen, drawn O=O with no open valence at all, is a
triplet, as are S₂, SO and NH. A carbene (two bonds, two electrons left over, as in :CCl₂ or an
N-heterocyclic carbene) is a **singlet** where its neighbours lend it a lone pair or an aromatic ring — the
usual case — and a triplet otherwise, as methylene itself is; nitrenes follow the same rule. In a complex,
the metal's d electrons are counted after its charge and its bonds: with a field-weakening ligand (a
halide, water) they stay as unpaired as they can (high spin), with a field-strengthening one (CO, CN⁻, a
phosphine) they pair up (low spin). Where the structure does not say which it is, the calculation says
which count it used. The f electrons of the lanthanides and actinides are left to the core, as the
semi-empirical methods treat them.

**Identifiers.** From the graph come the formula, the molecular weight (from IUPAC standard atomic
weights), the canonical SMILES (one text string per molecule), and the InChI and InChIKey (the IUPAC
identifiers, used to find a molecule in databases). The InChI states the stereochemistry that the SMILES
does, as PubChem's do. Databases that read it from a drawing, such as ChemSpider, also state the double
bonds of large conjugated rings, and have another key for cyclooctatetraene. Tautomers and an amino acid's
zwitterion share one InChIKey, so the library takes a structure for one it already has only when the SMILES
agrees as well.

**Stereochemistry.** Stereocentres (R/S) and double-bond geometry (E/Z) are read from the 3D structure
by the Cahn–Ingold–Prelog rules. MoleculeForge records where a structure's stereo came from: a 3D
file states it, a SMILES string or a file's drawing may state it fully, partly or not at all, and a
sketch made here does not state it. Wedge and hash bonds appear in the sketch only for stereo that its
source actually specified; when 3D coordinates had to be generated for unspecified centres, the program
does not pretend to know them. Which hand an allene has, and on which sides of a butatriene the groups at
its ends lie, the 3D structure shows, but neither the SMILES nor the InChI says it.

An isomer that is stated is kept. What the 3D generator, live physics, minimisation and repair return is
compared with what they were given. A force field that cannot hold an isomer (MMFF94 turns some crowded
cis azo compounds over) is reported, and the isomer is not changed. A stereoisomer that cannot exist,
such as camphor with its bridge across the outside of the cage, is refused with that as the reason.

At a metal, or a main-group atom with lone pairs, the SMILES has a label with a number, such as the
`@SP2` of cisplatin and the `@SP1` of transplatin, for how the ligands are arranged: at the corners of a
square (SP), a trigonal bipyramid (TB) or an octahedron (OH), which of them are opposite each other, and
which of two mirror images it is. The numbers count the ligands in the order of the text, and where some of
them are alike, several say the same. The program writes the smallest, so that a structure has one SMILES
wherever it comes from. A label that the ligands do not allow, with both nitrogen atoms of one
ethylenediamine opposite each other, is not followed, and the SMILES then says what was built. The InChI
has no such labels: cisplatin and transplatin share one InChIKey.

### Structures that come without bonds

An XYZ file, a quantum-chemistry output file and most of a PDB file give positions and elements only, with
no bonds and no charges. MoleculeForge works them out in two steps.

**Which atoms are bonded** follows from the distances: two atoms are bonded when they are no further apart
than the sum of their covalent radii and 0.45 Å, and a hydrogen keeps only its nearest neighbour.

**Which bonds are multiple** is a Lewis-structure problem: every atom wants a full octet (a full shell for
hydrogen, more for the heavier elements that expand it), and the structure as a whole wants as few formal
charges as possible. MoleculeForge scores every place where a further bond or a lone pair could go — a
shortened bond, a flat atom with three neighbours, a ring that is flat, a group that is always charged
(nitro, carboxylate, perchlorate) — and then searches for the cheapest complete assignment, which is a
maximum-weight matching over those places. Resonance structures that differ only in which bond is double
(a carboxylate, an aromatic ring) give the same answer: the ring becomes aromatic and the group keeps its
charge. Where a file leaves the hydrogens out, which is usual for an X-ray structure, bond lengths alone
decide, so an aromatic ring, an amide and a carboxylate are still read correctly, while a tautomer that only
a hydrogen would tell apart may come out as the other one. If such a file states a charge, the strongest acids of the
molecule lose a proton each, or its strongest bases take one up, until the charge is met; which are the strongest
is taken from the pKa estimates of the **Properties** calculation.

**A radical and an ion can have the same atoms.** Protonated acetone differs from the radical with a hydrogen
on acetone's oxygen by one electron and no atom. Where a molecule would have one unpaired electron, four signs
speak for the ion. The first is the length of a bond: the C–O of protonated acetone measures 1.28 Å and is double,
that of the radical 1.37 Å. Where several atoms share the charge, as in methylene blue, a pyridinium ion or the
red pigments of flowers, each of their bonds is a little longer than a double one and still shorter than in the
radical. Where a benzene ring is joined to such a ring, as in acridinium, its bonds are long and short in turn in
the ion alone. A carbanion is drawn towards the sulfur of an SO₂ group or the phosphorus of a P=O group beside it, and
the nitrogen of a sulfonamide drug's ion (sulfadiazine) towards its sulfur.
The limits lie half way between ions and radicals, in geometries of some 790 of them calculated with GFN2-xTB, more
than 50 also with B3LYP. The second sign is a ring that only the ion has aromatic: tropylium, cyclopentadienide,
tetrazolate. The third is a negative charge that two oxygens share across a dye, as in resorufin and fluorescein.
The fourth is an acid that is mostly met as its anion: acetylacetone, phthalimide, nitrophenols. Nothing of the
kind tells a phenolate from a phenoxyl radical, an alkoxide from an alkoxyl radical, or a benzyl cation from a
benzyl radical. These are read as radicals. Whatever was assumed is said when the file opens, and the charge on the
file's second line settles it.

**Salts and metal complexes** need more than octets. Sodium, calcium and their like are ions beside whatever
they touch; only lithium and magnesium have bonds of their own, to carbon and to a hydride (butyllithium, a
Grignard reagent). A file that holds such ions and does not state its charge is a salt, neutral as a whole: what
it lacks belongs to a molecule that would otherwise be a radical (CH₃O beside sodium is methoxide, O₂ beside two
of them a peroxide) or to a metal in it. A complex is read ligand by ligand, each without the metal, and joined to
it again with what the ligand has to give: an unpaired electron makes a plain bond, a lone pair a coordinate one.
A complex in a file of its own gets the charge that leaves its metal with a usual oxidation number —
[Zn(H₂O)₆]²⁺, [Fe(CN)₆]³⁻, MnO₄⁻ — or, for a carbonyl, with 18 electrons (Co(CO)₄⁻). Two ions of one complex that
are equally usual have nearly the same shape, so positions cannot tell ferrocyanide from ferricyanide; the charge
on the file's second line settles it.

**A PDB file** says more: each atom belongs to a named residue. The twenty amino acids and the
nucleotides get their bonds from the atoms' names, which is safer than distances in older structures, where
atoms that are not bonded can lie closer than atoms that are. Everything else — a ligand, a cofactor, a
metal — is bonded as the file's `CONECT` records say, or by distance where it lists none, and its bond
orders are worked out as above. An ion gets its usual charge, and its bonds to the protein are coordinate
bonds. Carbon monoxide, oxygen and other small molecules on a metal are bound to it by their distance, as many
files do not say that they are (the iron of myoglobin), and a nitrogen or oxygen atom alone on a metal is
ammonia or water, or an oxide if it is nearer. Where a residue has its hydrogens, they settle its charges: a carboxylate without one, an ammonium
or a guanidinium group with them. A file that holds only one atom per residue (a trace of the chain) is
refused with that as the reason, and so is one with more atoms than the app can hold.

## From a formula to a 3D structure

A SMILES string, an InChI or a flat drawing says which atoms are bonded, not where they are. The engine
finds coordinates in steps:

1. **Distance geometry.** ETKDG (experimental-torsion distance geometry, from RDKit) places the atoms so
   that bonds, angles and torsion angles are like those seen in crystal structures, with the
   stereochemistry that is stated.
2. **Shapes it has no angles for:** those around atoms with five or more neighbours, heavy atoms with
   lone pairs, and metals. They follow the builder's rules (VSEPR, below), so SF₄ is a see-saw and XeF₄
   flat, and for metals the number of ligands and of d electrons: four ligands lie flat around
   platinum(II) and the other d⁸ metals (cisplatin; nickel(II) with four halides is a tetrahedron) and in a
   tetrahedron around others (Ni(CO)₄), and ferrocene's iron lies between its rings.
3. **The lowest of many forms.** A flexible molecule has many conformers, and each attempt finds one of
   them by chance. Up to 20 are built and relaxed with a force field, saturated six-membered rings are
   tried as chairs, and then each bond of the best form is turned to its other minima, for up to 20 more: single
   bonds, and those to sulfur and phosphorus that count as double but give no isomers, as in N=S=N.
   The lowest is kept. How many are tried depends on the molecule's size alone (one form from 112 atoms
   on), so a molecule opens with the same coordinates on every computer. The search can miss the best form
   of a large ring: [18]annulene, which is flat, opens folded.
4. **Separate molecules** of one text, such as the ions of a salt or a drug and its hydrochloride, are built
   one by one and then set side by side where their charges and van der Waals contacts hold them best.

For 23 drugs the form found was on average 0.12 kcal/mol above the lowest one known, by the same force
field. The lowest form by a force field need not be the lowest in truth. For the library's molecules,
where time did not matter, quantum chemistry decided: up to 60 forms were built of each, the lowest
optimised with GFN2-xTB, and the one with the lowest SCS-MP2/def2-TZVP energy kept. Six of them have their
measured bond lengths instead (UF₆, OsO₄, TiCl₄, SnCl₄, AlCl₃ and HgCl₂): GFN2-xTB does not know uranium, and
is 0.03 to 0.09 Å off for the others.

**Bonds to metals.** No table lists a usual length for every metal and ligand, so the program works one
out, in ångström, for a bond from a metal M to nitrogen, oxygen or a halogen X:

```math
d_\text{MX} = r_\text{M} + r_\text{X} - 0.09\, |\chi_\text{M} - \chi_\text{X}| + 0.37 \ln n, \qquad n = \min\left(3, \max\left(1, \frac{\text{ligands}}{\text{oxidation number}}\right)\right)
```

The radii $r$ are Pyykkö and Atsumi's for single bonds. The second term makes polar bonds shorter
(Schomaker and Stevenson; $\chi$ is Pauling's electronegativity), and the last makes those longer that
share out fewer electrons than there are ligands (Pauling's bond order). Both differ between metals:

* **Polar bonds** are short because the ligand's lone pairs reach into empty orbitals of the metal. Zinc,
  cadmium and mercury have none to spare: there the term is 0.09 Å at most. The platinum metals have no such term, and
  half of the last one.
* **Unpaired electrons** in compounds of chromium to nickel take up the space of the ligands. With up to
  three ligands there is no polar term (Fe–F is 1.76 Å in FeF₃), with more half of it (Fe–O 2.00 Å in Fe(H₂O)₆³⁺).
  Iron(II) between six unsaturated nitrogens has its electrons paired and holds them as closely as iron(III)
  would (1.97 Å in Fe(bpy)₃²⁺).
* **Lithium, beryllium, magnesium, aluminium and calcium** have 0.25 in place of 0.37, and the halides of
  beryllium and aluminium are 0.06 Å shorter still.
* **Beside a metal's lone pair** (PbCl₂) bonds are up to 0.17 Å longer. Carbonyls lie between a single and a
  double bond, and a ligand held side on is as far off as the covalent radii of crystals say.

An oxo ligand is drawn with a double bond (V=O), but it can lend the metal a second pair of electrons.
For such pairs the metal has three empty orbitals (four in a tetrahedron), less those its d electrons
fill, and all its oxo, sulfido and imido ligands share them. A lone one is therefore held by a triple
bond (V–O in VO²⁺ is 1.59 Å long), the four of permanganate by double ones. Each keeps 1.75 of the
metal's electrons to itself, or half of that where it is drawn with a charge, so the bonds beside it are longer, and is
not counted in $n$. Two or more of them also fill the empty orbitals of chromium(VI), manganese(VII) and
rhenium(VII), and halve the polar term of the bonds beside them (Mn–O–Mn in Mn₂O₇: 1.77 Å). In a main-group
metal's oxide (SnO₂, O=Al–O–Al=O) a double bond is shorter than its radii by half the polar term.

For 243 measured bonds, among them those the rule was made with, all this is 0.03 Å off on average and 0.16 Å at most,
where the radii alone are 0.14 Å off on average.

**Two atoms alone.** A molecule of just two atoms (NaCl, SiO, ICl) has its measured length, for 210 pairs of elements
from NIST's table of diatomic molecules.

**The angle at an oxygen or a sulfur** beside a metal depends on what the metal can take. An alkoxide's oxygen
gives its lone pairs to the empty orbitals of an early or a light metal and opens to about 150° (Ti(OCH(CH₃)₂)₄),
but not so to a late one (124° at copper, zinc and mercury). In a carboxylate it has 118°, between two metals 135 or
150°, and 125° in dichromate. A thiolate's sulfur keeps its lone pairs: 105° at any metal. These angles are from
crystal structures and from B3LYP.

**Chelate rings.** Two atoms of one ligand that hold the same metal are as far apart as the ligand's own bonds
and angles put them, so the angle they span at the metal is seldom the 90° of its shape. The program works it
out from that distance and the lengths of the two bonds to the metal: 87° in [Co(en)₃]³⁺ and 77° in
[Ru(bpy)₃]²⁺, where crystals have 85° and 79°, and 66 to 69° around the large calcium ion of Ca(EDTA)²⁻. The
other ligands move into the room this leaves. In a porphyrin or a crown ether, which closes around the metal, it
is the ring that sets the angles.

A ring of four atoms leaves still less: 65° in a platinum carbonate, 83° in a nickel dithiocarbamate (79° in
crystals) and 85° where two platinum or palladium atoms share two chlorides (86°). The square or the octahedron
around the metal stays one, with only its angles changed. Four carboxylates that hold the same two metals, as in
copper(II) acetate, stand around them like the paddles of a wheel, with a square of oxygens on either side.

**Bonds between two donors.** Acetylacetonate, acetate, dithiocarbamate or tropolonate is drawn with single and double
bonds in turn, one donor charged and the other not. Around a metal both donors are alike, and so are the bonds between
them: in copper(II) acetylacetonate C–O is 1.28 and C–C 1.41 Å long. The program follows the double bonds from
one donor to the other and gives such bonds their common length. The ring lies flat with the metal.

**Ligands opposite each other.** Around a main-group atom with more than four pairs of electrons, two
ligands opposite each other share one pair. Each has half a bond, which is up to 0.26 Å longer than a
whole one: the bonds of the triiodide ion are 2.92 Å long, that of I₂ 2.67 Å. The more polar the bond, and
the more electrons the atom has given to its other ligands, the less this shows (S–F in SF₄ is 1.65 and
1.55 Å). The program lengthens such bonds by a rule of this form, and also those of ions with more ligands
than pairs of electrons to hold them (TeCl₆²⁻). For 38 measured compounds the result is 0.04 Å off on
average, where the usual lengths are 0.13 Å off.

## Checking and repairing structures

### Live validation

Every edit is checked within a few milliseconds. The checks ask whether each atom's bonds, charge and
hydrogens add up to an allowed valence, whether aromatic bonds form proper aromatic rings, and whether
charges and radicals make sense. A problem is shown on the atoms concerned and explained in words, for
example *"C atom 1 has 5 bonds; the maximum with charge 0 is 4."* When there is exactly one
sensible correction (a hydrogen too many, a misplaced charge), it is applied as its own step, which
**Undo** reverses; when the intention is unclear, nothing is changed and the problem stays marked.

### One-click repair

**Repair** turns any structure into a chemically valid one with a sound 3D geometry, in stages:

1. Fix the chemistry: valences, charges, aromaticity.
2. Find each atom's hybridisation and its ideal geometry (VSEPR, see below), and add the missing
   hydrogens.
3. Keep the coordinates if they are usable. Otherwise (a flat drawing, atoms on top of each other, a
   sulfur of SF₄ squeezed flat) generate new ones, as described above.
4. Minimise the energy with the MMFF94 force field, or with UFF where MMFF94 does not apply.
5. Refine: molecules up to 300 atoms with the semi-empirical method GFN2-xTB, without a solvent, or in
   water where a molecule falls apart without one (an amino acid's zwitterion, ammonium chloride); the
   hydrides of a single heavy atom up to krypton (water, ammonia, methane and the like) and hydrogen
   peroxide with density-functional theory, B3LYP/def2-TZVPD.
6. Check the result. It must be the same isomer. GFN2-xTB's is not used where the method is known to fail
   (see [Semi-empirical quantum chemistry](#semi-empirical-quantum-chemistry)), and the list of methods
   says so. For up to 60 atoms its vibrations are computed too: a structure at a saddle point is moved
   on, downhill, until it is at a minimum.

A structure already within 0.005 Å (RMSD) or 0.05 kcal/mol of the refined minimum is reported as
already optimal and left unchanged, so repairing twice changes nothing. One at a saddle point is not,
however little there is to gain. The report lists each change with its before and after values and the
method that made it.

## Building in 3D

### Where new atoms go: VSEPR

The builder places atoms by the valence-shell electron-pair repulsion (VSEPR) model. Around each atom,
the bonded neighbours and the lone pairs are **electron domains**, and the domains keep as far apart
as possible:

| Domains | Arrangement | Example |
|---|---|---|
| 2 | Linear, 180° | CO₂, the carbon of ethyne |
| 3 | Trigonal planar, 120° | BF₃, the carbons of ethene and benzene, an amide nitrogen |
| 4 | Tetrahedral, 109.5° | CH₄; NH₃ and H₂O, with one and two of the four domains lone pairs |
| 5 | Trigonal bipyramidal | PCl₅ |
| 6 | Octahedral | SF₆ |
| 7 | Pentagonal bipyramidal | ReF₇ |

The number of lone pairs comes from the atom's valence electrons, its charge and its bonds. Bond
lengths come from the additive covalent radii of Pyykkö and Atsumi for the bond order (C–C 1.50 Å,
C=C 1.34 Å, C≡C 1.20 Å from radii alone). A new hydrogen is turned about its bond to the position
farthest from the atoms around it, which gives, for example, the staggered conformation of ethane.

A transition metal's d electrons do not count as lone pairs here, so the number of ligands alone decides.

RDKit, which checks every structure, allows chlorine and bromine one bond, iodine one, three or five, xenon up to six and the
other noble gases none, unless the atom has a charge, as in perchlorate. ClF₃, BrF₅, IF₇, KrF₂, Br₃⁻ and PbI₆⁴⁻ exist all the
same: a heavier atom of the main groups can use its lone pairs for more bonds, two for each pair. The desktop app counts them so,
and opens and builds such molecules from a SMILES or a file. The 3D builder keeps to RDKit's numbers, and Lite, whose RDKit
checks them itself, refuses these molecules. Neither edition opens carboranes and other cages of boron, whose atoms have five or
six neighbours.

VSEPR gives a sound starting structure, not an optimised one. **Live physics** relaxes the structure
with a force field after each edit; a quantum-chemistry optimisation gives an accurate one.

### Changing the geometry by hand

When you set a distance, angle or dihedral, the program moves the smaller of the two parts the bond
divides the molecule into, so that the bulk of the structure stays where it is. Inside a ring the two
parts are not separate; there, the last atom you picked moves, carrying the groups attached to it.

### Point groups and symmetry

A molecule's **point group** is the set of symmetry operations that leave it looking the same: rotations
about axes (Cₙ, a turn by 360°/n), reflections in planes (σ), the inversion through the centre (i), and
improper rotations (Sₙ, a turn followed by a reflection). Water has a two-fold axis and two mirror
planes: C₂ᵥ. Methane has the symmetry of a tetrahedron: T<sub>d</sub>. The point group decides which orbitals and
vibrations are degenerate, which transitions are allowed in IR, Raman and UV-Vis spectra, and the
rotational symmetry number used in thermochemistry.

Real structures are never perfectly symmetric, so symmetry is found **within a tolerance**: an
operation counts when every atom lands within the tolerance of an atom of the same element. The
program takes candidate axes and planes from the principal axes of inertia and from the directions
between like atoms, fits each candidate operation to the atoms it moves, keeps those that fit, and
completes them into a group (if two operations are symmetries, so is their product). **Symmetrise**
then replaces each atom by the average of its symmetry-equivalent positions, which makes the symmetry
exact while moving each atom as little as possible.

If operation $g$ of the group $G$ (a rotation or reflection matrix $R_g$) carries atom $i$ onto the
place of atom $\pi_g(i)$, the symmetrised position of atom $i$ is the average over the group:

```math
\bar{\mathbf{r}}_i = \frac{1}{|G|} \sum_{g \in G} R_g^{-1}\, \mathbf{r}_{\pi_g(i)}
```

## Force fields

A force field computes a molecule's energy from its geometry with simple formulas, like a set of
springs and charges:

```math
E = \sum_\text{bonds} E_\text{stretch} + \sum_\text{angles} \left( E_\text{bend} + E_\text{sb} \right) + \sum_\text{torsions} E_\text{tors} + \sum_\text{atoms} E_\text{oop} + \sum_{\text{pairs } i<j} \left( E_\text{vdW} + E_\text{elec} \right)
```

The terms are bond stretching, angle bending, the coupling of the two (stretch–bend), torsions about
bonds, out-of-plane bending at planar atoms, and the van der Waals and electrostatic interactions
between atoms that are not bonded to each other or to a common atom.

Each term has parameters for each combination of **atom types** (an sp³ carbon, a carbonyl oxygen, an
aromatic nitrogen...), fitted to experimental data and to quantum-chemistry calculations. Because the
formulas are simple, a force-field energy takes microseconds, so force fields can relax a structure
while you build it, and follow thousands of atoms through molecular dynamics.

In MMFF94, for example, a bond stretches like a spring with an anharmonic correction, a torsion is a
short Fourier series in the dihedral angle φ, and the van der Waals and electrostatic terms are
buffered so that they stay finite at short distances (energies in kcal/mol, distances in Å, charges
in units of the elementary charge, D = 1):

```math
E_\text{stretch} = 143.9325\, \frac{k_b}{2}\, \Delta r^2 \left( 1 + c_s\, \Delta r + \tfrac{7}{12}\, c_s^2\, \Delta r^2 \right), \qquad \Delta r = r - r_0, \quad c_s = -2\ \text{Å}^{-1}
```

```math
E_\text{tors} = \tfrac{1}{2} \left[ V_1 (1 + \cos\phi) + V_2 (1 - \cos 2\phi) + V_3 (1 + \cos 3\phi) \right]
```

```math
E_\text{vdW} = \varepsilon_{ij} \left( \frac{1.07\, R^*_{ij}}{R_{ij} + 0.07\, R^*_{ij}} \right)^7 \left( \frac{1.12\, R^{*7}_{ij}}{R_{ij}^7 + 0.12\, R^{*7}_{ij}} - 2 \right), \qquad E_\text{elec} = 332.0716\, \frac{q_i\, q_j}{D\, (R_{ij} + 0.05)}
```

Here $r_0$, $k_b$, $V_1$ to $V_3$, $\varepsilon_{ij}$ and $R^*_{ij}$ are the parameters for the atom
types involved, and $q_i$ and $q_j$ the atoms' partial charges.

| Force field | Strengths | Covers |
|---|---|---|
| MMFF94 and MMFF94s | Accurate geometries and conformational energies for organic and drug-like molecules (MMFF94s keeps amide and aniline nitrogens planar, as in crystal structures) | The common organic elements |
| UFF | Parameters for every element, from simple rules | The whole periodic table, at lower accuracy |
| GFN-FF | A modern general force field from Grimme's group, tuned on quantum-chemistry data | Elements up to radon, including metal complexes |

A force field has no electrons: it cannot break or form bonds, describe excited states or give orbital
energies, and a molecule unlike those its parameters were fitted on can come out wrong. For organic
molecules, MMFF94 geometries are typically within a few hundredths of an ångström and a few degrees of
experiment, and its conformational energies within about a kilocalorie per mole.

### Where they do not apply

RDKit gives an atom its parameters by its element and its neighbours, and some atoms get those of another
kind of atom. MoleculeForge looks for these cases before it chooses a force field:

* **MMFF94** is not used where an atom has five electron pairs with lone pairs among them (SF₄, PhICl₂) or
  more than four neighbours (SF₆), for the flat sulfur of SO₃ and phosphorus of PO₃⁻, which it folds into
  pyramids, or for carbanions such as CH₃⁻, carbenes, and vinyl and acyl radicals and anions, whose carbon it
  takes for an alkyne's.
* **Bonds missing from MMFF94's table** get the sum of two radii from RDKit: 1.41 Å for the double bonds of
  CO₂ (measured 1.16 Å) and 1.54 Å for the middle bond of a diyne (1.38 Å). Here some 200 kinds of bond have
  the lengths measured or computed for them: double and triple ones (N₂, SO₂, CS₂, cyanide, phosphazenes),
  and single ones, such as those of N-nitroso compounds, sulfonylhydrazones, haloalkynes and cyclopropyl
  heteroaromatics.
* **Bonds that MMFF94 takes for others**, as it goes by the types of the two atoms: the P=C of a Wittig reagent for the
  single bond to a phosphonium ion (1.80 Å, measured 1.66 Å), the C=N of a nitronate ion for the single bond of a
  nitroalkane, the triple bond of benzyne for that of an open chain, the C–S of thiocyanate for that of CS₂. Here the
  structure decides about these, the ylides of sulfur, the middle bond of a butatriene, the ring bonds of cyclopropenes
  and azirines, and iodine on a ring of four atoms, which MMFF94 holds so loosely that it came out 0.65 Å too far away
  in 3-iodoazetidine.
* **Conjugated single bonds** that MMFF94 was not fitted for resist turning by a rule that knows the two elements and
  their lone pairs alone. That is too little to keep crowded groups in one plane: it turned the rings of azobenzene 61°
  out of it and folded nitrosamines like amines. Here nitrosamines, nitramines, nitroso- and nitroarenes, azo compounds,
  aryl azides, isocyanates and isothiocyanates, N-aryl imines, hydrazones and vinyl sulfides turn as
  M06-2X/def2-TZVP has it, within 1 kcal/mol over the whole turn, or 2 for nitrosamines and hydrazones. So do
  nitrites, S-nitrosothiols, N-sulfinylamines, sulfur diimides, iminophosphanes and diphosphenes, for which the rule also
  took the higher of the two flat forms for the lower one, by up to 7 kcal/mol, as MMFF94 itself does for the sulfines
  (C=S=O) of cut onions.
* **Aromatic rings** have five or six atoms in MMFF94. RDKit extends them to larger rings with 4n + 2 π
  electrons and to rings through a sulfone, which makes bonds of tropone, colchicine, porphyrins and
  benzisothiazole dioxides up to 0.17 Å too long. Here these rings get their single and double bonds. Around
  the rings of azulene, the tropylium ion and porphyrins the bonds are in truth alike: the desktop app gives
  each the mean of a single and a double bond over the ring's Kekulé structures, which is within 0.02 Å of
  GFN2-xTB. In Lite, single and double bonds alternate there, up to 0.05 Å off.
* **Rings of three atoms.** What is bound to the double bond of a cyclopropene or a 1H-azirine lies in the ring's
  plane, and an atom of silicon, phosphorus or sulfur with four neighbours has 118° between the ring and what is
  bound to it. MMFF94 has neither angle and takes those of a chain, which folded the first by 60° and tore the
  second: the P–C bonds of a phosphirane oxide were 2.27 and 1.73 Å (B3LYP/def2-SVP: both 1.80 Å). Here both
  editions have the first angle. The desktop app has the second as well, and leaves out MMFF94's coupling of angles
  to bonds for a molecule with such a ring; its bonds are then within 0.08 Å of B3LYP's. Lite builds these without
  MMFF94 and cannot minimise them.
* **Double bonds one after the other** hold the groups at their two ends: at right angles in an allene, a ketenimine
  or a carbodiimide, in one plane in a butatriene. Neither MMFF94 nor UFF has a term for this, as the atoms between
  the ends lie in a straight line. Here both have one, V₂/2 · (1 ∓ cos 2φ) for each pair of groups, as strong as
  B3LYP/def2-SVP finds it for 2,3-pentadiene, hexa-2,3,4-triene, N-methylketenimine and dimethylcarbodiimide.
* **UFF** covers what MMFF94 does not, with its largest faults corrected. As published it gives BF₃ bonds of
  1.44 Å (measured 1.31 Å), turns the O–H groups of boronic acids out of the plane, and closes the angles at
  heavier atoms with lone pairs to about 91° ((CH₃)₂Se has 96°). Here the bonds of boron, silicon,
  phosphorus and the heavier elements have their usual lengths and those of metals follow the rule above,
  atoms that share an ion's charge are equally far from the atom between them (1.28 Å in carbonate, where
  UFF has 1.21 and 1.39 Å), the bonds of a carbene to atoms that lend it a lone pair are partly double (1.30 Å
  in CF₂, 1.36 Å in an N-heterocyclic carbene, where UFF has 1.38 and 1.46 Å), the lone pairs of O, N and S
  next to boron or a carbene lie flat with it, and the angles beside lone pairs are the usual ones. An ether's C–O
  is 1.43 Å long (UFF: 1.39), the angles in a ring of four with a metal are the ring's own, and a flat ring no longer
  turns across a neighbouring sulfur, to which UFF is drawn by 8 kcal/mol: dithiolates lie flat with their metal.
  UFF energies of such molecules therefore differ from those of other programs.
* **Boron and silicon with two neighbours** (HO–B=O, CH₃–B=O, O=Si=O) are in neither force field. They are built straight
  and with their short bonds (B=O 1.21 Å), and the desktop app minimises them with GFN2-xTB.
* **Carbon on silicon.** MMFF94 lets the bonds of silyl groups slide out where they are crowded: 2.08 Å to the *tert*-butyl
  group of a TBDMS ether, where M06-2X has 1.91. Here a second spring holds them from 1.875 Å on, which gives
  1.91 Å.
* Around a metal, UFF is used only where the angles it prefers are those of the metal's shape. It would
  fold a square or an octahedron of some metals.
* **An unpaired electron** is outside both force fields where it sits on nitrogen, oxygen or a halogen: they
  take a nitroxide's N–O for an amine oxide's (1.44 Å against the 1.285 Å of TEMPO's crystal structures; here
  MMFF94 has it right), a peroxyl radical's O–O for a peroxide's (1.47 against 1.335) and chlorine dioxide's
  Cl–O for a chlorite ester's (1.70 against 1.470). Such a structure is minimised with GFN2-xTB, which has it within about 0.03 Å;
  for one too large for that, the result says that the bonds at the radical are not to be trusted. A radical on
  carbon the force fields come within 0.05 Å of, and they keep it.
* **Where neither fits** (XeF₄, cisplatin), GFN2-xTB does the minimising. While you build, live physics
  keeps the shape around such an atom and relaxes the rest.

To choose among the forms of a molecule, UFF gets partial charges, which it lacks (without them, either
position of a carboxylic acid's O–H is as good); a compound of selenium, tellurium, arsenic, antimony,
bismuth, germanium, tin or lead is judged by MMFF94s as its sulfur, phosphorus or silicon relative, with
the heavier atom's own bond lengths and angles; and a term for the repulsion of the lone pairs on two
joined nitrogens is added, for want of which MMFF94 opens hydrazine in the wrong form.

What remains is part of the force fields. MMFF94 turns thioanisole's methylthio group 57° and styrene's vinyl
group 35° out of the plane of the ring, where both lie in it, though the first 30° cost them less than
1 kcal/mol, and its order of the forms of acetals and aminals can be wrong by 2 to 3 kcal/mol. The single bonds
between carbon and phosphorus(V) come out 0.03 to 0.07 Å too short, those of a cyclobutane or bicyclopentane to
bromine 0.03 to 0.1 Å. It also takes an enolate, an allyl cation or a cyanine for what is drawn, a double bond
beside a single one: 1.35 and 1.49 Å in the acetylacetonate ion, where both are 1.40 Å. Refining with GFN2-xTB or
density-functional theory corrects the angles and the lengths; for the order of the forms, compare them with a
quantum method.

## Finding minimum-energy structures

The energy of a molecule as a function of its atoms' positions is its **potential energy surface**.
Stable structures are minima on that surface: points where the forces (the negative gradient of the
energy) vanish and every displacement raises the energy. **Minimisation** walks downhill: each step
computes the forces and moves the atoms along them, with quasi-Newton methods (L-BFGS and BFGS) that
learn the surface's curvature as they go, until the forces and steps fall below set limits.

```math
\mathbf{F} = -\nabla E(\mathbf{x}), \qquad \mathbf{x}_{k+1} = \mathbf{x}_k + \alpha_k\, \mathbf{B}_k^{-1}\, \mathbf{F}_k
```

Here $\mathbf{x}$ holds all the atoms' coordinates, $\mathbf{B}_k$ is the current estimate of the
Hessian (the matrix of second derivatives, the surface's curvature) and $\alpha_k$ a step length chosen
so that the energy falls.

The forces also vanish on a **saddle point**, and a structure whose symmetry holds it there stays there:
water drawn straight, biphenyl drawn flat, two methyl groups face to face. So a flat drawing is given
depth first, and where a force-field minimisation ends, the atoms are moved by about 0.02 Å and it goes on
if that leads lower.

A minimisation finds the minimum **nearest** to where it starts. A flexible molecule has many minima
(its conformers), and the global minimum is only found by trying several starting structures. Quantum
optimisations use geomeTRIC, which describes the structure in internal coordinates (bonds, angles,
dihedrals, and the translation and rotation of separate fragments) where the surface is simpler, and
tests convergence with Gaussian's four criteria (largest and root-mean-square force, largest and
root-mean-square step).

A **transition state** is a saddle point: a maximum along one direction (the reaction coordinate) and
a minimum in all others. A TS search follows the one direction uphill while minimising along the
rest. The **intrinsic reaction coordinate** (IRC) then follows the steepest-descent path down from the
transition state in both directions, to show which minima it connects. The descent is in mass-weighted
coordinates (each atom's displacement multiplied by the square root of its mass), so the path's course
depends on the masses, though the minima it joins do not, and its length is measured in amu^½·bohr.

## Semi-empirical quantum chemistry

Semi-empirical methods keep the quantum mechanics of the valence electrons but replace most of the
expensive integrals with simple expressions and fitted parameters. They are hundreds to thousands of
times faster than density-functional theory, and far more transferable than force fields because
they describe electrons.

* **GFN2-xTB** (extended tight binding, from Grimme's group, run by xtb) uses a minimal valence basis,
  self-consistent atomic charges with multipole electrostatics and the D4 dispersion correction. It was
  fitted for Geometries, Frequencies and Non-covalent interactions (hence GFN), for elements up to
  radon. Geometries are usually close to those of density-functional theory; energies of reactions
  and conformers carry errors of a few kcal/mol. MoleculeForge uses it to refine geometries in repair,
  and for Hessians, thermochemistry and charges in the property battery.
* **PM7** (run by MOPAC) uses the neglect of diatomic differential overlap approximation, with
  parameters fitted to experimental heats of formation and structures. It reports the **heat of
  formation** of the molecule directly.

A calculation without a solvent describes one molecule in empty space. Some molecules do not exist there:
the zwitterions of amino acids, and salts of ammonium ions with small anions, give a proton of the
N–H bonds back to the anion as soon as they are optimised, and become the neutral acid and amine.
MoleculeForge looks at every bond after an optimisation. Where one has come apart (longer than 1.4 times
the covalent radii of its atoms add up to), it repeats the GFN2-xTB calculation in water, with the ALPB
model of a continuous solvent; the geometry and all values are then those in water, and the results say
so. Where the bond breaks in water too (the 1-propyl cation, which rearranges to the 2-propyl one),
Repair keeps the force field's geometry, and Minimise and Properties name the bond. PM7's heat of formation
is left out where its own optimisation breaks a bond, since it would be that of another molecule.

GFN2-xTB is fitted to many molecules, and some come out wrong. What MoleculeForge does about those it knows:

* **Two C=O groups side by side** (oxalic acid, methyl pyruvate, biacetyl) lie flat in truth, and GFN2-xTB
  twists them, oxalic acid by some 90°. Groups that start flat are held by a term
  $k\,(1 - \cos\varphi)$ with $k$ = 0.0128 hartree, $\varphi$ being the angle from flat; those that end up
  more than 15° from it all the same, as crowded ones do (benzil), are let go. The energy given is
  GFN2-xTB's own, without the term; vibrations are computed with it. The results say which bond was held.
* **Bonds to mercury, thallium and lead** come out up to 0.27 Å too long, above all those to carbon
  (dimethylmercury 2.35 Å, measured 2.08), as do the fluorides of divalent tin and germanium. Repair does not
  use a result with such a bond more than 0.12 Å longer than usual; Minimise and Properties say that the
  geometry cannot be trusted.
* **SeF₄, TeF₄ and SOF₄** come out as square pyramids instead of see-saws and a trigonal bipyramid. Repair
  does not use a result whose shape contradicts VSEPR.
* **Hydrogen peroxide** comes out flat; repair optimises it with B3LYP, which turns its O–H bonds by 112.4°
  (measured 111 to 113°). CH₃OOH, for which that would take too long, is left flat.
* **Not corrected:** bonds between strongly ionic atoms and some metal–oxygen double bonds are 0.09 to
  0.18 Å too short (NaF 1.75 Å, measured 1.93; OsO₄ 1.62 Å, measured 1.71). Methyl and hydroxyl groups that
  turn almost freely can end up some 10 to 35° from where they belong, for a few hundredths of a kcal/mol.
  And the order of a molecule's conformers is off by 1.2 kcal/mol on average, and by up to 3.5, against
  SCS-MP2/def2-TZVP on 27 molecules.

## Quantum chemistry

### The problem being solved

Chemistry is the behaviour of electrons around nuclei, described by the Schrödinger equation. Because
nuclei are thousands of times heavier than electrons, the electrons can be solved for with the nuclei
held still (the **Born–Oppenheimer approximation**): each arrangement of nuclei then has one electronic
energy, and those energies form the potential energy surface. The equation cannot be solved exactly
for more than one electron, so every method is an approximation, and the methods differ in how much of
the physics they keep and what they cost.

With the nuclei fixed, the electronic Hamiltonian holds the electrons' kinetic energy, their attraction
to the nuclei (charges $Z_A$), their repulsion of one another and the repulsion between the nuclei
(in atomic units):

```math
\hat{H}\Psi = E\Psi, \qquad \hat{H} = -\frac{1}{2} \sum_i \nabla_i^2 - \sum_{i,A} \frac{Z_A}{r_{iA}} + \sum_{i<j} \frac{1}{r_{ij}} + \sum_{A<B} \frac{Z_A Z_B}{R_{AB}}
```

### Orbitals and basis sets

Electrons are described by **molecular orbitals**, each built as a combination of **basis functions**
centred on the atoms (linear combination of atomic orbitals). The functions are Gaussians, because the
integrals between Gaussians can be computed quickly and exactly. The basis set decides how flexible
the orbitals can be:

* **Minimal** (STO-3G): one function for each orbital of the occupied shells (five for carbon: 1s, 2s and
  three 2p). Qualitative only.
* **Split valence** (3-21G, 6-31G): two or more functions per valence orbital, so orbitals can grow and
  shrink as bonds form. **Triple zeta** (6-311G, cc-pVTZ, def2-TZVP) uses three.
* **Polarisation functions** (the `*`, `(d)` and `(d,p)` of Pople sets, built into cc-pVXZ and def2):
  functions of higher angular momentum, so electron density can shift to one side of an atom, as in a
  bond. Needed for reliable geometries.
* **Diffuse functions** (`+` in Pople sets, `aug-` in Dunning's): wide functions for electrons far from
  the nuclei, essential for anions, excited states and weak interactions.
* **Correlation-consistent** sets (cc-pVDZ, cc-pVTZ, cc-pVQZ...) improve systematically toward the
  complete-basis-set limit.
* **Effective core potentials** (in the def2 sets beyond krypton, and LANL2DZ) replace the inner
  electrons of heavy atoms by a potential that also includes the main relativistic effects.

Larger basis sets are more accurate and much more expensive. The cost of a calculation grows with a
power of the number of basis functions N: roughly N³ to N⁴ for Hartree–Fock and DFT, N⁵ for MP2, N⁶
for CCSD and N⁷ for CCSD(T).

Each orbital $\phi_i$ is a sum over the $N$ basis functions $\chi_\mu$, and each basis function a fixed combination
(a contraction) of Gaussian primitives centred on its atom:

```math
\phi_i(\mathbf{r}) = \sum_{\mu=1}^{N} C_{\mu i}\, \chi_\mu(\mathbf{r}), \qquad \chi_\mu(\mathbf{r}) = \sum_k d_{k\mu}\, x^{l} y^{m} z^{n}\, e^{-\alpha_k r^2}
```

with x, y and z measured from the atom and l + m + n = 0, 1, 2, … for s, p, d, … functions. The six
Cartesian d functions (l + m + n = 2) include one s-like combination, x² + y² + z²; **spherical** sets
drop it and keep five (5D), and similarly seven of the ten Cartesian f functions (7F). The two choices
give slightly different energies, which is why MoleculeForge uses each basis set the way Gaussian
does: Cartesian (6D 10F) for 6-31G(d) and its relatives, spherical for the others.

### Hartree–Fock and the self-consistent field

**Hartree–Fock** (HF) lets each electron move in the average field of all the others. Since that field
depends on the orbitals being sought, the equations are solved iteratively: guess orbitals, build the
field, solve for new orbitals, and repeat until nothing changes (the **self-consistent field**, SCF).
In a basis set, the Hartree–Fock equations become a matrix eigenvalue problem, the Roothaan–Hall
equations, in which the Fock matrix F depends on the density matrix P built from its own solutions:

```math
\mathbf{F}\mathbf{C} = \mathbf{S}\mathbf{C}\boldsymbol{\varepsilon}, \qquad F_{\mu\nu} = h_{\mu\nu} + \sum_{\lambda\sigma} P_{\lambda\sigma} \left[ (\mu\nu|\lambda\sigma) - \tfrac{1}{2} (\mu\lambda|\nu\sigma) \right], \qquad P_{\lambda\sigma} = 2 \sum_{i}^{\text{occ}} C_{\lambda i}\, C_{\sigma i}
```

S is the overlap of the basis functions, h the one-electron part (kinetic energy and attraction to the
nuclei), (μν|λσ) the two-electron repulsion integrals and ε the orbital energies. The SCF stops when the
energy and the orbitals no longer change (by default to 10⁻¹⁰ hartree; the
[Quantum chemistry](QUANTUM.md) reference gives the criteria).
Hartree–Fock includes the exchange between electrons of the same spin exactly, but misses the way
electrons avoid one another instantaneously: the **correlation energy**. That is only about 1 % of
the total energy, but it is of the size of chemical bond energies, so HF bond energies and reaction
energies are poor, although HF geometries of ordinary molecules are reasonable.

Closed-shell molecules use one set of orbitals for both spins (restricted, RHF); molecules with
unpaired electrons use separate orbitals for α and β spins (unrestricted, UHF), as Gaussian does.

### Electron correlation

Correlated wavefunction methods start from Hartree–Fock and add the missing correlation:

* **MP2** (second-order Møller–Plesset perturbation theory) treats correlation as a small correction.
  It recovers most of it at moderate cost and is good for weak interactions, but can overshoot for
  stacked aromatic rings.
* **CISD** mixes in all single and double excitations variationally. It is not size-consistent: two
  molecules far apart do not get twice the energy of one, so it is mainly of historical and
  comparative interest.
* **CCSD** (coupled-cluster singles and doubles) includes the excitations in exponential form, which
  makes it size-consistent. **CCSD(T)** adds the triple excitations by perturbation theory and, with a
  large basis set, gives energies within about 1 kcal/mol of experiment for molecules that one
  electron configuration describes well. It is called the "gold standard" of quantum chemistry, and its
  N⁷ cost limits it to small molecules.

As in Gaussian, the core electrons are left uncorrelated (frozen core) by default.

In formulas, MP2 adds a sum over pairs of occupied spin orbitals i, j promoted to virtual ones a, b,
and coupled cluster writes the wavefunction as the exponential of excitation operators acting on the
Hartree–Fock determinant (T̂₁ for single excitations, T̂₂ for doubles):

```math
E^{(2)} = \frac{1}{4} \sum_{ij}^{\text{occ}} \sum_{ab}^{\text{virt}} \frac{\left| \langle ij \| ab \rangle \right|^2}{\varepsilon_i + \varepsilon_j - \varepsilon_a - \varepsilon_b}, \qquad |\Psi_\text{CCSD}\rangle = e^{\hat{T}_1 + \hat{T}_2}\, |\Phi_\text{HF}\rangle
```

### Density-functional theory

**Density-functional theory** (DFT) computes the energy from the electron density rather than the
wavefunction. The Hohenberg–Kohn theorems show that the ground-state density determines everything;
the Kohn–Sham method computes the density from orbitals, as Hartree–Fock does, and puts every
difficult effect of exchange and correlation into one term, the **exchange–correlation functional**.
The exact functional is unknown, so many approximations exist, ordered by the ingredients they use
(Perdew's "Jacob's ladder"):

| Rung | Uses | Examples |
|---|---|---|
| Local density (LDA) | The density at each point | LSDA (SVWN) |
| Generalised gradient (GGA) | Density and its gradient | BLYP, BP86, PBE |
| Meta-GGA | Also the kinetic-energy density | TPSS, M06-L |
| Hybrid | Also a share of exact (Hartree–Fock) exchange | B3LYP (20 %), PBE0 (25 %), M06-2X (54 %) |
| Range-separated hybrid | Exact exchange growing with distance | CAM-B3LYP, ωB97X-D |
| Double hybrid | Also MP2-like correlation | B2PLYP |

The Kohn–Sham energy is the kinetic energy of the orbitals, the attraction to the nuclei, the classical
(Coulomb) repulsion of the density with itself and the exchange–correlation energy. B3LYP, for
example, mixes 20 % exact exchange with Becke's 1988 gradient correction and the LYP and VWN
correlation functionals, with three parameters fitted to thermochemical data:

```math
E[\rho] = T_s[\rho] + \int v_\text{ext}(\mathbf{r})\, \rho(\mathbf{r})\, \mathrm{d}\mathbf{r} + \frac{1}{2} \iint \frac{\rho(\mathbf{r})\, \rho(\mathbf{r}')}{|\mathbf{r} - \mathbf{r}'|}\, \mathrm{d}\mathbf{r}\, \mathrm{d}\mathbf{r}' + E_\text{xc}[\rho]
```

```math
E_\text{xc}^\text{B3LYP} = (1 - a_0)\, E_x^\text{LSDA} + a_0\, E_x^\text{HF} + a_x\, \Delta E_x^\text{B88} + a_c\, E_c^\text{LYP} + (1 - a_c)\, E_c^\text{VWN}, \qquad a_0 = 0.20, \; a_x = 0.72, \; a_c = 0.81
```

Programs differ in which of Vosko, Wilk and Nusair's parametrisations they use for the last term;
Gaussian uses their functional III, and so does MoleculeForge.

Hybrid functionals are the usual choice for molecules: geometries close to experiment and reaction
energies with typical errors of a few kcal/mol, at a cost close to Hartree–Fock's. Range-separated
hybrids describe charge-transfer excitations and long-range effects better. The exchange–correlation
energy is integrated numerically on a grid of points around each atom; MoleculeForge uses Gaussian's
default UltraFine grid, (99, 590): 99 radial shells of 590 points each. The points go along with the
atoms, and the forces and vibrations take that into account.

**Dispersion.** The attraction between fluctuating charge distributions (London dispersion) holds
stacked rings, alkane chains and molecular crystals together, and most functionals miss it. Grimme's
**D3** correction adds it as a sum over atom pairs of −C₆/R⁶ and −C₈/R⁸ terms, with coefficients that
depend on each atom's surroundings and a damping function that switches the term off at short range
(zero damping, `GD3`, or Becke–Johnson damping, `GD3BJ`). Use it for any problem involving
non-covalent interactions or conformational energies.

With Becke–Johnson damping, for example, the correction is

```math
E_\text{disp}^\text{D3(BJ)} = -\sum_{A<B} \sum_{n=6,8} s_n\, \frac{C_n^{AB}}{R_{AB}^n + \left( a_1 R_0^{AB} + a_2 \right)^n}, \qquad R_0^{AB} = \sqrt{C_8^{AB} / C_6^{AB}}
```

where s₆, s₈, a₁ and a₂ are fitted for each functional.

### Matching Gaussian

The engine is PySCF, a well-tested open-source program, set up the way Gaussian 16 works by default:
the same physical constants (CODATA 2010), the same definitions of the functionals (B3LYP with the VWN
functional III, PBE with the constants printed in its paper), Cartesian or spherical basis functions
as Gaussian uses them, Gaussian's own versions of some basis sets, the same frozen core, integration
grid, SCF convergence and optimisation criteria. The result is that the same calculation gives the
same energy: 41 reference energies computed by Gaussian 16 and published by NIST are reproduced to
within 10⁻⁵ hartree (most within 2 × 10⁻⁶). The [Quantum chemistry](QUANTUM.md) reference lists every
convention and every known difference, and the [Validation report](VALIDATION_REPORT.md) the numbers.

## Properties from quantum chemistry

### Vibrations and spectra

At a minimum, the energy rises quadratically for small displacements. The **Hessian** (the matrix of
second derivatives of the energy with respect to the atoms' positions), divided by the atomic masses
and diagonalised, gives the **normal modes** and their **harmonic frequencies**: 3N − 6 of them for a
molecule of N atoms (3N − 5 for a linear one), once translations and rotations are removed. An
**imaginary frequency** (printed as negative) means the energy goes down along that mode: the
structure is not a minimum. A transition state has exactly one. GFN2-xTB's second derivatives are
numerical, and one of its frequencies between −20 cm⁻¹ and zero may be noise, usually that of a methyl
group that turns freely; it is not counted as imaginary.

```math
H^\text{mw}_{ij} = \frac{1}{\sqrt{m_i m_j}}\, \frac{\partial^2 E}{\partial x_i\, \partial x_j}, \qquad \tilde{\nu}_k = \frac{\sqrt{\lambda_k}}{2\pi c}
```

Here $\lambda_k$ are the eigenvalues of the mass-weighted Hessian and $\tilde{\nu}_k$ the wavenumbers;
a negative $\lambda_k$ gives an imaginary frequency.

* **Isotopes** change the masses but not the energy surface (the Born–Oppenheimer approximation), so a
  labelled atom changes the frequencies and nothing in the Hessian: deuterium lowers an O–H stretch by
  nearly √2 (heavy water's stretches lie near 2700 cm⁻¹, water's near 3700). The Teller–Redlich product
  rule ties the two sets of frequencies together exactly, and the engine is tested against it.
* **IR intensities** come from how the dipole moment changes along each mode, **Raman activities**
  from how the polarisability changes; both are computed from analytic gradients in small electric
  fields.
* Real vibrations are anharmonic, and approximate methods add their own errors, so computed harmonic
  frequencies are usually a few per cent too high. Multiplying by a **scale factor** (around 0.96–0.97
  for B3LYP with a medium basis set, closer to 0.9 for Hartree–Fock) brings them close to experiment.
* Spectra are drawn by giving each line a width: Lorentzian bands for IR and Raman, Gaussian bands for
  UV-Vis, as GaussView draws them.

The IR intensity of mode $k$ comes from the change of the dipole moment $\boldsymbol{\mu}$ along its
normal coordinate $Q_k$, and the Raman activity from the changes of the mean polarisability
($\bar{\alpha}_k'$) and of its anisotropy ($\gamma_k'$):

```math
I_k^\text{IR} \propto \left| \frac{\partial \boldsymbol{\mu}}{\partial Q_k} \right|^2, \qquad S_k^\text{Raman} = 45\, \bar{\alpha}_k'^2 + 7\, \gamma_k'^2
```

### Thermochemistry

From the frequencies, the molecule's mass and its moments of inertia, statistical mechanics gives
enthalpy, entropy and free energy at any temperature and pressure. The model treats the molecule as an
**ideal gas** (translation), a **rigid rotor** (rotation, with the symmetry number from the point
group) and **harmonic oscillators** (vibration), as Gaussian does:

* The **zero-point energy**, ½ Σ hν over all modes, is present even at absolute zero.
* H = E(electronic) + ZPE + thermal energy + RT, and G = H − TS.
* Very low frequencies make the harmonic entropy unreliable; Grimme's **quasi-RRHO** free energy, reported
  beside the harmonic one, treats modes below about 100 cm⁻¹ increasingly as free rotors instead.

The partition functions, and the vibrational energy and entropy, are those of Ochterski's
*Thermochemistry in Gaussian*, with $\Theta_k = h\nu_k/k_B$ for each real frequency, $m$ the mass, $p$
the pressure, $\sigma$ the rotational symmetry number and $\Theta_A$, $\Theta_B$, $\Theta_C$ the
rotational temperatures (for a non-linear molecule):

```math
q_\text{trans} = \left( \frac{2\pi m k_B T}{h^2} \right)^{3/2} \frac{k_B T}{p}, \qquad q_\text{rot} = \frac{\sqrt{\pi}}{\sigma}\, \frac{T^{3/2}}{\sqrt{\Theta_A \Theta_B \Theta_C}}, \qquad q_\text{vib} = \prod_k \frac{1}{1 - e^{-\Theta_k / T}}
```

```math
E_\text{vib} = R \sum_k \Theta_k \left( \frac{1}{2} + \frac{1}{e^{\Theta_k / T} - 1} \right), \qquad S_\text{vib} = R \sum_k \left( \frac{\Theta_k / T}{e^{\Theta_k / T} - 1} - \ln\left( 1 - e^{-\Theta_k / T} \right) \right)
```

### Orbitals, density and electrostatic potential

The highest occupied and lowest unoccupied molecular orbitals (**HOMO** and **LUMO**) show where a
molecule gives and accepts electrons; their energy difference relates to its reactivity and its
lowest electronic excitation. Orbitals are drawn as isosurfaces (surfaces of constant value, positive
and negative lobes in two colours). The **electrostatic potential** mapped onto a surface of the
electron density shows where a molecule attracts positive charges (electron-rich regions) and negative
ones, which guides how molecules approach each other.

### Atomic charges

An atom's charge in a molecule is not an observable, so several definitions exist, and their values
differ:

* **Mulliken** and **Löwdin** charges divide the electrons by basis functions; they are quick, but
  change strongly with the basis set.
* **Natural population analysis** (NPA) first builds atom-centred natural orbitals, and depends much
  less on the basis.
* **Electrostatic-potential charges** (CHelpG and Merz–Kollman) are fitted to reproduce the potential
  around the molecule, which makes them the natural choice for force fields and for comparing
  molecules' electrostatics.
* **Hirshfeld** and **CM5** charges (for imported results) share the density among atoms in proportion
  to free-atom densities.

Mulliken charges subtract the electrons in an atom's basis functions from its nuclear charge $Z_A$;
electrostatic-potential charges are the charges $q_A$ on the nuclei that best reproduce the computed
potential $V$ at points $\mathbf{r}_k$ around the molecule (on nested shells for Merz–Kollman, on a
cubic grid for CHelpG), with the total charge $Q$ kept:

```math
q_A^\text{Mulliken} = Z_A - \sum_{\mu \in A} (\mathbf{P}\mathbf{S})_{\mu\mu}, \qquad \min_{\{q_A\}} \sum_k \left( V(\mathbf{r}_k) - \sum_A \frac{q_A}{|\mathbf{r}_k - \mathbf{R}_A|} \right)^2 \;\text{ with }\; \sum_A q_A = Q
```

### NMR chemical shifts

A magnetic field induces currents in the electron cloud that shield each nucleus. The **shielding
tensor** σ is computed with gauge-including atomic orbitals (GIAO), which make the result independent
of where the origin of the coordinates is put. The chemical shift is the difference from a reference
compound computed at the same level of theory: tetramethylsilane for ¹H, ¹³C and ²⁹Si, CFCl₃ for ¹⁹F,
and NH₃, PH₃ and H₂O for ¹⁵N, ³¹P and ¹⁷O (these three are not the compounds of the experimental
scales, so those shifts are offset from the experimental ones by a constant). The shielding is the
mixed second derivative of the energy with respect to the magnetic field B and the nuclear magnetic
moment m:

```math
\sigma_{\alpha\beta} = \frac{\partial^2 E}{\partial B_\alpha\, \partial m_\beta}, \qquad \delta = \sigma_\text{ref} - \sigma
```
With a hybrid functional and a triple-zeta basis, ¹³C shifts are typically within
a few ppm of experiment, and ¹H shifts within a few tenths of a ppm.

### Excited states and UV-Vis spectra

**Time-dependent DFT** (TD-DFT) computes how the density responds to light of each frequency, which
gives excitation energies and **oscillator strengths** (how intense each absorption is). For valence
excitations of organic molecules, hybrid functionals are typically within 0.2–0.4 eV of experiment.
TD-DFT is less reliable for charge-transfer excitations (use a range-separated hybrid such as
CAM-B3LYP) and cannot describe states dominated by double excitations.

Excitation energies are counted from the state the calculation starts from. If that is not the ground
state, a lower one has a negative energy: the lowest triplet of methylene, CH₂, computed from its singlet,
is an example. The **Tamm–Dancoff approximation** (TDA) leaves out the coupling to de-excitations. Its
singlet energies are a little higher, but for triplets it is often the better choice: where the reference
is nearly unstable against unpairing its electrons, full TD-DFT gives triplet energies far too low, and
beyond that point no real energy at all. MoleculeForge then lists the TDA energies and says so.

The oscillator strength of excitation n, and the absorption spectrum drawn from all of them (ε in
L mol⁻¹ cm⁻¹, wavenumbers and the band half-width σ in cm⁻¹, as GaussView draws it):

```math
f_{0n} = \frac{2}{3}\, \Delta E_{0n} \left| \langle \Psi_0 | \hat{\boldsymbol{\mu}} | \Psi_n \rangle \right|^2, \qquad \varepsilon(\tilde{\nu}) = 1.3062974 \times 10^{8} \sum_n \frac{f_{0n}}{\sigma} \exp\left[ -\left( \frac{\tilde{\nu} - \tilde{\nu}_n}{\sigma} \right)^2 \right]
```

### Solvents

A solvent changes energies, structures and spectra. **Continuum models** replace the solvent by a
polarisable dielectric around a molecule-shaped cavity: the solute's charges polarise the continuum,
which acts back on the solute. IEF-PCM (Gaussian's default) and C-PCM describe the electrostatics;
**SMD** adds terms for cavity formation, dispersion and the solvent's structure, fitted to experimental
solvation free energies, and is the model to use for solvation energies. A continuum model has no
explicit solvent molecules, so specific hydrogen bonds to the solvent are only included on average.

The continuum's response is represented by apparent charges $q_k$ on small elements $\mathbf{s}_k$ of
the cavity surface. In C-PCM they follow from the solute's potential $\mathbf{V}$ there, with $\mathbf{S}$
holding the elements' mutual Coulomb interactions and $\varepsilon$ the solvent's dielectric constant
(78.36 for water); the
electrostatic part of the solvation free energy is then half their interaction with the solute:

```math
\mathbf{S}\, \mathbf{q} = -\frac{\varepsilon - 1}{\varepsilon}\, \mathbf{V}, \qquad G = \langle \Psi | \hat{H}_0 | \Psi \rangle + \frac{1}{2} \sum_k q_k\, V(\mathbf{s}_k)
```

## Molecular dynamics

**Molecular dynamics** follows the motion of the atoms in time by integrating Newton's equations of
motion with a force field, in steps of about a femtosecond (10⁻¹⁵ s; the default is 1 fs, short
enough for the fastest motions, X–H vibrations). MoleculeForge runs **Langevin dynamics**: each atom
also feels a small friction and random kicks, which together keep the temperature at the value you
set (a thermostat), as a surrounding medium would. The desktop engine uses OpenMM, with MMFF94 written
as OpenMM forces whose energies match RDKit's exactly. Up to 100 atoms (300 where no graphics card can be used) it runs on
one processor core in double precision, which is as fast there and repeats a run exactly; larger molecules run
on the graphics card or on all cores. Molecules MMFF94 does not cover (boron, selenium, silicon with five neighbours) run with UFF,
as corrected above, on the program's own integrator, up to 400 atoms.

Each atom $i$, of mass $m_i$, follows the Langevin equation, with $\gamma$ the friction coefficient and
$\boldsymbol{\eta}_i(t)$ uncorrelated random noise; both integrate it with the "middle" scheme of Leimkuhler and Matthews,
which samples configurations accurately at the usual time steps:

```math
m_i\, \ddot{\mathbf{r}}_i = -\nabla_i E - \gamma\, m_i\, \dot{\mathbf{r}}_i + \sqrt{2 \gamma\, m_i k_B T}\; \boldsymbol{\eta}_i(t)
```

The radius of gyration, a measure of how compact the molecule is, is the mass-weighted root-mean-square
distance of the atoms from the centre of mass $\mathbf{r}_\text{c}$:

```math
R_g = \sqrt{ \frac{\sum_i m_i\, |\mathbf{r}_i - \mathbf{r}_\text{c}|^2}{\sum_i m_i} }
```

The centre of mass is held still, so a molecule of N atoms has 3N − 3 degrees of freedom, and the
temperature is taken from the speeds in the middle of each step, where this scheme has them right. A time
step too long for the temperature makes any such simulation fly apart; a run that does is stopped, and
the message says why.

A simulation shows how a molecule moves and which shapes it visits at that temperature, and gives
averages such as the potential energy, the radius of gyration and, from energy fluctuations, the heat
capacity. Its limits are those of the force field (no bond breaking) and of time: a few nanoseconds at
most here, too short for slow processes such as protein folding.

## Docking

**Docking** predicts how a small molecule (the ligand) fits into a binding site of a larger one (the
receptor), and how strongly. MoleculeForge uses AutoDock Vina. Its **scoring function** adds up terms
for steric contact, repulsion, hydrophobic contact and hydrogen bonds between ligand and receptor
atoms, and divides by a penalty for the ligand's rotatable bonds (the entropy it loses on binding). A
**Monte Carlo search** with local optimisation tries many positions, orientations and conformations of
the ligand inside a search box; **exhaustiveness** (default 8) sets how long it searches. Ligand and
receptor are prepared with Meeko (AutoDock atom types and Gasteiger charges), and without a box given,
the search covers the whole receptor (blind docking).

The score sums a function of the surface distance $d_{ij}$ over pairs of ligand and receptor atoms, $f$
being two attractive Gaussian terms, a repulsion, a hydrophobic and a hydrogen-bond term weighted by
the atom types $t$, and divides by the rotatable-bond penalty ($N_\text{rot}$ rotatable bonds,
$w = 0.0585$):

```math
\Delta G_\text{bind} \approx \frac{\sum_{i<j} f_{t_i t_j}(d_{ij})}{1 + w\, N_\text{rot}}
```

The score is an estimate of the binding free energy in kcal/mol, with a typical error of 2 to 3
kcal/mol: rank related ligands and compare poses with it, and do not read it as a measured affinity.
The receptor is held rigid and water is not modelled: the water molecules of a receptor read from a
crystal structure are left out, and the result says how many, since a rigid water would only block the
site it occupies. A receptor of several pieces — chains, cofactors, ions — is typed piece by piece.

## Molecular descriptors

Descriptors are numbers computed from the structure that summarise properties relevant to drug-likeness
and behaviour in water:

| Descriptor | Meaning |
|---|---|
| Molecular weight | From IUPAC standard atomic weights |
| logP | Octanol–water partition coefficient (lipophilicity), from atomic contributions (Wildman–Crippen) |
| TPSA | Topological polar surface area: the surface of N, O and attached H atoms (Ertl), related to absorption |
| H-bond donors and acceptors | N, O and S atoms that can give a hydrogen to a hydrogen bond, or accept one (RDKit's patterns: an amide's nitrogen and the O–H oxygen of an acid are no acceptors) |
| Rule of five | Lipinski: weight ≤ 500, logP ≤ 5, ≤ 5 donors, ≤ 10 acceptors, counted his way (every N–H and O–H; every N and O); more than one violation predicts poor oral absorption |
| Veber rules | ≤ 10 rotatable bonds and TPSA ≤ 140 Å² |
| QED | Quantitative estimate of drug-likeness (Bickerton), from 0 to 1 |
| pKa estimates | The aqueous pKa of the parent compound of each ionisable group, from the CRC Handbook (±1.5 units) |
| SASA | Solvent-accessible surface area: the surface traced by a 1.4 Å probe sphere rolled over the atoms (Lee–Richards) |

logP adds the contributions $a_i$ of the $n_i$ atoms of each of Wildman and Crippen's atom types; QED
is the weighted geometric mean of the desirabilities $d_i$ (each from 0 to 1) of eight properties: molecular
weight, logP, hydrogen-bond donors and acceptors, polar surface area, rotatable bonds, aromatic rings
and structural alerts:

```math
\log P = \sum_i n_i\, a_i, \qquad \text{QED} = \exp\left( \frac{\sum_{i=1}^{8} w_i \ln d_i}{\sum_{i=1}^{8} w_i} \right)
```

These are fast estimates that rest on statistics over known molecules, useful for comparing and
filtering molecules rather than as exact physical values.

## Units, constants and numbers

Every value is shown with its unit, and the method that produced it is listed beside it (hover over a
value, or see the results table). Quantum chemistry works in **atomic units**: energies in hartree
(Eh), distances in bohr. MoleculeForge uses the CODATA 2010 constants, as Gaussian 16 does, so its
conversions agree with Gaussian's:

| Quantity | Value |
|---|---|
| 1 hartree | 627.509474 kcal/mol = 2625.4996 kJ/mol = 27.21138505 eV |
| 1 bohr | 0.52917721092 Å |
| 1 kcal/mol | 4.184 kJ/mol (exact) |
| Wavenumber | 1 cm⁻¹ ≈ 0.0028591 kcal/mol |
| Dipole moment | 1 e·bohr ≈ 2.5417 debye |

Calculations are repeatable: the same input gives the same result on the same computer, apart from the last
printed digit of some values (in quantum chemistry the thirteenth), as several cores add up in changing
order. Where a method is random (conformer generation, docking, dynamics), a fixed seed makes it repeatable.
Molecular dynamics is the exception for large molecules: a rounding error there grows from step to step, so
two runs above the sizes given under *Molecular dynamics* part after some picoseconds, though their averages
agree.

## Accuracy, and choosing a method

Every method trades accuracy for time. As a rough guide, for organic molecules of moderate size:

| Task | Quick | Reliable | Most accurate (small molecules) |
|---|---|---|---|
| Geometry | MMFF94 (Live physics, Repair) | GFN2-xTB, then B3LYP-D3(BJ)/6-31G(d) or def2-SVP | ωB97X-D or B3LYP-D3(BJ)/def2-TZVP; MP2 or CCSD(T) |
| Reaction or conformer energies | GFN2-xTB | Hybrid or range-separated hybrid with D3, triple-zeta basis | CCSD(T)/cc-pVTZ or larger at a DFT geometry |
| Vibrational spectra | GFN2-xTB | B3LYP-D3(BJ)/6-31G(d) or larger, with a scale factor | Larger basis; anharmonic effects are not included |
| NMR shifts | — | B3LYP or PBE0, triple-zeta basis, GIAO | Larger basis, conformer averaging |
| UV-Vis | — | TD-DFT with a hybrid (PBE0, B3LYP) | Range-separated hybrid for charge transfer |
| Binding poses | Docking (Vina) | Docking, then minimisation or MD | Beyond this program: free-energy simulations |

Typical accuracies of the methods as published: hybrid DFT bond lengths within about 0.01–0.02 Å,
angles within 1–2°, reaction energies within a few kcal/mol; CCSD(T) with a large basis set within about
1 kcal/mol; scaled harmonic frequencies within a few per cent. These are averages over benchmark sets;
an individual molecule can be worse, especially for transition metals, radicals and molecules with
several important electron configurations, where single-reference methods can fail.

What MoleculeForge itself was checked against:

* Geometries, dipole moments, molecular weights and descriptors of reference molecules from one-click
  repair and the property battery, against experiment, with the tolerances bond lengths ±0.03 Å, angles
  ±2° and dipole moments ±0.3 D: all pass.
* Structures as they open, before any calculation, against measured ones: 243 bonds at metals
  (0.03 Å off on average), 117 other bonds of boron and the heavier main-group elements (0.02 Å), those of
  38 atoms with more than four pairs of electrons (0.04 Å), and 67 angles beside the lone pairs of heavier
  atoms (2°).
* Quantum-chemistry energies against Gaussian 16 for 41 cases, each probing one convention: all within
  their tolerances, the largest difference 8.4 × 10⁻⁶ hartree. Frequencies and IR intensities of water,
  ammonia and hydrogen peroxide with six methods against Gaussian's: within 1 cm⁻¹, but for hydrogen
  peroxide's O–H stretches (3 cm⁻¹). Water's optimised geometry and Raman activities against Gaussian's.

The details are in the [Validation report](VALIDATION_REPORT.md) and the
[Quantum chemistry](QUANTUM.md) reference. What is not offered: QM/MM and ONIOM, periodic systems
(crystals and surfaces), multireference methods (CASSCF), EOM-CCSD excited states and NBO analysis
beyond natural charges.

## The assistant

The assistant is a language model that runs on your computer through llama.cpp. It answers questions
about chemistry and about the molecule you are working on, and it can use the program's own tools:
checking and repairing structures, computing descriptors and properties, docking, looking up elements
and library molecules. Numbers in its answers must come from those tools, from your message or from
the curated reference passages it reads: before an answer is shown, every number in it is checked
against those sources, and an answer that fails the check is withdrawn and worked out again with the
tools. The check reads the unit with the number, so a mass in kilograms per mole is not taken for one in
grams per mole. Nothing is ever computed from a structure the model has written itself: a question about a
substance is answered from the library, from a formula or structure you give, or not at all. Even so, a
language model can misunderstand a question or explain something wrongly, so treat its explanations as you
would a colleague's, and the tool results as the measurements. It refuses questions outside chemistry and
requests for anything dangerous.

## Privacy and security

* Nothing leaves your computer. The program makes no network connections; the language model listens
  only on your own computer, on a random port with a random key.
* The interface can ask the engine only for the operations on its list, and every request is checked
  for form and size before it reaches the engine.
* Text written by the language model is cleaned before it is displayed, so it cannot contain links,
  images or scripts.
* Files you open are read as data and never run; molecules and results are stored in your user
  folder.

## Glossary

* **Ab initio**: computed from the laws of quantum mechanics and physical constants alone, with no
  parameters fitted to experiment: Hartree–Fock, MP2 and coupled cluster.
* **Aromatic**: a planar ring whose 4n + 2 π electrons are shared around it, which makes it unusually
  stable; its bonds are neither single nor double.
* **Basis set**: the set of functions (Gaussians centred on the atoms) from which molecular orbitals
  are built. Bigger sets give more accurate and much slower calculations.
* **Born–Oppenheimer approximation**: solving for the electrons with the nuclei held still, which gives
  each arrangement of the nuclei one energy.
* **Conformer**: one of the shapes a molecule can take by turning about its single bonds; each is a
  minimum of the potential energy surface.
* **Convergence**: the point at which an iterative calculation (an SCF, an optimisation) stops
  changing by more than set limits.
* **Correlation energy**: the part of the energy Hartree–Fock misses because each electron feels only
  the average of the others, not their instantaneous positions.
* **Density-functional theory (DFT)**: quantum chemistry that computes the energy from the electron
  density, with an approximate exchange–correlation functional.
* **Dihedral angle**: for four atoms A–B–C–D in a row, the angle between the planes ABC and BCD; turning
  about the B–C bond changes it.
* **Dipole moment**: the separation of positive and negative charge in a molecule, in debye.
* **Dispersion**: the weak attraction between all atoms and molecules (London forces), which most
  functionals miss and the D3 correction adds.
* **Effective core potential (ECP)**: a potential that replaces the inner electrons of a heavy atom,
  making calculations cheaper and including the main relativistic effects.
* **Electron domain**: a bond or lone pair around an atom; in VSEPR theory the domains keep as far apart
  as possible.
* **Electrostatic potential (ESP)**: the energy a unit positive charge would have at each point near a
  molecule; negative where the molecule is electron-rich.
* **Force field**: a set of simple energy terms (springs, torsions, van der Waals and charges) with
  fitted parameters, fast enough for building and dynamics.
* **Frozen core**: leaving the inner electrons out of the correlation treatment (MP2, coupled cluster),
  as Gaussian does by default.
* **Functional**: in DFT, the formula that gives the exchange–correlation energy from the density;
  B3LYP and PBE0 are functionals.
* **Gibbs free energy (G)**: H − TS; differences in G decide equilibria and reaction directions at
  constant temperature and pressure.
* **Hartree (Eh)**: the atomic unit of energy, 627.509 kcal/mol or 27.211 eV.
* **Hessian**: the matrix of second derivatives of the energy with respect to the atoms' coordinates,
  the curvature of the potential energy surface; it gives the vibrational frequencies.
* **HOMO and LUMO**: the highest occupied and lowest unoccupied molecular orbitals.
* **Hybridisation**: the mixing of an atom's s and p orbitals (sp, sp², sp³) that matches the geometry
  of its bonds: linear, trigonal or tetrahedral.
* **Imaginary frequency**: a vibration along which the energy goes down, printed as a negative
  frequency; a minimum has none and a transition state exactly one.
* **Implicit hydrogen**: a hydrogen counted on its heavy atom instead of drawn as an atom of its own.
* **Integration grid**: the points around each atom at which DFT evaluates the exchange–correlation
  energy numerically; Gaussian 16's default is UltraFine, (99, 590).
* **IRC (intrinsic reaction coordinate)**: the steepest-descent path from a transition state down to the
  minima on either side.
* **Isosurface and isovalue**: a surface on which a quantity (an orbital, the density) has one chosen
  value, the isovalue.
* **Level of theory**: the method and basis set of a calculation, written method/basis, for example
  B3LYP/6-31G(d).
* **Multiplicity**: 2S + 1 for total spin S: 1 (singlet) when all electrons are paired, 2 (doublet) for
  one unpaired electron, 3 (triplet) for two parallel ones.
* **Normal mode**: a pattern of motion in which all atoms vibrate at one frequency.
* **Oscillator strength**: how strongly an electronic transition absorbs light, from 0 upwards.
* **Point group**: the set of symmetry operations that leave a molecule looking the same, such as C₂ᵥ
  for water and T<sub>d</sub> for methane.
* **Potential energy surface**: the energy as a function of the positions of the nuclei; minima are
  stable structures and saddle points transition states.
* **Relaxed scan**: a series of optimisations in which one coordinate is held at a sequence of values
  and all others are optimised.
* **SCF (self-consistent field)**: the iterative solution of Hartree–Fock or Kohn–Sham equations, in
  which the orbitals and the field they create are made consistent with each other.
* **Semi-empirical method**: quantum chemistry with most integrals replaced by fitted parameters
  (GFN2-xTB, PM7), much faster than DFT.
* **Single point**: a calculation at a fixed geometry, without optimisation.
* **SMILES**: a line of text that describes a molecule's atoms, bonds, charges and stereochemistry, such
  as CCO for ethanol.
* **Solvation model**: a way of including a solvent's effect, here a polarisable continuum around the
  molecule (PCM, C-PCM, SMD).
* **Spin contamination**: in an unrestricted calculation, the mixing in of other spin states, seen as
  ⟨S²⟩ differing from S(S + 1).
* **Transition state**: the highest point on the lowest path between two minima, a first-order saddle
  point of the potential energy surface.
* **Valence**: the number of bonds an atom forms, four for carbon, three for nitrogen and so on,
  changed by its charge.
* **VSEPR**: valence-shell electron-pair repulsion, the model that predicts the arrangement of bonds and
  lone pairs around an atom from their number.
* **Zero-point energy (ZPE)**: the vibrational energy a molecule keeps even at absolute zero, half of
  hν summed over its normal modes.

## References

* P. Pyykkö and M. Atsumi, Chem. Eur. J. 15, 186 (2009); 15, 12770 (2009) (covalent radii).
* S. Riniker and G. A. Landrum, J. Chem. Inf. Model. 55, 2562 (2015) (ETKDG).
* T. A. Halgren, J. Comput. Chem. 17, 490 (1996) (MMFF94); A. K. Rappé et al., J. Am. Chem. Soc. 114,
  10024 (1992) (UFF); S. Spicher and S. Grimme, Angew. Chem. Int. Ed. 59, 15665 (2020) (GFN-FF).
* C. Bannwarth, S. Ehlert and S. Grimme, J. Chem. Theory Comput. 15, 1652 (2019) (GFN2-xTB);
  J. J. P. Stewart, J. Mol. Model. 19, 1 (2013) (PM7).
* A. Szabo and N. S. Ostlund, *Modern Quantum Chemistry* (Dover, 1996); F. Jensen, *Introduction to
  Computational Chemistry*, 3rd ed. (Wiley, 2017).
* J. P. Perdew and K. Schmidt, AIP Conf. Proc. 577, 1 (2001) ("Jacob's ladder"); S. Grimme et al.,
  J. Chem. Phys. 132, 154104 (2010) (D3).
* L.-P. Wang and C. Song, J. Chem. Phys. 144, 214108 (2016) (geomeTRIC).
* J. W. Ochterski, "Thermochemistry in Gaussian", Gaussian, Inc. (2000); S. Grimme, Chem. Eur. J. 18,
  9955 (2012) (quasi-RRHO).
* K. Wolinski, J. F. Hinton and P. Pulay, J. Am. Chem. Soc. 112, 8251 (1990) (GIAO).
* J. Tomasi, B. Mennucci and R. Cammi, Chem. Rev. 105, 2999 (2005) (continuum solvation);
  A. V. Marenich, C. J. Cramer and D. G. Truhlar, J. Phys. Chem. B 113, 6378 (2009) (SMD).
* B. Leimkuhler and C. Matthews, Appl. Math. Res. Express 2013, 34 (Langevin integration);
  P. Eastman et al., PLoS Comput. Biol. 13, e1005659 (2017) (OpenMM).
* O. Trott and A. J. Olson, J. Comput. Chem. 31, 455 (2010); J. Eberhardt et al., J. Chem. Inf. Model.
  61, 3891 (2021) (AutoDock Vina).
* C. A. Lipinski et al., Adv. Drug Deliv. Rev. 23, 3 (1997); D. F. Veber et al., J. Med. Chem. 45, 2615
  (2002); G. R. Bickerton et al., Nat. Chem. 4, 90 (2012); S. A. Wildman and G. M. Crippen, J. Chem. Inf.
  Comput. Sci. 39, 868 (1999); P. Ertl, B. Rohde and P. Selzer, J. Med. Chem. 43, 3714 (2000).
* Q. Sun et al., J. Chem. Phys. 153, 024109 (2020) (PySCF).
