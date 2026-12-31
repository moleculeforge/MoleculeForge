/**
 * Build view: the 3D builder (the default), the 2D sketcher beside it or on its own, the build
 * palette, tool rail, inspector and status bar (spec 7.2–7.4). Both views edit one document.
 */
import {
  Atom as AtomIcon,
  Box,
  Columns2,
  Eraser,
  FlaskConical,
  Hexagon,
  Link2,
  Maximize,
  MousePointer2,
  Move,
  PlusCircle,
  Redo2,
  Ruler,
  Save,
  Shapes,
  Sparkles,
  Square,
  Undo2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { Badge, Button, IconButton, Kbd, Segmented, Switch, Tooltip, cx, inputLook } from "@/design-system/primitives";
import { Quantity } from "@/design-system/quantity";
import { api } from "@/ipc/api";
import { type BondOrderT, MAX_NAME_LENGTH, type Molecule, type PropertyValue } from "@/ipc/schema";
import { useBack } from "@/lib/back";
import { centroidOf, rotateAtoms, translateAtoms } from "@/lib/build3d";
import { ELEMENT_KEYS, QUICK_ELEMENTS, elementInk } from "@/lib/chemistry";
import { formatDecimal, nameInSentence, readDecimalReadings } from "@/lib/i18n";
import { composing, navigatingByKeyboard, shortcutKey } from "@/lib/keys";
import { angle, type Doc, dihedral, distance, formulaOf, type Vec3 } from "@/lib/molecule";
import { readPreference, writePreference } from "@/lib/preferences";
import { useIsPhone } from "@/lib/useMedia";
import { useApp } from "@/state/app";
import { type Tool, useEditor } from "@/state/editor";
import { issueAtoms, useValidation } from "@/state/validation";
import { ElementPicker } from "../periodic/ElementPicker";
import { issueText, redoEdit, RELAX_DELAY_MS, relaxNow, scheduleWedges, undoEdit } from "./actions";
import {
  clickAtom,
  clickBond,
  clickSpace,
  commitMove,
  connectSelected,
  deleteSelected,
  dragGroup,
  fragmentName,
  type GeometryKind,
  previewGrowth,
  setCharge,
  setGeometry,
} from "./build";
import { BuildPalette } from "./BuildPalette";
import { FRAGMENT_MIME, insertTemplate, RING_TEMPLATES } from "./fragments";
import { fragment3D } from "./fragments3d";
import { addHydrogens, saveToLibrary } from "./io";
import { RepairDialog } from "./RepairDialog";
import { followStructure, relayout, setSketchShown } from "./sketch";
import { Sketch2D } from "./Sketch2D";
import { SmilesField } from "./SmilesField";
import { SymmetryPanel } from "./SymmetryPanel";
import { type AtomPick, type DragMotion, type HoverTarget, type RenderStyle, Viewer3D } from "./Viewer3D";
import { HelpButton } from "../manual/HelpButton";

type Layout = "split" | "2d" | "3d";
const LAYOUTS: readonly Layout[] = ["split", "2d", "3d"];

/** The layout chosen last time; building in 3D is the default. */
function savedLayout(): Layout {
  const saved = readPreference("canvasLayout");
  return LAYOUTS.find((l) => l === saved) ?? "3d";
}

/** Tools whose click on empty space or an atom adds to the structure. */
const BUILDING = new Set<Tool>(["atom", "bond", "fragment"]);

type Ghost = { from: Vec3; to: Vec3; el: string };
const sameGhost = (a: Ghost | null, b: Ghost | null) =>
  a === b || (a !== null && b !== null && a.el === b.el && [0, 1, 2].every((k) => Math.abs(a.to[k]! - b.to[k]!) < 1e-3 && Math.abs(a.from[k]! - b.from[k]!) < 1e-3));

/** Type a distance, angle or dihedral for the selected atoms and set it exactly. */
function GeometryEditor({ kind, atoms, value, unit }: { kind: GeometryKind; atoms: number[]; value: number; unit: string }) {
  const { t, i18n } = useTranslation();
  // Shown with the language's decimal mark; a comma or a point is taken either way, and a thousands separator where
  // only that reading fits (readDecimalReadings).
  const [text, setText] = useState(() => formatDecimal(value, i18n.language, kind === "distance" ? 3 : 1));
  const inRange = (v: number) => (kind === "distance" ? v > 0.3 && v < 50 : kind === "angle" ? v > 0 && v <= 180 : v >= -360 && v <= 360);
  const fits = readDecimalReadings(text, i18n.language).filter(inRange);
  const parsed = fits.length === 1 ? fits[0]! : NaN;
  const valid = Number.isFinite(parsed);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) setGeometry(kind, atoms, parsed);
  };
  return (
    <form onSubmit={submit} className="flex items-end gap-2" data-testid="geometry-editor">
      <label className="min-w-0 flex-1">
        <span className="text-2xs text-ink-3">{t("inspector.setTo", { unit })}</span>
        <input
          // Phones' decimal pads have no minus sign, which a dihedral may need.
          inputMode={kind === "dihedral" ? "text" : "decimal"}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-invalid={!valid}
          className={cx(inputLook, "mt-0.5 h-8 w-full font-mono")}
          data-testid="geometry-value"
        />
      </label>
      <Button size="sm" type="submit" variant="secondary" disabled={!valid} data-testid="geometry-set">
        {t("inspector.set")}
      </Button>
    </form>
  );
}

/**
 * The molecule's name, renamed as one undoable step when the field is left or Enter is pressed (Escape
 * puts the name back). The engines keep at most MAX_NAME_LENGTH characters.
 */
function NameField({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(name);
  const cancelled = useRef(false);
  // Undo, redo and opening another molecule change the name under the field.
  useEffect(() => setDraft(name), [name]);
  return (
    <input
      id={id}
      className="mt-1 w-full rounded bg-transparent px-1 py-0.5 text-md font-semibold text-ink hover:bg-surface-2 focus:bg-surface-2 focus:outline-none"
      placeholder={t("inspector.untitled")}
      value={draft}
      maxLength={MAX_NAME_LENGTH}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        // Enter and Escape that an input method uses to choose or drop a conversion are its own.
        if (composing(e)) return;
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape") {
          cancelled.current = true;
          setDraft(name);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (cancelled.current) cancelled.current = false;
        else if (draft !== name) useEditor.getState().rename(draft);
      }}
      data-testid="molecule-name"
    />
  );
}

function RingIcon({ sides, aromatic }: { sides: number; aromatic?: boolean }) {
  const points = Array.from({ length: sides }, (_, k) => {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / sides;
    return `${(12 + 8.5 * Math.cos(a)).toFixed(2)},${(12.6 + 8.5 * Math.sin(a)).toFixed(2)}`;
  }).join(" ");
  return (
    <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" aria-hidden>
      <polygon points={points} />
      {aromatic && <circle cx="12" cy="12.6" r="4.3" />}
    </svg>
  );
}

export function CanvasView() {
  const { t, i18n } = useTranslation();
  const doc = useEditor((s) => s.doc);
  const tool = useEditor((s) => s.tool);
  const element = useEditor((s) => s.element);
  const bondOrder = useEditor((s) => s.bondOrder);
  const selection = useEditor((s) => s.selection);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const issues = useValidation((s) => s.issues);
  const status = useValidation((s) => s.status);
  const latency = useValidation((s) => s.lastLatencyMs);
  const livePhysics = useValidation((s) => s.livePhysics);
  const showCarbon = useValidation((s) => s.showCarbon);
  const hideCarbonH = useValidation((s) => s.hideCarbonH);
  const docForWedges = useEditor((s) => s.doc);
  useEffect(() => scheduleWedges(), [docForWedges, hideCarbonH]);
  const relaxing = useValidation((s) => s.relaxing);
  const hybridization = useValidation((s) => s.hybridization);
  const implicitH = useValidation((s) => s.implicitH);
  /** Atoms drawn and hydrogens implied, as the inspector counts them and the 2D drawing's name says. */
  const atomTotal = useMemo(() => doc.molecule.atoms.length + implicitH.reduce((sum, h) => sum + (h ?? 0), 0), [doc.molecule, implicitH]);
  const [layout, setLayoutState] = useState<Layout>(savedLayout);
  const setLayout = useCallback((next: Layout) => {
    writePreference("canvasLayout", next);
    setLayoutState(next);
  }, []);
  // Phones show one pane at a time, and the inspector and build palette as bottom sheets.
  const phone = useIsPhone();
  const [sheetOpen, setSheetOpen] = useState(false);
  const shown: Layout = phone && layout === "split" ? "2d" : layout;
  const sketchVisible = shown !== "3d";
  // The sketch catches up with structural edits made while it was hidden (a fresh 2D layout).
  useEffect(() => {
    setSketchShown(sketchVisible);
    if (sketchVisible) void followStructure();
  }, [sketchVisible]);
  // And with any change of the structure once that is over: no drag, check or relaxation is running or about to.
  const atRest = useEditor((s) => s.doc === s.recorded) && !relaxing && status !== "checking";
  useEffect(() => {
    if (!atRest) return;
    const timer = window.setTimeout(() => void followStructure(), RELAX_DELAY_MS + 100);
    return () => window.clearTimeout(timer);
  }, [doc, atRest]);
  useEffect(() => () => setSketchShown(true), []);
  const [paletteOpen, setPaletteOpen] = useState(() => readPreference("buildPalette") !== "closed");
  const [phonePalette, setPhonePalette] = useState(false);
  const paletteShown = phone ? phonePalette : paletteOpen;
  useBack("sheet", phone && sheetOpen ? () => setSheetOpen(false) : null);
  useBack("sheet", phone && phonePalette ? () => setPhonePalette(false) : null);
  const showPalette = useCallback(
    (open: boolean) => {
      if (phone) return setPhonePalette(open);
      writePreference("buildPalette", open ? "open" : "closed");
      setPaletteOpen(open);
    },
    [phone],
  );
  const autoH = useEditor((s) => s.autoH);
  const fragmentKey = useEditor((s) => s.fragment);
  const [renderStyle, setRenderStyle] = useState<RenderStyle>("ball-and-stick");
  const [repairOpen, setRepairOpen] = useState(false);
  // Descriptors are tagged with the exact structure they describe and never shown for another one.
  const [quickFor, setQuickFor] = useState<{ molecule: Molecule; props: Record<string, PropertyValue> } | null>(null);
  const m = doc.molecule;

  const errorAtoms = useMemo(() => issueAtoms(issues, "error"), [issues]);
  const warningAtoms = useMemo(() => issueAtoms(issues, "warning"), [issues]);

  // Quick descriptors for the inspector (debounced, cheap).
  useEffect(() => {
    if (m.atoms.length === 0 || status === "invalid" || status === "checking") return;
    let live = true;
    const timer = window.setTimeout(() => {
      api
        .descriptors(m)
        .then((r) => live && setQuickFor({ molecule: m, props: r.properties }))
        .catch(() => live && setQuickFor(null));
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [m, status]);
  const quick = quickFor && quickFor.molecule === m ? quickFor.props : null;

  const deleteSelection = deleteSelected;

  // Keyboard shortcuts (ignored while typing in inputs).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Not in a text field (where an input method may be composing) or a dialog.
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, [contenteditable=true], [role=dialog]")) return;
      const editor = useEditor.getState();
      // The same keys on every keyboard layout (see shortcutKey); AltGr (Ctrl and Alt on Windows) types characters.
      const key = shortcutKey(e);
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) redoEdit();
        else undoEdit();
        return;
      }
      if (mod && key === "y") {
        e.preventDefault();
        redoEdit();
        return;
      }
      if (mod && key === "a") {
        e.preventDefault();
        editor.setSelection({ atoms: editor.doc.molecule.atoms.map((a) => a.i), bonds: editor.doc.molecule.bonds.map((_b, i) => i) });
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (e.key === "Escape") {
        editor.setSelection({ atoms: [], bonds: [] });
        return;
      }
      if (e.shiftKey) {
        if (key === "r") setRepairOpen(true);
        if (key === "h") void addHydrogens();
        if (key === "b") {
          // Shown while the person moves through the interface with Tab, the palette takes the focus (its search
          // field); a mouse user's focus stays put, so that their next shortcut is not typed into the search. Closed
          // from inside, the palette gives the focus back to its button rather than to nowhere.
          const inside = document.activeElement?.closest('[data-testid="build-palette"]') != null;
          const into = !paletteShown && navigatingByKeyboard();
          showPalette(!paletteShown);
          window.requestAnimationFrame(() => {
            if (into) document.querySelector<HTMLInputElement>('[data-testid="build-search"]')?.focus();
            else if (inside) document.querySelector<HTMLButtonElement>('[data-testid="build-palette-toggle"]')?.focus();
          });
        }
        // F alone picks fluorine, so fitting the view to the structure is Shift F.
        if (key === "f") {
          window.dispatchEvent(new Event("mf:fit2d"));
          window.dispatchEvent(new Event("mf:fit3d"));
        }
        return;
      }
      if (ELEMENT_KEYS[key]) editor.setElement(ELEMENT_KEYS[key]!);
      else if (key === "v") editor.setTool("select");
      else if (key === "g") editor.setTool("move");
      else if (key === "e") editor.setTool("erase");
      else if (key === "q") editor.setTool("charge");
      else if (key === "m") editor.setTool("measure");
      else if (key === "1") editor.setBondOrder("single");
      else if (key === "2") editor.setBondOrder("double");
      else if (key === "3") editor.setBondOrder("triple");
      else if (key === "4") editor.setBondOrder("aromatic");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteSelection, showPalette, paletteShown]);

  // ---- 3D building: what the pointer does in the 3D view.
  // The preview of what a click would add, for the document and tool it was computed for.
  const [ghostFor, setGhostFor] = useState<{ ghost: Ghost | null; doc: Doc; tool: Tool } | null>(null);
  const ghost = ghostFor && ghostFor.doc === doc && ghostFor.tool === tool ? ghostFor.ghost : null;
  const onHover = useCallback((target: HoverTarget) => {
    const editor = useEditor.getState();
    const next = target?.kind === "atom" && BUILDING.has(editor.tool) ? previewGrowth(target.index, target.pick.normal) : null;
    setGhostFor((prev) => (prev && prev.doc === editor.doc && prev.tool === editor.tool && sameGhost(prev.ghost, next) ? prev : { ghost: next, doc: editor.doc, tool: editor.tool }));
  }, []);
  const onAtomClick = useCallback((i: number, e: MouseEvent, pick: AtomPick) => {
    const editor = useEditor.getState();
    if (editor.tool === "select" || editor.tool === "measure" || editor.tool === "move") {
      const atoms = e.shiftKey || editor.tool === "measure" ? [...editor.selection.atoms.filter((x) => x !== i), i].slice(-4) : [i];
      editor.setSelection({ atoms, bonds: [] });
    } else clickAtom(i, { towards: pick.normal, shift: e.shiftKey });
  }, []);
  const onBondClick = useCallback((k: number) => {
    const editor = useEditor.getState();
    if (editor.tool === "select" || editor.tool === "move") editor.setSelection({ atoms: [], bonds: [k] });
    else clickBond(k);
  }, []);
  const onBackgroundClick = useCallback((point: [number, number, number], e: MouseEvent) => {
    const editor = useEditor.getState();
    if (BUILDING.has(editor.tool)) clickSpace(point);
    else if (!e.shiftKey) editor.setSelection({ atoms: [], bonds: [] });
  }, []);
  // Dragging with the move tool: previewed frame by frame from where it started, then one undo step.
  const dragging = useRef<{ start: Doc; atoms: number[]; centre: Vec3 } | null>(null);
  const onDragStart = useCallback((i: number) => {
    const editor = useEditor.getState();
    if (editor.tool !== "move") return null;
    const atoms = dragGroup(i);
    dragging.current = { start: editor.doc, atoms, centre: centroidOf(editor.doc.molecule, atoms) };
    return atoms;
  }, []);
  const onDrag = useCallback((motion: DragMotion) => {
    const d = dragging.current;
    if (!d) return;
    useEditor
      .getState()
      .preview(motion.kind === "translate" ? translateAtoms(d.start, d.atoms, motion.delta) : rotateAtoms(d.start, d.atoms, d.centre, motion.axis, motion.angle));
  }, []);
  const onDragEnd = useCallback((moved: boolean) => {
    const d = dragging.current;
    dragging.current = null;
    if (!d) return;
    if (moved) commitMove(d.start, useEditor.getState().doc);
    else if (useEditor.getState().doc !== d.start) useEditor.getState().preview(d.start);
  }, []);

  const tools: { id: Tool; icon: JSX.Element; label: string; key: string }[] = [
    { id: "select", icon: <MousePointer2 className="size-4" />, label: t("tool.select"), key: "V" },
    { id: "move", icon: <Move className="size-4" />, label: t("tool.move"), key: "G" },
    { id: "atom", icon: <AtomIcon className="size-4" />, label: t("tool.atom"), key: "C/N/O…" },
    { id: "bond", icon: <Hexagon className="size-4" />, label: t("tool.bond"), key: "1–4" },
    { id: "charge", icon: <PlusCircle className="size-4" />, label: t("tool.charge"), key: "Q" },
    { id: "measure", icon: <Ruler className="size-4" />, label: t("tool.measure"), key: "M" },
    { id: "erase", icon: <Eraser className="size-4" />, label: t("tool.erase"), key: "E" },
  ];

  const bondOrders: { value: BondOrderT; label: string }[] = [
    { value: "single", label: "—" },
    { value: "double", label: "=" },
    { value: "triple", label: "≡" },
    { value: "aromatic", label: "⌬" },
  ];

  const selectedAtom = selection.atoms.length === 1 ? m.atoms[selection.atoms[0]!] : undefined;
  const measure = useMemo(() => {
    const a = selection.atoms;
    if (a.length === 2) return { kind: "distance" as const, label: t("measure.distance"), value: distance(m, a[0]!, a[1]!), unit: "Å" };
    if (a.length === 3) return { kind: "angle" as const, label: t("measure.angle"), value: angle(m, a[0]!, a[1]!, a[2]!), unit: "°" };
    if (a.length === 4) return { kind: "dihedral" as const, label: t("measure.dihedral"), value: dihedral(m, a[0]!, a[1]!, a[2]!, a[3]!), unit: "°" };
    return null;
  }, [selection.atoms, m, t]);
  const bondedPair =
    selection.atoms.length === 2 &&
    m.bonds.some((b) => (b.a === selection.atoms[0] && b.b === selection.atoms[1]) || (b.a === selection.atoms[1] && b.b === selection.atoms[0]));
  const chosenFragment = tool === "fragment" && fragmentKey ? fragment3D(fragmentKey) : undefined;
  const hint =
    tool === "atom"
      ? t("build.hint.atom", { element: nameInSentence(t(`elements:element.${element}`), i18n.language) })
      : tool === "fragment"
        ? chosenFragment
          ? t("build.hint.fragment", { name: fragmentName(chosenFragment) })
          : t("build.hint.palette")
        : t(`build.hint.${tool}`);

  const statusTone = status === "valid" ? "success" : status === "fixed" ? "accent" : status === "invalid" ? "danger" : "neutral";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-1 px-3 py-2 max-md:gap-1 max-md:px-2 max-md:py-1.5" role="toolbar" aria-label={t("canvas.toolbar")}>
        {/* Desktop: these groups sit in the wrapping toolbar (display: contents). Phones: one row that scrolls sideways. */}
        <div className="flex items-center gap-2 md:contents max-md:-mx-2 max-md:w-[calc(100%+1rem)] max-md:overflow-x-auto max-md:px-2 max-md:pb-0.5">
        <div className="flex shrink-0 items-center gap-0.5">
          {tools.map((item) => (
            <IconButton key={item.id} label={item.label} shortcut={item.key} active={tool === item.id} onClick={() => useEditor.getState().setTool(item.id)} data-testid={`tool-${item.id}`}>
              {item.icon}
            </IconButton>
          ))}
        </div>
        <div className="mx-1 h-6 w-px shrink-0 bg-line" />
        <div className="flex shrink-0 items-center gap-0.5" aria-label={t("canvas.elements")}>
          {QUICK_ELEMENTS.map((el) => (
            <Tooltip key={el} label={t(`elements:element.${el}`)} shortcut={Object.entries(ELEMENT_KEYS).find(([, v]) => v === el)?.[0].toUpperCase()}>
              <button
                aria-label={t(`elements:element.${el}`)}
                aria-pressed={tool === "atom" && element === el}
                onClick={() => useEditor.getState().setElement(el)}
                data-testid={`element-${el}`}
                className={cx(
                  "h-8 min-w-8 rounded px-1.5 font-mono text-sm font-semibold transition-colors duration-1",
                  tool === "atom" && element === el ? "bg-accent-soft hairline" : "hover:bg-surface-3",
                  elementInk(el),
                )}
              >
                {el}
              </button>
            </Tooltip>
          ))}
          <ElementPicker onPick={(el) => useEditor.getState().setElement(el)} />
        </div>
        <div className="mx-1 h-6 w-px shrink-0 bg-line" />
        <div className="shrink-0">
        <Segmented
          label={t("canvas.bondOrder")}
          value={bondOrder}
          onChange={(v) => useEditor.getState().setBondOrder(v)}
          options={bondOrders.map((b) => ({ value: b.value, label: <span className="font-mono text-sm">{b.label}</span>, title: t(`bond.${b.value}`) }))}
        />
        </div>
        <div className="mx-1 h-6 w-px shrink-0 bg-line" />
        <div className="flex shrink-0 items-center gap-0.5">
          {RING_TEMPLATES.map((tpl) => (
            <IconButton
              key={tpl.key}
              label={t(`canvas.template.${tpl.key}`)}
              onClick={() => void insertTemplate(tpl.key)}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(FRAGMENT_MIME, tpl.key);
                e.dataTransfer.effectAllowed = "copy";
              }}
              data-testid={`template-${tpl.key}`}
            >
              <RingIcon sides={tpl.sides} aromatic={tpl.aromatic} />
            </IconButton>
          ))}
          <IconButton label={t("build.palette")} shortcut="Shift B" active={paletteShown} onClick={() => showPalette(!paletteShown)} data-testid="build-palette-toggle">
            <Shapes className="size-4" />
          </IconButton>
        </div>
        </div>
        <div className="ms-auto flex items-center gap-1 max-md:ms-0 max-md:w-full">
          <IconButton label={t("action.undo")} shortcut="Ctrl Z" disabled={!canUndo} onClick={undoEdit}>
            <Undo2 className="size-4" />
          </IconButton>
          <IconButton label={t("action.redo")} shortcut="Ctrl Y" disabled={!canRedo} onClick={redoEdit}>
            <Redo2 className="size-4" />
          </IconButton>
          {sketchVisible && (
            <IconButton label={t("canvas.cleanLayout")} onClick={() => void relayout()} disabled={m.atoms.length === 0}>
              <Wand2 className="size-4" />
            </IconButton>
          )}
          {shown !== "2d" && (
            <IconButton label={t("build.cleanGeometry")} onClick={() => void relaxNow({ step: t("history.relax") })} disabled={m.atoms.length < 2 || relaxing} data-testid="clean-geometry">
              <Zap className="size-4" />
            </IconButton>
          )}
          <IconButton label={t("canvas.addHydrogens")} shortcut="Shift H" onClick={() => void addHydrogens()} disabled={m.atoms.length === 0}>
            <span className="font-mono text-sm font-semibold">+H</span>
          </IconButton>
          {phone && (
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              aria-expanded={sheetOpen}
              className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 text-start hover:bg-surface-3"
              data-testid="inspector-toggle"
            >
              <span className="sr-only">{t("inspector.title")}: </span>
              <Badge tone={statusTone} className="min-w-0 shrink">
                <span className="truncate">{t(`validation.status.${status}`)}</span>
              </Badge>
              <span className="truncate text-xs text-ink-2" data-testid="phone-formula">
                {m.atoms.length > 0 && <Formula value={(quick?.formula?.value as string) ?? formulaOf(m, implicitH)} />}
              </span>
            </button>
          )}
          <Button
            variant="primary"
            icon={<Sparkles className="size-4" />}
            onClick={() => setRepairOpen(true)}
            disabled={m.atoms.length === 0}
            className="max-md:shrink-0"
            data-testid="repair-button"
          >
            {t("canvas.repair")}
            {!phone && <Kbd tone="accent">⇧R</Kbd>}
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* The build palette: a column beside the panes; on phones a bottom sheet. */}
        {paletteShown && !phone && <BuildPalette className="w-[232px] shrink-0 border-e border-line" onClose={() => showPalette(false)} />}
        {paletteShown && phone && (
          <>
            <div className="fixed inset-0 z-20 bg-ink/20" onClick={() => showPalette(false)} aria-hidden />
            <BuildPalette
              className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 max-h-[60vh] rounded-t-xl border-t border-line shadow-3"
              onClose={() => showPalette(false)}
              onChosen={() => showPalette(false)}
            />
          </>
        )}
        {/* Panes */}
        <div className="relative flex min-w-0 flex-1">
          {sketchVisible && (
            <Sketch2D
              className={cx("min-w-0 flex-1", shown === "split" && "border-e border-line")}
              formula={(quick?.formula?.value as string) ?? formulaOf(m, implicitH)}
              atoms={atomTotal}
            />
          )}
          {(shown === "split" || shown === "3d") && (
            <div className="relative min-w-0 flex-1">
              <Viewer3D
                className="size-full"
                molecule={m}
                formula={(quick?.formula?.value as string) ?? formulaOf(m, implicitH)}
                selectedAtoms={selection.atoms}
                errorAtoms={errorAtoms}
                warningAtoms={warningAtoms}
                style={renderStyle}
                hoverHighlight
                ghost={ghost}
                cursor={tool === "move" ? "grab" : BUILDING.has(tool) ? "crosshair" : "default"}
                onHover={onHover}
                onAtomClick={onAtomClick}
                onBondClick={onBondClick}
                onBackgroundClick={onBackgroundClick}
                onDragStart={onDragStart}
                onDrag={onDrag}
                onDragEnd={onDragEnd}
              />
              {!phone && m.atoms.length > 0 && (
                <p className="pointer-events-none absolute start-3 top-3 max-w-[min(26rem,55%)] rounded bg-surface-1/90 px-2 py-1 text-2xs leading-4 text-ink-2 shadow-1 hairline backdrop-blur" data-testid="build-hint">
                  {hint}
                </p>
              )}
              <div className="absolute end-3 top-3 flex items-center gap-1 rounded bg-surface-1/90 p-1 shadow-1 hairline backdrop-blur">
                <Segmented
                  size="sm"
                  label={t("canvas.renderStyle")}
                  value={renderStyle}
                  onChange={setRenderStyle}
                  options={[
                    { value: "ball-and-stick", label: t("canvas.style.ballStick") },
                    { value: "sticks", label: t("canvas.style.sticks") },
                    { value: "spacefill", label: t("canvas.style.spacefill") },
                  ]}
                />
                <IconButton size="sm" label={t("canvas.fit")} shortcut="Shift F" onClick={() => window.dispatchEvent(new Event("mf:fit3d"))}>
                  <Maximize className="size-3.5" />
                </IconButton>
              </div>
              {m.atoms.length === 0 && (
                <div className="pointer-events-none absolute inset-0 grid place-items-center" data-testid="viewer-empty">
                  <div className="flex flex-col items-center gap-2 text-center">
                    <Box className="size-7 text-ink-3/60" strokeWidth={1.4} />
                    <p className="max-w-[240px] text-xs leading-5 text-ink-3">{t("canvas.viewerEmpty")}</p>
                  </div>
                </div>
              )}
              {relaxing && (
                <div className="absolute bottom-3 start-3">
                  <Badge tone="accent">
                    <Zap className="size-3" />
                    {t("canvas.relaxing")}
                  </Badge>
                </div>
              )}
            </div>
          )}
          <div className="absolute bottom-3 start-1/2 flex -translate-x-1/2 rounded bg-surface-1/95 p-1 shadow-2 hairline rtl:translate-x-1/2">
            <Segmented
              size="sm"
              label={t("canvas.layout")}
              value={shown}
              onChange={setLayout}
              options={[
                { value: "2d" as Layout, label: <Square className="size-3.5" />, title: t("canvas.layout2d") },
                ...(phone ? [] : [{ value: "split" as Layout, label: <Columns2 className="size-3.5" />, title: t("canvas.layoutSplit") }]),
                { value: "3d" as Layout, label: <Box className="size-3.5" />, title: t("canvas.layout3d") },
              ]}
            />
          </div>
        </div>

        {/* Inspector: a side panel; on phones a bottom sheet above the tab bar. */}
        {phone && sheetOpen && <div className="fixed inset-0 z-20 bg-ink/20" onClick={() => setSheetOpen(false)} aria-hidden />}
        <aside
          className={cx(
            "flex w-[300px] shrink-0 flex-col overflow-y-auto border-s border-line bg-surface-1",
            "max-md:fixed max-md:inset-x-0 max-md:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] max-md:z-30 max-md:max-h-[70vh] max-md:w-full max-md:rounded-t-xl max-md:border-s-0 max-md:border-t max-md:shadow-3",
            phone && !sheetOpen && "hidden",
          )}
          aria-label={t("inspector.title")}
          data-testid="inspector"
        >
          {phone && (
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-surface-1 px-4 py-2">
              <p className="text-sm font-semibold text-ink">{t("inspector.title")}</p>
              <IconButton size="sm" label={t("action.close")} onClick={() => setSheetOpen(false)} data-testid="inspector-close">
                <X className="size-4" />
              </IconButton>
            </div>
          )}
          <section className="border-b border-line p-4">
            <label htmlFor="molecule-name" className="text-2xs font-semibold uppercase tracking-wide text-ink-3">
              {t("inspector.name")}
            </label>
            <NameField id="molecule-name" name={m.name} />
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <p className="text-2xs text-ink-3">{t("inspector.formula")}</p>
                <p className="text-sm text-ink" data-testid="formula"><Formula value={(quick?.formula?.value as string) ?? formulaOf(m, implicitH)} /></p>
              </div>
              <div>
                <p className="text-2xs text-ink-3">{t("inspector.mw")}</p>
                {quick?.molecularWeight ? (
                  <Quantity value={quick.molecularWeight.value} unit={quick.molecularWeight.unit} method={quick.molecularWeight.method} digits={3} />
                ) : (
                  <p className="text-sm text-ink-3">—</p>
                )}
              </div>
              <div>
                <p className="text-2xs text-ink-3">{t("inspector.atoms")}</p>
                <p className="font-mono text-sm text-ink">{atomTotal}</p>
              </div>
              <div>
                <p className="text-2xs text-ink-3">{t("inspector.bonds")}</p>
                <p className="font-mono text-sm text-ink">{m.bonds.length}</p>
              </div>
            </div>
            <SmilesField id="molecule-smiles" />
            <div className="mt-4 flex gap-2">
              <Button size="sm" variant="secondary" icon={<Save className="size-3.5" />} onClick={() => void saveToLibrary()} disabled={m.atoms.length === 0} data-testid="save-library">
                {t("inspector.save")}
              </Button>
              <Button size="sm" variant="secondary" icon={<FlaskConical className="size-3.5" />} onClick={() => useApp.getState().setView("simulate")} disabled={m.atoms.length === 0}>
                {t("inspector.simulate")}
              </Button>
            </div>
          </section>

          <SymmetryPanel needsHydrogens={implicitH.some((h) => (h ?? 0) > 0)} />

          <section className="border-b border-line p-4" aria-live="polite">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                <h3 className="text-2xs font-semibold uppercase tracking-wide text-ink-3">{t("inspector.validation")}</h3>
                <HelpButton anchor="validation-messages" className="-my-1" />
              </div>
              {latency !== null && <span className="font-mono text-2xs text-ink-3">{latency} ms</span>}
            </div>
            <div className="mt-2" data-testid="validation-status" data-status={status}>
              <Badge tone={statusTone}>{t(`validation.status.${status}`)}</Badge>
            </div>
            <ul className="mt-3 space-y-2">
              {issues.filter((i) => i.severity !== "info").slice(0, 12).map((issue, k) => (
                <li key={k} className="flex gap-2 text-xs leading-5">
                  <span className={cx("mt-1.5 size-1.5 shrink-0 rounded-full", issue.severity === "error" ? "bg-danger" : "bg-warning")} />
                  <span className="text-ink-2">{issueText(issue.code, issue.params, issue.message)}</span>
                </li>
              ))}
              {issues.filter((i) => i.severity === "info").map((issue, k) => (
                <li key={`i${k}`} className="flex gap-2 text-xs leading-5 text-ink-3">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-info" />
                  {issueText(issue.code, issue.params, issue.message)}
                </li>
              ))}
            </ul>
          </section>

          <section className="border-b border-line p-4">
            <h3 className="text-2xs font-semibold uppercase tracking-wide text-ink-3">{t("inspector.selection")}</h3>
            {selectedAtom ? (
              <div className="mt-2 space-y-2 text-sm">
                <p className="text-ink">
                  <span className={cx("font-mono font-semibold", elementInk(selectedAtom.el))}>{selectedAtom.el}</span>
                  <span className="text-ink-3"> #{selectedAtom.i + 1} · {t(`elements:element.${selectedAtom.el}`)}</span>
                </p>
                <p className="text-xs text-ink-2">
                  {t("inspector.hybridization")}: <span className="font-mono">{hybridization[selectedAtom.i]?.toLowerCase() ?? "—"}</span> · {t("inspector.implicitH")}:{" "}
                  <span className="font-mono">{implicitH[selectedAtom.i] ?? 0}</span>
                </p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-ink-2">{t("inspector.charge")}</span>
                  {[-1, 0, 1].map((q) => (
                    <Button
                      key={q}
                      size="sm"
                      variant={selectedAtom.charge === q ? "primary" : "ghost"}
                      onClick={() => setCharge(selectedAtom.i, q)}
                    >
                      {q > 0 ? "+1" : q < 0 ? "−1" : "0"}
                    </Button>
                  ))}
                </div>
              </div>
            ) : measure ? (
              <div className="mt-2 space-y-2.5">
                <div data-testid="measurement">
                  <p className="text-xs text-ink-3">{measure.label}</p>
                  <Quantity value={measure.value} unit={measure.unit} digits={3} emphasis method={t("measure.method")} />
                </div>
                {/* Re-created for each structure and selection, so it starts from the current value. */}
                <GeometryEditor key={`${measure.kind}:${selection.atoms.join(",")}:${measure.value.toFixed(4)}`} kind={measure.kind} atoms={selection.atoms} value={measure.value} unit={measure.unit} />
                {livePhysics && <p className="text-2xs leading-4 text-ink-3">{t("inspector.setNote")}</p>}
                {selection.atoms.length === 2 && !bondedPair && (
                  <Button size="sm" variant="secondary" icon={<Link2 className="size-3.5" />} onClick={() => connectSelected()} data-testid="connect-atoms">
                    {t("inspector.connect")}
                  </Button>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs leading-5 text-ink-3">{t("inspector.selectionHint")}</p>
            )}
          </section>

          <section className="space-y-3 p-4">
            <Switch id="auto-hydrogens" label={t("build.autoH")} checked={autoH} onChange={(on) => useEditor.getState().setAutoH(on)} />
            <Switch id="live-physics" label={t("inspector.livePhysics")} checked={livePhysics} onChange={() => useValidation.getState().toggleLivePhysics()} />
            <Switch id="show-carbon" label={t("inspector.showCarbon")} checked={showCarbon} onChange={() => useValidation.getState().toggleShowCarbon()} />
          <Switch id="show-carbon-h" label={t("inspector.showCarbonH")} checked={!hideCarbonH} onChange={() => useValidation.getState().set({ hideCarbonH: !hideCarbonH })} />
            <Button size="sm" variant="ghost" icon={<Zap className="size-3.5" />} onClick={() => void relaxNow({ step: t("history.relax") })} disabled={m.atoms.length < 2}>
              {t("inspector.relaxNow")}
            </Button>
          </section>
        </aside>
      </div>
      <RepairDialog open={repairOpen} onOpenChange={setRepairOpen} />
    </div>
  );
}
