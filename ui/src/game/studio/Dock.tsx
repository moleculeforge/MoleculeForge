/** The studio's bench: element vials, bond mode, tools and the button that makes it real. */
import * as Popover from "@radix-ui/react-popover";
import { CircleMinus, CirclePlus, Eraser, Grid3x3, Hexagon, MousePointer2, Redo2, Sparkles, Trash2, Undo2, Waves } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cx, IconButton, Kbd } from "@/design-system/primitives";
import { useEditor } from "@/state/editor";
import { VIAL_ELEMENTS } from "@shared/chemistryConstants.ts";
import { BOND_MODES, type BondMode, bridge, useStudio } from "../bridge/adapter";
import { templates, type Template } from "../bridge/templates";
import { Vial } from "../ui/parts";
import { releaseFocus } from "./keys";
import { PeriodicDialog } from "./PeriodicDialog";
import type { Tools } from "./tools";

const BOND_ICON: Record<BondMode, string> = { single: "M3 8H17", double: "M3 6H17M3 10H17", triple: "M3 4.5H17M3 8H17M3 11.5H17", ionic: "M2.5 8H7.5M5 5.5V10.5M12.5 8H17.5" };

function TemplatePicture({ template }: { template: Template }) {
  const [xs, ys] = [0, 1].map((k) => template.layout.map((p) => p[k]!)) as [number[], number[]];
  const [x, y, w, h] = [Math.min(...xs) - 0.6, Math.min(...ys) - 0.6, Math.max(...xs) - Math.min(...xs) + 1.2, Math.max(...ys) - Math.min(...ys) + 1.2];
  return (
    <svg viewBox={`${x} ${y} ${w} ${h}`} className="h-11 w-full" aria-hidden="true">
      {template.bonds.map((b, i) => {
        const [p, q] = [template.layout[b.a]!, template.layout[b.b]!];
        const [dx, dy] = [(q[1] - p[1]) * 0.09, (p[0] - q[0]) * 0.09];
        return (
          <g key={i} stroke="currentColor" strokeWidth={0.1} strokeLinecap="round">
            <line x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} />
            {b.order === "double" && <line x1={p[0] + dx} y1={p[1] + dy} x2={q[0] + dx} y2={q[1] + dy} />}
          </g>
        );
      })}
      {template.atoms.map((a, i) => a.el !== "C" && (
        <g key={i}>
          <circle cx={template.layout[i]![0]} cy={template.layout[i]![1]} r={0.34} className="fill-surface-1" />
          <text x={template.layout[i]![0]} y={template.layout[i]![1]} dy="0.35em" textAnchor="middle" fontSize={0.62} fontWeight={600} fill="currentColor">{a.el}</text>
        </g>
      ))}
    </svg>
  );
}

export function Dock({ tools, ready, busy, onSynthesize, beckon, side = false }: {
  tools: Tools; ready: boolean; busy: boolean; onSynthesize: () => void;
  /** Beside the stage instead of below it. */
  side?: boolean;
  /** What the guide points at, if anything. */
  beckon: string | null;
}) {
  const { t } = useTranslation();
  const tool = useEditor((s) => s.tool);
  const element = useEditor((s) => s.element);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const empty = useEditor((s) => s.doc.molecule.atoms.length === 0);
  const relaxing = useStudio((s) => s.relaxing);
  const [table, setTable] = useState(false);
  const [rings, setRings] = useState(false);
  const { mode, metal, pick } = tools;
  const other = !VIAL_ELEMENTS.includes(element as (typeof VIAL_ELEMENTS)[number]) && element !== metal ? element : null;
  const holding = tool === "atom" ? element : null;

  return (
    <div
      className={cx("glass relative z-30 flex", side
        ? "col-start-2 row-span-2 row-start-2 min-h-0 w-[clamp(19rem,42vw,22rem)] flex-col gap-1.5 overflow-y-auto border-y-0 border-e-0 px-2"
        // One row where all of it fits, 1536 px; the vials above the tools from 1024 px; as many rows as it takes below that.
        : "shrink-0 items-center gap-x-5 gap-y-2 border-x-0 border-b-0 px-4 py-3 max-lg:flex-wrap max-md:px-3 max-md:py-2 max-md:pb-[calc(0.5rem+env(safe-area-inset-bottom))] lg:max-2xl:grid lg:max-2xl:grid-cols-[minmax(0,1fr)_auto] short:py-1.5")}
      onClick={releaseFocus}
      data-testid="studio-dock"
    >
      <div className={cx("flex items-end", side ? "flex-wrap gap-1 px-1 pt-2.5" : "max-md:w-full")} role="group" aria-label={t("game:studio.elements")}>
        {/* On a phone held upright the vials slide, and fade where the row goes on. The way to all the elements stays beside them. */}
        <div className={side ? "contents" : "flex min-w-0 items-end gap-1 overflow-x-auto px-1 pb-0.5 pt-2.5 max-md:flex-1 max-md:scroll-pe-8 max-md:pe-8 max-md:[mask-image:linear-gradient(90deg,#000_calc(100%-2rem),transparent)] rtl:max-md:[mask-image:linear-gradient(270deg,#000_calc(100%-2rem),transparent)]"}>
          {VIAL_ELEMENTS.map((el, i) => (
            <Vial key={el} element={el} hotkey={String(i + 1)} name={t(`elements:element.${el}`)} active={holding === el} onClick={() => pick(el)} className={cx(beckon === `vial-${el}` && "beckon")} data-testid={`vial-${el}`} />
          ))}
          <Vial element={metal} hotkey="9" name={t("game:studio.metal", { name: t(`elements:element.${metal}`) })} active={holding === metal} onClick={() => tools.pickSlot(9)} data-testid="vial-metal" />
          {other && <Vial element={other} name={t(`elements:element.${other}`)} active={holding === other} onClick={() => pick(other)} data-testid="vial-other" />}
        </div>
        <button type="button" onClick={() => setTable(true)} title={t("game:studio.allElements")} className="mb-1 ms-1 flex h-[50px] shrink-0 flex-col items-center justify-center gap-1 whitespace-nowrap rounded px-2 text-2xs text-ink-2 hover:bg-surface-3 hover:text-ink" data-testid="open-periodic">
          <Grid3x3 className={side ? "size-4" : "size-4 max-md:size-5"} aria-hidden="true" />
          <span className={side ? undefined : "max-md:sr-only"}>{t("game:studio.allElements")}</span>
        </button>
      </div>

      <div className={cx("flex items-center", side ? "flex-wrap gap-0.5" : "gap-1 max-md:w-full max-md:flex-wrap lg:max-2xl:row-start-2")}>
        <div className="me-2 inline-flex shrink-0 rounded bg-surface-2 p-0.5 hairline" role="radiogroup" aria-label={t("game:studio.bondMode")}>
          {BOND_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              aria-label={t(`game:bond.${m}`)}
              title={`${t(`game:bond.${m}`)} (B)`}
              onClick={() => tools.setMode(m)}
              className="grid h-8 w-9 place-items-center rounded-sm text-ink-2 hover:text-ink aria-checked:bg-surface-1 aria-checked:text-accent aria-checked:shadow-1"
              data-testid={`bond-${m}`}
            >
              <svg viewBox="0 0 20 16" className="h-4 w-5" aria-hidden="true"><path d={BOND_ICON[m]} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>
          ))}
        </div>
        <IconButton label={t("game:studio.select")} shortcut="V" active={tool === "select"} onClick={() => useEditor.getState().setTool("select")} data-testid="studio-select"><MousePointer2 className="size-4" /></IconButton>
        <IconButton label={t("game:studio.erase")} shortcut="E" active={tool === "erase"} onClick={() => useEditor.getState().setTool("erase")} data-testid="studio-erase"><Eraser className="size-4" /></IconButton>
        <IconButton label={t("game:studio.chargeUp")} shortcut="+" active={tool === "charge" && tools.step > 0} onClick={() => tools.charge(1)} data-testid="studio-charge-up"><CirclePlus className="size-4" /></IconButton>
        <IconButton label={t("game:studio.chargeDown")} shortcut="−" active={tool === "charge" && tools.step < 0} onClick={() => tools.charge(-1)} data-testid="studio-charge-down"><CircleMinus className="size-4" /></IconButton>
        <Popover.Root open={rings} onOpenChange={setRings}>
          <Popover.Trigger asChild>
            <IconButton label={t("game:studio.templates")} data-testid="studio-templates"><Hexagon className="size-4" /></IconButton>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side={side ? "left" : "top"} sideOffset={10} collisionPadding={12} className="game-sheet z-40 max-h-[var(--radix-popover-content-available-height)] w-[min(24rem,calc(100vw-24px))] overflow-y-auto rounded-lg bg-surface-1 p-3 shadow-3 hairline">
              <p className="mb-2 text-xs text-ink-3">{t("game:studio.templatesNote")}</p>
              <div className="grid grid-cols-4 gap-1.5 max-[359px]:grid-cols-3">
                {templates().map((template) => (
                  <button
                    key={template.key}
                    type="button"
                    onClick={() => {
                      bridge.insert(template);
                      setRings(false);
                    }}
                    className="rounded-sm p-1.5 text-2xs text-ink-2 hover:bg-surface-3 hover:text-ink"
                    data-testid={`ring-${template.key}`}
                  >
                    <TemplatePicture template={template} />
                    {t(`game:template.${template.key}`)}
                  </button>
                ))}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <IconButton label={t("game:studio.fill")} shortcut="F" disabled={empty} onClick={() => bridge.addHydrogens()} className="font-mono text-xs font-semibold disabled:opacity-40" data-testid="studio-fill">+H</IconButton>
        <IconButton label={t("game:studio.relax")} shortcut="R" active={relaxing} disabled={empty} onClick={() => bridge.relax()} className="disabled:opacity-40" data-testid="studio-relax"><Waves className="size-4" /></IconButton>
        <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
        <IconButton label={t("game:studio.undo")} shortcut="Ctrl Z" disabled={!canUndo} onClick={() => bridge.undoEdit()} className="disabled:opacity-40" data-testid="studio-undo"><Undo2 className="size-4" /></IconButton>
        <IconButton label={t("game:studio.redo")} shortcut="Ctrl Y" disabled={!canRedo} onClick={() => bridge.redoEdit()} className="disabled:opacity-40" data-testid="studio-redo"><Redo2 className="size-4" /></IconButton>
        <IconButton label={t("game:studio.clear")} disabled={empty} onClick={() => bridge.clear()} className="disabled:opacity-40" data-testid="studio-clear"><Trash2 className="size-4" /></IconButton>
      </div>

      <div className={cx(side ? "sticky bottom-0 z-10 -mx-2 mt-auto bg-surface-1 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1" : "contents")}>
        <button
          type="button"
          onClick={onSynthesize}
          disabled={busy}
          aria-busy={busy || undefined}
          data-ready={ready}
          className={cx("synthesize game-display flex h-12 items-center justify-center gap-2.5 whitespace-nowrap rounded-xl px-6 text-md short:h-10", side ? "w-full" : "ms-auto max-md:w-full lg:max-2xl:row-span-2 lg:max-2xl:row-start-1 lg:max-2xl:col-start-2", beckon === "synthesize" && "beckon")}
          data-testid="synthesize"
        >
          <Sparkles className="size-5" aria-hidden="true" />
          {t("game:studio.synthesize")}
          <span className="max-md:hidden low:hidden"><Kbd>{t("game:studio.spaceKey")}</Kbd></span>
        </button>
      </div>
      <PeriodicDialog
        open={table}
        onOpenChange={setTable}
        current={element}
        onPick={(symbol) => {
          pick(symbol);
          setTable(false);
        }}
      />
    </div>
  );
}
