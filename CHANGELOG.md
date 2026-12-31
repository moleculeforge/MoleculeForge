# Changes

What changed in each version of MoleculeForge, newest first. A release's notes on GitHub repeat the
entry for its version (`scripts/release_assets.py`).

## 2.0.0

### New

* **Quantum workspace** (**Quantum**, Ctrl+5): Gaussian-style calculations on the molecule you are
  building. Hartree–Fock, 35 density functionals, MP2, CISD, CCSD and CCSD(T); energies,
  optimisations, transition states, reaction paths (IRC) and relaxed scans; frequencies with IR and
  Raman intensities, thermochemistry, NMR shielding and shifts, UV-Vis spectra (TD-DFT),
  polarisabilities, atomic charges, orbitals and electrostatic-potential surfaces. Every setting
  follows Gaussian 16's defaults: on 41 reference calculations with the same method and basis set,
  the energies agree with Gaussian 16's to within 1 × 10⁻⁵ hartree (largest difference
  8.4 × 10⁻⁶), and vibrational frequencies at the same structure to about 1 cm⁻¹ (see the validation
  report). A calculation can be saved as a Gaussian input file, and Gaussian output files can be opened.
* **A 3D-first builder.** The canvas opens in 3D: click to place and grow atoms with VSEPR
  geometry, attach rings, groups and biomolecular fragments from the build palette, type exact
  distances, angles and dihedrals, and move atoms with one undoable drag. **Symmetry** finds the
  point group and makes a structure exactly symmetric. The 2D sketch is still there and follows
  every 3D edit. The first-run guide now builds water in 3D, and is shown once to anyone updating
  from 1.0.
* **The manual** (F1 or Ctrl+6, and a help button on each screen): the user guide, how
  MoleculeForge and its science work, the quantum-chemistry reference, the validation report and the
  architecture, with equations and search.
* **12 languages:** Bahasa Indonesia, Deutsch, English, Español, Français, Português (Brasil),
  Tiếng Việt, Русский, ไทย, 日本語, 简体中文 and 한국어, with each language's number formats,
  plural forms and line breaking. PDF reports print every one of them, with their fonts embedded,
  and the assistant answers in the language you choose.

### Improved

* Every engine's results, warnings, progress details and error messages appear in your language.
* Frequencies computed at a geometry that is not a stationary point are flagged.
* DFT and the Quantum workspace are in the Windows installers too.
* Animations follow the system's reduced-motion setting.
* Long names of fragments in the build palette go on in the next line, between the parts they are made of,
  instead of being cut short ("Cyclopr…"), and long element names in the periodic table are written smaller.

### Fixed

* **A *trans* double bond drawn by hand could be built *cis*, and the reverse.** Once a molecule had its 3D shape, a new
  atom went where there was room in space, not to the side on which it was drawn, and the sketch went on showing the
  drawing: the properties, the name and the files were the other isomer's. The structure is now the isomer you draw, in
  rings as well. Moving atoms across a double bond in the sketch turns the structure over, and a double bond turned in 3D is
  turned in the sketch. **If you drew molecules with such double bonds in 1.0, open them and check that they are the isomers
  you meant: the sketch now shows the one the structure has.** (This dates from 1.0.0.)
* The web edition's force-field minimisation often returned the input geometry; it now converges
  on any drawing.
* The assistant declined some ordinary questions ("What makes sarin so toxic?", bomb calorimeters,
  castor oil) and misread numbers such as "3,657" when checking them against the tools' results.
* The assistant could give another structure's values as the open molecule's, when the model ran a
  tool on a SMILES of its own (once ethane's, for ethanol). It now checks which structure each tool
  computed, and has the model correct such an answer. The other way round, it gave the open
  molecule's values as those of another substance (aspirin's mass as caffeine's), above all when the
  name was not in English, or computed a structure it had made up: of 92 common substances the two
  bundled language models write the right structure of three and of one. It now computes only the open
  molecule, a structure or formula that you type, and the substances of the library, whose English names
  the model finds for names in other languages ("medium" confidence at most). For any other substance it
  says that the library does not have it, and how to give it the structure.
* The check that every number in an answer has a source did not read a number written straight after a
  letter, which happens in Thai and is the rule in Chinese and Japanese. It also took any number within 1 %
  of any value from the tools or the notes, so that "140.23 g/mol" passed for a surface of 140 Å². A number
  now has to be its source's value, rounded, and with its source's unit (once kilograms per mole for grams).
* The assistant understands questions for a mass in everyday words ("How heavy is nicotine?") in all 12
  languages, and says whose values it gives when a question names no substance.
* The assistant answers questions about a quantity of the open molecule (its mass, logP, pKa, dipole
  moment, orbital energies, IR bands, heat of formation, bond lengths …) in all 12 languages. Asked in
  another language than English, it often replied that no structure was given, computed something
  else, or switched to English, above all with the smaller language model of the Windows version. The
  app now runs the right tool itself before the model writes.
* When a number in the assistant's answer came from no tool, the app told the model to call one, but
  the model could go on without: it repeated its number and wrote for up to five minutes. It now has
  to call a tool, text that repeats itself or never ends is cut off, a tool call written as plain
  text is run instead of being shown, and a number from a reference note about another substance
  (water's dipole moment, for aspirin) no longer passes for the open molecule's.
* After a few long answers (four in Thai or Japanese), a question that needed more than one calculation
  no longer fitted into the language model's memory and ended in an error. The oldest questions and
  answers are now left out. A tool call that the model garbled no longer ends in an error either.
* Values and formulas that the assistant writes in LaTeX are drawn as equations instead of being
  shown as code.
* The assistant works out a molar mass and percentages by mass from a formula ("What is the molar mass of
  CuSO4·5H2O?") with a tool; before, the language model did the sum itself.
* **The periodic table's data** were compared with independent sources, value by value, and corrected: 53
  electron affinities (neodymium 184.9 kJ/mol instead of 9.4, and one for helium, which binds no electron),
  heats of fusion and vaporisation (potassium's three values were exchanged, cadmium had mercury's),
  thermal conductivities (carbon 1.59 instead of 140 W/(m·K)), 23 densities, melting and boiling points
  that were missing, crystal structures (carbon was given as diamond), oxidation states that were missing
  (copper +1, chromium +2), 95 misspelt or wrong discoverers and 19 years, 15 atomic weights that IUPAC has
  revised since, and isotopes (84 nuclides whose half-life nobody has measured, such as lithium-12, were called
  stable). Values that are calculated are marked as predictions.
* The element card wrote units, half-lives and decay modes in English in every language, and numbers without
  the language's decimal mark. It now names the source of every value.
* Molar masses used atomic weights that IUPAC has since revised (selenium 78.96 instead of 78.971): sulfuric
  acid is 98.072 g/mol, not 98.079.
* Simulate keeps its results so that a repeated calculation is served at once, but it found them again by a name
  that all shapes of a molecule share: gauche butane, simulated after anti butane, got the anti form's
  energies and geometry, and an amino acid those of its zwitterion. It now compares the structures themselves.
* The library took the shapes, tautomers and charge states of a molecule for one entry for the same reason: an
  exported collection came back with one of them, and saving a zwitterion beside its amino acid was refused as
  already saved. And of entries of one molecule saved within the same second, each replaced the one before. All of
  them are now kept, also the isomers of a metal complex. (This dates from 1.0.0.)
* A molecular dynamics run with the same seed took another course every time, as the processor's cores add up
  the forces in changing order. Runs of up to 100 atoms (300 without a usable graphics card) now repeat to the
  last digit, and take up to three times less time. (This dates from 1.0.0.)
* PDF repair reports printed the angle sign (∠) of each bond-angle row as an empty box.
* A molecule's name, which can come from any file, reached the assistant as if it were the app's
  own instructions, and the check that declines requests to make hazardous substances did not read
  it. The assistant now treats a name as data, and the check reads it.
* A quantum calculation, or the DFT step of a geometry repair, kept running after the app was
  closed, on every core, until it finished. Closing the app now ends it, and one whose compute
  engine was killed or crashed ends by itself.
* If the compute engine was killed or crashed, the assistant's model server kept its model in
  memory until the computer restarted. The app now stops it the next time it starts.
* After an undo or redo, the sketch and the inspector showed the hydrogens and problems of the
  structure before it until the next edit: undoing a charge put on ammonia, for example, drew its
  nitrogen without hydrogens.
* A check that finished after an undo, a new document or an opened file was applied to that
  structure: an undone correction could come back, and the previous molecule could reappear in a new
  document.
* Adding hydrogens, saving to the library and a repair could overwrite what changed while they ran:
  edits made meanwhile, or a file opened during a repair.
* Leaving the Simulate view during a job left the job running unseen, with no way to cancel it, and
  threw its result away. The job now keeps running, the view shows its progress and its Cancel button
  when you come back, and results are shown for the structure they were computed for.
* Undoing a rename did not bring the old name back.
* Starting a new molecule, or opening a file, a library molecule or a calculation's structure,
  replaced the molecule on the canvas and erased its undo history, with no way to get it back. Each is
  now one undoable step, and the notice that reports it has an Undo button that brings the molecule
  back. (Opening a file without a 2D drawing also added a separate "Clean up layout" step; the drawing
  is now part of the opening.)
* Closing the app, reloading the web trial, or Android ending the app in the background lost the
  molecule on the canvas. It is now kept on the device and opens again at the next start, its unsaved
  changes still marked. Where a screen that shows the molecule hits an error, its panel also offers
  New molecule, so that a molecule it cannot show is not opened again at every start.
* Keyboard shortcuts did nothing on keyboards that type another script (Russian, Thai, Korean, Greek,
  Arabic, Hebrew and others), because Ctrl+Z, Ctrl+K and the one-letter tools read the character
  typed. On French and Czech keyboards the number keys, which type é, & or ě without Shift, chose no
  bond order or screen. Shortcuts now follow the letter on the key where the keyboard types Latin
  letters and the key's place where it types another script, as the operating systems do, and
  characters typed with AltGr are never taken for shortcuts.
* With Japanese, Chinese, Korean or Vietnamese input, the Enter that chooses a conversion sent the
  question to the assistant before it was finished, renamed the molecule before the name was typed,
  or opened a search result in the manual or the periodic table; the Escape that drops a conversion
  closed the command palette, emptied the manual's search or cancelled a rename. These keys are now
  left to the input method.
* The undo history had no limit, so a long session of edits and relaxations on a large structure
  could hold hundreds of megabytes of memory. It now keeps the most recent steps within about
  100 MB, which is about thirty openings of a 20,000-atom structure, and the latest step can always
  be undone.
* Number fields were the browser's own, which reads numbers in the system's format: on an English
  system the Windows app dropped a typed decimal comma, so "1,5" became 15, which a pressure or a
  scan distance accepts. An emptied field showed 0, and an emptied dynamics setting ran with it and
  failed with "Invalid params" in English; typing over a selected number could put the old number
  back at the first key (selecting 1 and typing 0.98 gave 1.98). Number fields now write numbers with
  the interface language's decimal mark and take a comma or a point in every language; text such as
  1,000, which could be 1 or 1000, is not guessed at where the field takes both. A number outside the
  field's range is marked, the last allowed one stays in use and is shown again when the field is
  left, and the arrow keys step the number.
* In Spanish, French, German, Brazilian Portuguese, Russian, Vietnamese and Indonesian, problem and
  fix messages and the repair report (Markdown and PDF, desktop and web) wrote decimals with a point
  next to text in those languages. They now use the language's decimal mark ("2,5 Å"), and the
  assistant's list of numbers that did not come from a tool is separated with semicolons where the
  decimal mark is a comma.
* The builder's value field (set a distance, angle or dihedral) refused the minus sign (−) and the
  full-width digits that Japanese and Chinese input methods type, and phones showed a number pad
  without a minus sign for a dihedral.
* Opening a molecule, or importing a library file or a quantum output file, showed nothing at all
  when the file could not be read, and so did exporting the library or a simulation result when
  the export failed; the web edition also ignored a file over 64 MB without a word. Each now says
  what went wrong.
* Some messages stayed in English in every language: an engine that did not answer in time, did
  not start or stopped; a molecule no longer in the library, a built-in molecule that cannot be
  deleted and an unknown element; and the desktop app's own errors for a file that is too large,
  cannot be read or written or is not text, an export that is too large and a model file that
  cannot be read or is not a GGUF model. They are now in the interface language. A message the app
  has no translation for starts with a sentence in the interface language and gives the original
  English in brackets.
* The screen shown when MoleculeForge cannot start and the notice shown when the web edition is
  opened inside another site's page were in English; they now use the saved language or, before
  one is saved, the browser's. The file types named in open and save dialogs ("Molecule files",
  "GGUF language model") are translated too, and the English technical detail on the start-up and
  crash screens is marked as English, so screen readers pronounce it as English.
* A library file damaged by a crash or a failing disk made every library request fail, and some
  damage listed no saved molecules at all, without a word. The desktop app now checks the library
  when it opens it: a damaged one is set aside, never deleted, and a new library is started with the
  built-in molecules and the saved molecules and favourites that can still be read from it, and the
  library says where the damaged file is kept.
* A damaged results cache made every property calculation fail, and a cache that could not be
  written (a full disk) threw away a calculation that had finished. The cache now only saves time: a
  damaged one is replaced, and one that cannot be used is passed by.
* The library showed an empty list, without a word, when it could not be read, and a favourite that
  could not be changed did nothing; both now say so, the first with a way to try again. A molecule
  without a drawing no longer shows a loading placeholder for ever, and an earlier search's results
  no longer replace a later one's. The docking view's list of library molecules and copying a log
  also say when they fail.
* In the web edition, a browser that refuses to store data (site data blocked in its settings) kept
  saved molecules only until the tab was closed, after saying they were saved. A notice now says so,
  at the top of the page and in the library, with how to keep a copy; and one damaged entry in the
  browser's storage no longer stops the whole library from being listed.
* French messages new in this version had ordinary spaces before colons and semicolons, so a line
  could begin with the punctuation; the i18n check now refuses them. A Russian message used another
  word for the compute engine, and one a wrong preposition.
* A file whose title is longer than 256 characters could not be opened; the name is now shortened.
* A molecule's name could add links, images or HTML to an exported Markdown report.
* The desktop library's JSON import did not check the molecules it read.
* In the light theme, the shortcut label on the Repair button, warning notes and warning badges
  (not converged, predicted element, low confidence) had less contrast than small text needs. They
  now meet WCAG AA, and so does every status colour on every background it is used on.
* The third-party notices left out the libraries built into the Python packages (libcint, libxc,
  OpenBLAS, HDF5, Boost, HarfBuzz and others) and into the Python interpreter (OpenSSL, SQLite,
  zlib, libffi, Expat and others). They are listed now, with their licence texts.
* A structure could be built and changed only with a mouse, a pen or touch: the keyboard reached
  every Build tool but neither the 2D sketch nor the 3D view, so a keyboard or screen-reader user
  could open molecules but not build one, nor turn the 3D view. The inspector now has a **SMILES**
  field that shows the open structure's SMILES and, on Enter, builds the one typed in its place, as
  one step that Undo takes back. The 3D view takes the keyboard focus: the arrow keys turn it, plus
  and minus zoom, and 0 fits it to the view. A screen reader is told the 2D drawing's formula and
  number of atoms instead of "2D structure editor", and Shift+B puts the focus in the build
  palette's search box, and back on the palette button when it closes from inside.
* In Windows high contrast and the other forced-colour modes, the selected tool, element, screen and
  option looked like the others, switches lost their thumb and progress bars their fill, inputs and
  cards their edges, and structures drawn in the theme's ink vanished on a background of the same
  shade. Selections now use the system's selection colours, switches, progress bars and edges are
  outlined, and structures, fragments and labels are drawn in the system's text colour.
* **Back**, the key or edge swipe of a phone or a browser's button, left the app from anywhere, even with a dialog or an
  element's details open, and on Android that closed it. It now closes what is open, then returns to Build, and leaves only
  from there. (This dates from 1.0.0.)
* Menus, notices, library cards and other panels stood without the thin line along their edge, and the search fields of the
  library and the periodic table were narrower than meant. In Thai, tone marks and the vowels below a line were cut off in the
  molecule's name, element names and the build palette. On a touch screen, a button kept the colours of being pointed at
  after a tap. (This dates from 1.0.0.)
* On a phone, or in a window narrower than 768 px (a laptop at 200% zoom), the Elements, Library and
  Quantum screens grew past the window instead of scrolling inside it: the tab bar, Quantum's Run
  button and the lower rows of the periodic table could not be reached, and on the Library the
  header was moved out of sight. Each screen now scrolls within the window. (This dates from 1.0.0.)
* With larger text spacing (WCAG 1.4.12), library cards cut off long names and long words; names now
  wrap, up to three lines, and show in full when pointed at.
* The desktop app could not be zoomed: Ctrl + and Ctrl − did nothing. They now zoom the whole
  interface (Ctrl 0 goes back to 100%), and so does Ctrl with the mouse wheel, except over the 2D
  drawing and the 3D view, where the wheel and a touchpad pinch zoom the structure. (This dates from
  1.0.0.)
* Atoms labelled with an isotope (deuterium, carbon-13: `[2H]` in SMILES, an isotope line in a MOL file)
  were weighed as the common isotope, so heavy water had exactly water's frequencies and zero-point
  energy, in the Quantum workspace and in Simulate. They now have their isotope's mass in the
  frequencies, reduced masses, IR and Raman intensities, reaction paths and thermochemistry, whose point
  group counts different isotopes as different atoms (HDO is Cs, with rotational symmetry number 1).
  Simulate redoes GFN2-xTB's vibrational analysis with those masses and leaves out the IR intensities,
  which xtb gives nothing to recompute, with a note saying so. The Gaussian input writes such an atom as
  `H(Iso=2)`, an output read back keeps the labels, and a label that is no real isotope (oxygen-99) is
  refused, naming the atom. (The Simulate part dates from 1.0.0.)
* A reaction path (IRC) in one direction, forward or backward, always failed with "the reaction path could
  not be followed from this structure": the path went to a file that was never read. Every path also had
  one point more each way than asked for, and steps of 0.1·√μ amu^½·bohr (μ the reduced mass of the
  imaginary mode) where Gaussian's are 0.1. Its reaction coordinate counted the drift and turn of
  geomeTRIC's frames as progress along the path (80% too long for ammonia's inversion), and the molecule
  wandered as the path played. A backward path now runs to the transition state with a negative reaction
  coordinate, as Gaussian's does. A path started from a structure that is not a transition state (no
  imaginary frequency, or more than one) was reported as an internal error with a traceback; it now says
  that the structure should be a transition state, in the interface's language.
* The Gaussian input of a backward reaction path said `IRC=(…,Backward)`, which Gaussian does not
  accept; it now says `Reverse`.
* Reaction paths and transition-state normal modes were weighted with standard atomic weights (H
  1.007975, Cl 35.4515) where Gaussian uses the most abundant isotope's mass (Cl 34.968853); they now
  use the workspace's masses.
* Gaussian inputs the Quantum workspace wrote that Gaussian would not run as asked: CCSD(T) with every
  electron correlated as `CCSD(T)(Full)` (now `CCSD(T,Full)`); Tamm–Dancoff excited states of
  Hartree–Fock as `TDA` (now `CIS`); several charge fits in one job step, where Gaussian fits one (each
  is now a step of its own); a scan or reaction path with frequencies, NMR, excited states or charges,
  which the workspace never computed along a path (the set-up now says so, and offers them only for
  jobs that compute them); a scan that would have started from the structure's value rather than the
  scan's first value; and, for the 149 solvents Gaussian has no keyword for, a line no keyword of
  Gaussian's (`stoichiometry=Generic`) and SMD descriptors each taken from the next column of the
  solvent table, so the hydrogen-bond acidity was a refractive index and the aromaticity the dielectric
  constant. The workspace's own calculations were right.
* The wavefunction stability check, on by default, was skipped in optimisations, transition-state
  searches, scans and reaction paths: they ran on whatever solution the SCF found first, even an
  unstable one (an optimisation of stretched H₂ with an unrestricted reference stayed on a solution
  0.14 hartree too high). The starting structure is now tested before every job, the job continues
  from the stable solution, and the results say when an instability was followed and by how much. A
  Gaussian input written with the check on tests stability first too (`Stable=(Opt,Int)`, then the job
  with `Guess=Read`).
* Output files read back (**Read output…**) now show what the file states. Checked against real Gaussian 16
  outputs, a CCSD(T) job showed the MP4(SDQ) energy it printed on the way, a formatted checkpoint its
  Hartree–Fock energy (33 kcal/mol from its CCSD(T) one), a double hybrid its SCF part, and the level of
  every DFT job read "B/3/L/Y/P"; an output of several job steps, as every input the workspace exports
  writes, was read as one optimisation of all the steps' structures at the level of the charge step after
  them. The level and energy now come from the step that computed them, as Gaussian names and prints them
  (composite methods' 0 K energies too), optimisation profiles are at the method's own level, a relaxed scan
  is a scan, and ESP charges with their fit, NMR shieldings, the polarisability and Gaussian's
  thermochemistry are read too. A file that ended before the program finished says so. Psi4's and Q-Chem's
  CCSD(T) energies were read as their MP2 too. Formatted checkpoints (`.fchk`) and Psi4's `output.dat` can be
  chosen in the dialog.
* The thermochemistry table (E, Cv, S) showed kJ/mol and J/(mol K) under Gaussian's kcal/mol and
  cal/(mol K) labels, 4.184 times too large; it now shows Gaussian's units, and against a real Gaussian 16
  frequency job the workspace's thermochemistry gives every value Gaussian printed to the last digit.
* The correlation energy's label stayed English in every language; it now names the method in the
  reader's language.
* A library exported as JSON and imported again lost each molecule's 2D drawing and tags, which the export
  wrote, and its favourite mark, which it did not; exported as SDF it lost the family each molecule was filed
  under. All of them now come back.
* The repair's lists of changed dihedrals (and some bonds) named atoms by the wrong element when a row was read
  from its other end: ethanol's O3–C2–C1–H6 read H3–C2–C1–O6, in the repair dialog and in the exported report.
* Exporting a molecule with isotope labels as XYZ or PDB, which have no place for them, now says the file has
  each element's most abundant isotope.
* In the 3D builder, atoms more than about 1 Å from where the first structure had been drawn could not be
  clicked. Bonds stood still while a vibration played, the rings around chosen atoms kept their size after a
  change of style, the pulse that marks a problem never stopped, and a lost graphics context left the view
  blank. Space-filling atoms now have their own element's radius; all but ten elements had the same one.
* Without a graphics processor the 3D view draws about twice as fast from 100 atoms up, with simpler atoms and
  bonds.
* Charts left out part of the results: IR and Raman spectra ended at 4000 cm⁻¹, below the stretch of H₂ and HF,
  and UV-Vis at 80 and 1000 nm. The energy profile of a scan had only zeros on its axis, narrow lines lost part
  of their height, the Raman and NMR axes read too low by π times the line width, imaginary modes were missing
  from Simulate's table, and some numbers ignored the interface's language.
* For a radical, only the α electrons' HOMO, LUMO and gap were shown, and Simulate's level diagram drew them as
  pairs. α and β are now shown apart. Levels of the same energy no longer lie over one another, and the singly
  occupied orbitals of an imported ROHF output are no longer shown as doubly occupied.
* The surfaces of diffuse orbitals were cut flat at the edge of the grid, which now grows until the orbital fits,
  and the colour bar of the electrostatic potential did not match the colours on the surface.
* A radical in a MOL or SDF file was computed as a closed-shell molecule, or "corrected" with a hydrogen on
  opening. Radicals now keep their unpaired electrons in every file format that can hold them, and the web
  edition opens them, as well as H, H₂ and H⁺, which it refused.
* An XYZ file, which has no bonds, could open as another molecule without a word, an ion could fail to open, and
  a wrong charge could occupy the engine for hours. The bonds and charges are now worked out molecule by
  molecule and metal by metal: a salt is neutral, its ions apart, and a complex gets the charge that leaves its metal
  with a usual oxidation number. The charge can be written on the file's second line (`charge=-1`), as exports now do.
* XYZ files as many programs write them could not be opened: numbers like 1.0E-05 or Fortran's 1.0D-05, columns of
  charges or forces behind the coordinates (extended XYZ), atomic numbers, labels or small letters for the elements, D
  for deuterium, and files of several structures, which the app itself writes for a library. Decimal commas were read
  as other positions without a word. All of these are read now. (This dates from 1.0.0.)
* Some MOL and SDF files could not be opened: those with an empty title line in the web edition (1.0.x's too),
  those that end with a blank line in the desktop app. Old Macintosh line ends, a header with a line too few or
  too many, and the bond types for coordinate and "any" bonds are read now as well.
* Checking a molecule returned its SMILES and InChIKey without the stereochemistry, and an exported SDF file named
  the molecule as it was opened, not as it had been edited since. An edited library molecule kept its old family.
* The 2D sketch showed every *cis* double bond as *trans*, so that maleic acid looked like fumaric acid, on the
  canvas, in the library and in PDF reports, and *trans* double bonds in rings of eight and nine atoms as *cis*. Some
  rings had none of the wedges that tell their isomers apart (1,3,5-cyclohexanetriol). The web edition left the
  wedges out of many other drawings, and drew a structure with an impossible atom as a straight line. (The first dates
  from 1.0.0.)
* A few stereoisomers changed on opening: *trans*-cyclooctene became *cis* in the web edition and
  *trans*-bicyclo[4.1.0]heptane *cis* in the desktop app; flat drawings of cisplatin and transplatin opened as each
  other; ring phosphines and arsines lost their labels in the web edition; and an isomer that cannot exist was
  swapped for one that can. Both editions now keep each of about 800 stereoisomers tested, and refuse an impossible
  one with that as the reason. A force field that turns an isomer over (*cis* azo compounds became *trans*) is
  reported, and the isomer kept.
* *cis* double bonds between large groups could open *trans*: *cis*-1,1′-azoadamantane and *cis*-di-*tert*-butylsilene
  in both editions, *cis*-di-*tert*-butyldiazene and -diphosphene in the web edition, which refused the corresponding
  disilene. Both now build the isomer that is stated. (This dates from 1.0.0.)
* A double bond drawn with both groups of one end on the same side, as in cages and crowded sketches, could be read as
  its other isomer, depending on the order of the atoms in the file. (This dates from 1.0.0.)
* A metal complex typed with its arrangement, such as Λ- or Δ-[Co(en)₃]³⁺, opened in the desktop app as either mirror
  image, whatever its label said, and in both editions a label for a see-saw, a T or a square pyramid was not followed.
  What is built has the stated arrangement now. (This dates from 1.0.0.)
* The sketch hid all wedges of some molecules whose isomer is known, because atoms that are no stereocentres counted
  as centres left open: the bridgeheads of small cages (saxagliptin, rimantadine, tropane) and the phosphorus atoms
  of phosphates (ATP, NAD⁺, phospholipids). The web edition did not know the centres of the decalins or of inositol,
  and no sketch showed those of a molecule from an XYZ or PDB file. Both editions now follow one rule, and count by it
  too: ATP has 4 stereocentres, not 6, adamantane and cubane have none, not 4 and 8.
* A molecule had two SMILES, one as typed and another once it was saved and opened again: norbornane, amantadine,
  tropane, camphor and others with small cages, and phosphates. It has one now, wherever it comes from. One typed
  without its stereochemistry had an open SMILES beside the InChIKey of the isomer that was built (since 1.0.0); both
  name that isomer now.
* A metal complex had up to 23 SMILES, by the order of its atoms in the file it came from, so that the library could
  save it twice, and that of (CH₃)₂SeBr₂ and similar molecules changed with every calculation. For complexes of EDTA and
  its like the SMILES described the mirror image or an arrangement that cannot exist, and for two metals that share two
  ligands it left the arrangement out. Each has one SMILES now, which says how the structure is built and opens as the
  same one again. (Most of this dates from 1.0.0.)
* Repair, and every calculation on a sketch, gave the structure that they had built the sketch's SMILES, without its
  stereochemistry. (This dates from 1.0.0.)
* The InChI and InChIKey were read from the coordinates, and these say more than the structure does: at the
  bridgeheads of adamantane, amantadine, eucalyptol, cubane and other cages, which can only be one way, and at the
  double bonds of porphyrins and other large rings, whose key could change with the drawing. PubChem's have neither, so
  that a search by such a key found nothing. They now state what the SMILES states, and are PubChem's for all but 144
  of 71,330 molecules compared. (This dates from 1.0.0.)
* White phosphorus, P₄S₃, triaziridines, cyclic phosphanes and the sulfur ring S₇ counted as aromatic, because their
  lone pairs were counted as those of thiophene are. Their bonds are single now; the logP of pentaphenylcyclopentaphosphane
  is 8.6 instead of 12.7. (This dates from 1.0.0.)
* Ferrocene, Ni(cod)₂, Ru(bpy)₃ and other molecules whose ring holds a metal were drawn differently every time they were
  opened, because the layout started from a point chosen at random. Each is now drawn the same way every time. (1.0.0)
* The assistant's reference notes, which are in English, were looked up by the words of the question, so a question in
  Thai, Chinese, Japanese, Korean or Russian found none of them, and one in Spanish, German or Portuguese only by
  chance. It now knows what each note is about in all twelve languages. (1.0.0)
* The wedge at a selenium or arsenic atom with a double bond (a selenoxide's) was not read from a flat drawing.
* In the desktop app's sketch of small molecules (methane, ammonia, urea, cyclohexane) hydrogens lay on other atoms or
  pointed into the ring, and in either edition's of salts and of many molecules at once, the molecules lay on one
  another.
* A text or file with something that is no atom (an attachment point, an R group, the "any atom" or the list of
  elements of a search), or with a charge or a mass number that no atom has, ended in an internal error on the desktop
  or opened with an atom in its place. It is refused now, and the message names the atom.
* Separate molecules in one text or drawing, such as the ions of a salt or a drug and its hydrochloride, lay on top
  of each other in 3D. They are now set side by side, where their charges hold them. The web edition could not
  open many salts at all.
* Molecules opened from SMILES took a form by chance: about half of all saturated six-membered rings were
  twist-boats, hydrazine had its lone pairs opposed, chains were folded at random. Up to 40 forms are now compared
  and the lowest is kept, the same one every time. Fused rings drawn flat no longer relax into tangles, and
  helicenes, cages and fullerenes open in seconds instead of a minute or not at all.
* Molecules with unusual centres were built wrong: SF₄, XeF₄, PhICl₂, SO₃ (a pyramid), carbenes and vinyl radicals
  (straight), and most metal complexes, whose bonds were more than 0.1 Å off on average (now 0.03 Å, for 243 measured
  ones), whose ligands could lie in one another, and whose side-on rings (ferrocene) came out broken. Their
  shapes now follow VSEPR and the metal's d electrons, and the angles of chelate rings (EDTA, bipyridine) the ligand's
  own size. The web edition opens complexes too. The bonds of XeF₂, triiodide, PhI(OAc)₂ and others with ligands
  opposite each other were up to 0.3 Å too short, and NO₂, SO₂, ClO₂, NF₃ and OF₂ had angles 6 to 26° off.
* Square and octahedral metals in a ring of four atoms opened much like tetrahedra: the chloride-bridged dimers of
  platinum, palladium, rhodium and gold, carbonates, dithiocarbamates, xanthates. They have the shape and the angles of
  their crystal structures now, and the nitrogen and oxygen atoms beside such a ring lie in the ligand's plane.
* Ligands that hold a metal at two places and share out their double bonds (acetylacetonate, acetate, dithiocarbamate,
  tropolonate) had long and short bonds in turn, C–O 1.23 and 1.38 Å in copper(II) acetylacetonate. They are alike now
  (1.27 Å), and four carboxylates stand around two metals as the paddles of a wheel, as in copper(II) acetate.
  (This dates from 1.0.0.)
* An oxygen between two metals, or between a metal and a carbon or hydrogen, was bent to 105° and up to 0.5 Å too far
  from the metal: dichromate, manganese heptoxide, titanium isopropoxide. The lengths and angles are now those of crystal
  structures and of quantum chemistry (120 to 150°); a thiolate's sulfur has 105° instead of 91°, and the rings of
  dithiolates lie flat. (This dates from 1.0.0.)
* Small molecules of boron, silicon and metals that no force field covers opened in the wrong shape: metaboric acid
  (HO–B=O) bent, with bonds of 1.29 and 1.65 Å instead of 1.21 and 1.33, silicon disulfide bent, titanium dioxide straight
  and 0.4 Å too long, the oxides of chromium, molybdenum and vanadium up to 0.6 Å too long. And a molecule of two atoms has
  the length measured for it, where that of lithium fluoride was 1.81 instead of 1.56 Å. (This dates from 1.0.0.)
* The *tert*-butyl and isopropyl groups of silyl ethers (TBDMS, TIPS) sat up to 0.17 Å too far from their silicon.
  (This dates from 1.0.0.)
* Oxygen on chlorine, bromine, iodine and xenon was built too far away: 1.79 to 1.85 Å in chlorate (measured 1.49), 2.5 Å
  in bromate (1.65), 2.05 Å in iodate (1.81), up to 1.84 Å in perchloryl compounds and perchlorates bound to a metal
  (1.40 to 1.45). Perchloryl and chloryl fluoride, xenon tetroxide, perchlorylbenzene, iodine oxide pentafluoride and
  chlorine dioxide could not be opened at all written with double bonds, as databases have them. (This dates
  from 1.0.0.)
* Opening, minimising or repairing caffeine, 2-pyridone, coumarin, azulene and many others turned their aromatic bonds
  into alternating single and double ones (desktop, also in 1.0.x), and bonds in the rings of tropone, colchicine,
  porphyrins and benzisothiazole dioxides came out up to 0.17 Å too long. The desktop app now also gives azulene, the
  tropylium ion, porphyrins and phthalocyanine the even bonds they have; the web edition opened azulenes with two bonds
  that looked broken.
* The library's chlorine, ozone, nitrous oxide and sulfur hexafluoride have the bond lengths measured for them; the
  method the others are computed with is 0.03 Å off there.
* About one molecule in sixteen has a single bond for which MMFF94 has no length, and it could be up to 0.2 Å too long
  or too short: diynes, haloalkynes, N-nitroso compounds, sulfonylhydrazones, sulfathiazole, cyclopropyl heteroaromatics.
  These bonds now have the lengths measured or computed for them. On the desktop such molecules also opened 5 to 25
  times slower than they needed to.
* MMFF94 goes by the types of the two atoms of a bond, and took some bonds for others: the P=C of a Wittig reagent came
  out at 1.77 Å (measured 1.66), the triple bond of benzyne at 1.20 (1.26), C–S in the thiocyanate ion at 1.80 (1.64),
  S–S in dithionite at 2.08 (2.39), C=N in nitronate ions at 1.43 (1.33), and iodine on azetidine, oxetane or
  cyclobutane up to 2.8 Å from the ring (2.15).
  They have the right lengths now. (This dates from 1.0.0.)
* Azobenzene, aryl azides, N-aryl imines, nitrosamines, nitroguanidines, crowded nitroarenes and hydrazones opened with
  their groups turned too far out of the plane they share, azobenzene's rings by 60°, and methyl vinyl sulfide, alkyl
  nitrites and S-nitrosothiols in their less stable form: MMFF94 was not fitted for these bonds and holds them too loosely.
  They now turn as density-functional theory has it. Hydrazones were worst in the web edition, where a slip in OpenChemLib
  made a pyramid of their nitrogen. (This dates from 1.0.0.)
* Sulfur diimides (R–N=S=N–R) and N-sulfinylmethylamine could not be opened from SMILES. They open now, in their most stable
  form. (This dates from 1.0.0.)
* The carbanions of alkenes and aldehydes (vinyl and acyl anions) opened with a straight chain at the charged atom, which
  has an angle of 110 to 125°. Benzyne written c1ccccc#1 and the naphthalynes could not be opened. (This dates from 1.0.0.)
* With atoms in one place or all in one line, as in a file that has lost a column, Minimise, Properties, dynamics and
  live physics ended in an untranslated error, in an energy that is no number, or after minutes in GFN2-xTB, and the
  web edition could not check or save some of these structures. Calculations now build them anew. There, the report of
  Repair could not be shown for a molecule that is exactly straight, such as the thiocyanate ion. A structure whose
  hydrogens had lost their bonds could be torn apart by the hydrogens added to it, and was then called repaired.
* A flat sketch of CF₄, SF₆, PF₅ and the like stayed flat in Repair, Minimise, dynamics, docking and Properties,
  and one of a twisted molecule such as biphenyl stayed flat in Minimise; live physics and **Add hydrogens** did
  nothing for molecules no force field covers. All of them now get their depth.
* Minimise and Properties failed for Cl₂, Br₂, I₂, N₂, H₂ and F₂ at their normal length, and refused SF₆, XeF₄ and
  cisplatin, which GFN2-xTB now does. The web edition gave CO₂, N₂, SO₂ and other
  molecules with double bonds missing from MMFF94's table single-bond lengths (CO₂ 1.41 Å instead of 1.16).
  (The first dates from 1.0.0.)
* The UFF force field, used where MMFF94 has no parameters, turned the O–H groups of boronic acids out of their
  plane, puckered borazine, gave bonds of boron, silicon, phosphorus and heavier elements 0.05 to 0.15 Å off and
  angles beside heavy atoms' lone pairs 6° too narrow, and folded square and octahedral metals. It now has
  measured lengths and angles there, and is not used for metals whose shape it does not know.
* Molecular dynamics of any molecule outside MMFF94 (boron, selenium, arsenic, germanium, tin; also H₂ and HF)
  flew apart within a picosecond and was reported as a success. Such runs are now stable at the set temperature; a
  run whose time step is too long is stopped, with the reason, instead of ending in "not a number" results.
  (This dates from 1.0.0.)
* Repair refused every structure with atoms on top of each other, crashed for IF₅, called a structure resting on a
  saddle point "already optimal", and its check of bond lengths and angles marked correct ones (nitro groups,
  carboxylates, five-membered rings, H₂S, PF₅), in a third of 400 right structures (now in none of these), and was in
  English in every language.
* GFN2-xTB is wrong for some molecules, and Repair, Minimise and Properties took its word. Bonds to mercury,
  thallium and lead come out up to 0.27 Å too long (dimethylmercury 2.35 Å, measured 2.08),
  oxalic acid and similar molecules twisted, SeF₄ and SOF₄ in the wrong shape. Repair no longer uses such a
  geometry, Minimise and Properties say that it cannot be trusted, and flat oxalic acid is held flat. Water,
  ammonia and other small hydrides now get B3LYP/def2-TZVPD geometries, 0.007 Å off on average.
* **Amino acids drawn as zwitterions, and ammonium salts, were turned into other molecules** by Repair, Minimise and
  Properties, and nothing said so: GFN2-xTB has no solvent around the molecule, and a proton goes back to the anion.
  Repair returned glycine with an N–H bond of 1.8 Å, Properties gave the neutral molecule's dipole (6 D, for 13 D) and
  heat of formation. These molecules are now computed in water (ALPB model), the results say so, and a bond that breaks
  there too is named. (This dates from 1.0.0.)
* Properties had no GFN2-xTB values at all for a molecule whose electrons have no solution at the force field's geometry,
  such as potassium hydroxide, and gave the hydrogen atom and Na⁺ a HOMO–LUMO gap of 0 eV.
* Every GFN2-xTB calculation is 3 to 100 times faster and quantum-chemistry jobs up to 4 times (measured with four
  cores): the engines' threads and those of their maths library no longer wait for one another. Nor do they stall while
  something else keeps the processors busy: beside a quantum calculation, GFN2-xTB for glycine took up to 4 s and PM7
  for aspirin up to 5.6 s, for 0.2 and 0.8 s now.
* Carbenes, silylenes, germylenes, stannylenes and lead(II) halides were computed as triplets (PbCl₂ folded to 59°,
  measured 98°), molecular oxygen as a singlet (its entropy 9 J/(mol·K) too low), free atoms with too many
  unpaired electrons, and metal complexes with none at all, which made calculations on an iron(III) or copper(II)
  complex fail outright. How many electrons a structure leaves unpaired is now worked out from the structure
  itself — Hund's rule for a free atom, O₂, S₂, SO and NH as triplets, a carbene as the singlet it usually is, a
  metal's d electrons high or low spin by its ligands — and every method uses that one count. (This dates from
  1.0.0.)
* A PDB file from the Protein Data Bank opened as loose atoms wherever it listed any bonds of its own: 1ERE came
  in with 11,376 atoms and 138 bonds, its ligand saturated (benzene rings as cyclohexane), its ions with
  hydrogens on them. Such a file now opens with its residues, ligands, cofactors and metals properly bonded —
  checked against the Protein Data Bank's own definitions for 556 ligands of 138 entries — with one position per
  atom and the first of several models, the carbon monoxide or oxygen of a haem on its iron. (This dates from 1.0.0.)
  The metal fluorides that take a phosphate's place in the structures of enzymes, borate, tungstates and osmium
  hexaammine open as what they are, too.
* An XYZ or quantum-output file, which gives positions only, opened with single bonds everywhere: TNT, picric
  acid and every nitro compound as a polyradical, carbon disulfide with charges, chlorite without its charge,
  benzene from a file without hydrogens as a ring of triple bonds, aspirin saturated. Bond orders are now solved
  for as a Lewis structure, hydrogens or no hydrogens. A structure read from an output file opens in **Build**
  with the same bonds, so benzene no longer arrives with six unpaired electrons.
* The **Quantum** workspace started every molecule at charge 0 and multiplicity 1, and kept a charge set for one
  molecule when another was opened: sulfate was computed as neutral SO₄ without a word. Both now follow the
  structure until you set them yourself.
* Cyclopropenes, 1H-azirines and sterculic acid opened folded, with their substituents 60° out of the ring's
  plane and the ring's bonds 0.08 Å too short, because MMFF94 has no angle for an unsaturated three-membered
  ring. They are now flat, with bonds within 0.01 Å of the measured ones.
* Allenes, ketenimines, carbodiimides and butatrienes opened, relaxed and minimised in the wrong shape: the groups at
  the two ends of an allene are at right angles to each other and those of a butatriene lie in one plane, but the
  force fields have no term for that, so that 2,3-pentadiene came out twisted by 21° and 1,3-dichloroallene flat. Both
  editions have the term now, molecular dynamics too, and the 3D builder places the atoms accordingly. A double bond
  grown on an atom with neighbours also takes its 120° at once, not only after the next relaxation. (This dates from
  1.0.0.)
* Large structures. A protein of 11,000 atoms took 12 s to open and could hold the engine for minutes while its
  2D sketch was laid out; a structure of 19,000 atoms took 53 s. Opening is now 1 to 4 seconds, and a structure
  of more than 500 atoms is drawn as its 3D shape looks from its widest side. Haemoglobin's descriptors take 6 s
  in the web edition instead of 36. Structures the app cannot handle — more than 20,000 atoms, more than 1,000 to
  be built from a text without coordinates, an InChI for more than 1,024 atoms, a file with one atom per residue
  — are refused at once with the reason, instead of a raw error after 40 s, an empty file reported as saved, or
  all of the computer's memory. In the web edition large molecules open several times faster (a peptide of 30
  alanines in 12 s instead of 4 minutes), and a chain of more than about 550 atoms no longer overruns RDKit's
  internal stack, which could spoil every later result until the page was reloaded.
* The app stood still again and again after a structure of thousands of atoms had been opened, and with every movement
  of the pointer over its 2D sketch, which was drawn anew each time, atom by atom. Only what changes is drawn now.
* Pieces of crystals. A nanodiamond, a metal or oxide particle, a nanotube or a sheet of graphene could keep the
  engine busy for minutes or use up the computer's memory, and with it the engine. Those of a few hundred atoms now
  open in a second or two, a gold particle of 20,000 atoms in 13. A network of more joined rings than there is memory
  for (2,500 on the desktop, a diamond of 2,900 atoms; 1,000 in the web edition) is refused at once with the reason,
  and so is a file whose atoms lie on top of each other, with the two that are nearest. (This dates from 1.0.0.)
* The web edition built a molecule anew, and lost its coordinates, when it came from a MOL or SDF file that holds a 3D
  structure but does not say "3D" in its second line, as many programs' files do not. Whether a structure is flat is
  now read off its coordinates, as in the desktop app. (This dates from 1.0.0.)
* No force field has parameters for an unpaired electron, and nothing said so: Minimise gave a nitroxide's N–O
  1.44 Å where TEMPO's crystal structures have 1.285, a peroxyl radical's O–O 1.47 against 1.335 and chlorine
  dioxide's Cl–O 1.70 against 1.470. A radical on nitrogen, oxygen or a halogen is now minimised with GFN2-xTB,
  within about 0.03 Å of the measured lengths, and where the structure is too large for that, the result says
  that the force field's bonds at the radical are not to be trusted. (This dates from 1.0.0.)
* ClF₃, ClF₅, BrF₃, BrF₅, IF₇, KrF₂, Br₃⁻ and the iodides and chlorides of lead and bismuth such as PbI₆⁴⁻ could not be
  opened, because RDKit allows their atoms fewer bonds. The desktop app opens and builds them now. (This dates from
  1.0.0.)
* Half of about 150 halides, adducts and organometallic ions of the heavier main-group elements tested could not be
  opened from an XYZ file or got another charge, even where the file stated it: TeCl₄²⁻, SbCl₅²⁻, (CH₃)₂Tl⁺, the
  complexes of iodine monochloride with amines, carbon monoxide on boron or aluminium. They open as what they are now, and
  the shape built for them allows for their lone pairs. An exported XYZ file states the charge whenever an atom has one, so
  that a neutral adduct such as H₃N·BF₃ comes back as it was. A file for which no usual structure exists opens with a note
  instead of failing.
* Triplet oxygen as ChEBI writes it, `[O][O]`, opened with the bond of a peroxide (1.47 Å for 1.21), and isocyanides, carbon
  monoxide and nitrogen written with electrons left over (`CN=[C]`, `[C]=O`, `[N]=[N]`) with bonds up to 0.3 Å too long. They
  are read as what they are in both editions now. (This dates from 1.0.0.)
* Oxygen beside another molecule (O₂ with water, `O=O.O`) was counted as having no unpaired electrons, and so computed as a
  singlet. O₂, S₂ and SO keep their two unpaired electrons whatever stands beside them.
* The anions of alkenes and aldehydes, such as the vinyl anion of a Grignard reagent, opened straight, with 180° at the carbon
  that has about 110°: MMFF94 takes it for an alkyne's. (This dates from 1.0.0.)
* The bonds of a carbene to nitrogen, oxygen, sulfur or a halogen were as long as plain single ones: 1.46 Å in an
  N-heterocyclic carbene, which has 1.36 Å, and 1.38 Å in CF₂ (1.30 Å). The C=C of an alkylidene carbene was 1.54 Å (1.30 Å).
* InChIs of TeCl₄, SeCl₄, perchloryl fluoride, XeO₄ and Br₃⁻ were refused, and those of some other halides opened with another
  charge. (This dates from 1.0.0.)
* Radicals whose central atom has more than eight electrons around it, such as SF₃, SF₅ and PF₄, opened as tetrahedra or
  bipyramids. The odd electron now takes the place of a lone pair, as in the shapes B3LYP gives.
* Rings of three atoms with silicon, phosphorus or sulfur that has four neighbours opened torn or lopsided, with P–C bonds of
  2.27 and 1.73 Å in a phosphirane oxide where both are 1.80 Å, because MMFF94 has no angle for them either. They are whole
  now, and minimising a structure saved before closes its ring. (This dates from 1.0.0.)
* **GFN-FF, one of the methods of Simulate's Minimise, failed for every molecule** with "The GFN2-xTB calculation
  failed.": the app waited for a file that xtb does not write with this force field. It works now, for metal complexes
  and every element up to radon. (This dates from 1.0.0.)
* A few strained molecules, such as a cyclopropane that joins two more rings the hard way round, opened as another isomer
  than their text stated, and Minimise turned such an isomer into another without a word, because MMFF94's forces turn
  one of its atoms over. The text is now refused with that reason, and Minimise leaves the structure as it was and says why.
  (This dates from 1.0.0.) Where GFN2-xTB or dynamics at a high temperature turn a double bond or a stereocentre over, the
  result says so and has the name of the isomer it ended with.
* Docking into a receptor of more than one piece — any protein from a PDB file, with its water and ions — failed
  with a raw message from the typing library. The pieces are now typed one at a time, and the receptor's water
  is left out, with a note saying how many molecules.
* **The results of Minimise, Dynamics and Docking were headed and labelled with the program's internal names** in
  every language, English included: "Results · energy minimisation", and cards reading "averageRadiusOfGyration"
  or "bestAffinity" instead of "Average radius of gyration" and "Best binding affinity". Every value an engine
  returns now has a name in all twelve languages, and the heading names the job in the reader's language.
  (This dates from 1.0.0.)
* A result also followed the job chosen in the panel rather than the one that had produced it: after Properties,
  choosing another job showed its leftover values as cards (one of them as "[object Object]"), and after a
  minimisation, choosing Properties hid the minimisation's own values. The results belong to their job now, and
  charges from a GFN2-xTB minimisation appear in the Charges tab, which used to say there were none.
  (This dates from 1.0.0.)
* Three of the 179 solvents were listed as "formicacid", "hexanoicacid" and "N-methylformamide(E/Zmixture)",
  the names as PySCF's table holds them. They are shown as the Minnesota database writes them; a calculation
  saved with the old name still opens.

### Known limits

* The Quantum workspace has no QM/MM (ONIOM), periodic systems or NBO analysis beyond natural
  population charges, takes structures of up to 500 atoms, and is slower than Gaussian on large
  molecules.
* The translations into the ten new languages have not yet been reviewed by native speakers, and
  the manual is in English in every language.
* The web edition cannot open ClF₃, ClF₅, BrF₃, BrF₅, IF₇, KrF₂, Br₃⁻ and the like, and the 3D builder does not make them:
  RDKit allows these atoms fewer bonds. On the desktop they open from a SMILES or a file. Neither edition opens carboranes
  and other cages of boron.

## 1.0.1

* The Windows installer writes half as many files and is packed with zlib instead of LZMA; on
  GitHub's Windows machines it installs in 28–39 seconds instead of 112–169.
* serde_json 1.0.157 in the desktop app, which fixes RUSTSEC-2026-0649 and RUSTSEC-2026-0650.
* A release is published only from a tag that names the version the code states.
* Every installer runs the compute engine on the same pinned Python 3.12.16. 1.0.0's macOS and
  Windows installers had Python 3.12.10, which lacks the security fixes of 3.12.11 and later.
* The Android app's build no longer fails on the day a newer Gradle or library version is
  published; such versions are taken up after a week, as the web app's packages are.

## 1.0.0

The first release (2026-12-07).
