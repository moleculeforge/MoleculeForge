/**
 * The build palette: rings, functional groups and biomolecule building blocks to add in the 3D view
 * (or the sketch), each with force-field geometry. Choosing one arms the fragment tool; the larger
 * drawing underneath shows the atom it attaches by, and any atom holding a hydrogen can be chosen
 * instead (2-, 3- or 4-pyridyl, for example).
 */
import { Search, X } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton, Segmented, cx } from "@/design-system/primitives";
import type { Molecule } from "@/ipc/schema";
import { elementInk } from "@/lib/chemistry";
import { bondSegments, bounds, labelled, neighbours } from "@/lib/depict";
import { fragmentAttachDirection, fragmentSketch, leavingHydrogenOf } from "@/lib/build3d";
import { joinSentences, nameInSentence } from "@/lib/i18n";
import { hyphenated, nameParts } from "@/lib/breaks";
import type { Vec2 } from "@/lib/molecule";
import { searchable } from "@/lib/search";
import { useEditor } from "@/state/editor";
import { fragmentName } from "./build";
import { attachableAtoms, FRAGMENT_CATEGORIES, FRAGMENTS_3D, type FragmentCategory, fragment3D, type LibraryFragment } from "./fragments3d";

/** The heavy atoms of a fragment as a molecule, for the shared 2D depiction code. */
function heavyMolecule(f: LibraryFragment): Molecule {
  return {
    id: f.key,
    name: f.key,
    formula: "",
    atoms: f.atoms.slice(0, f.heavy).map((a, i) => ({ i, el: a.el, x: 0, y: 0, z: 0, charge: a.charge, isotope: null, hCount: null })),
    bonds: f.bonds.filter((b) => b.a < f.heavy && b.b < f.heavy).map((b) => ({ ...b, stereo: "none" as const })),
    props: {},
    meta: { smiles: f.smiles, inchi: "", inchikey: "", category: "", source: "prebuilt", created: "", stereo: "" },
  };
}

/** The atom the fragment attaches by: the default one, or the chosen atom. */
function attachAtomOf(f: LibraryFragment, chosen: number | null): number {
  if (chosen !== null) return chosen;
  const b = f.bonds.find((x) => x.a === f.attach || x.b === f.attach)!;
  return b.a === f.attach ? b.b : b.a;
}

function FragmentDrawing({
  f,
  attach,
  onPick,
  className,
}: {
  f: LibraryFragment;
  /** The fragment atom it attaches by. */
  attach: number;
  /** Make the attachable atoms choosable. */
  onPick?: (atom: number) => void;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const drawing = useMemo(() => {
    const sketch = fragmentSketch(f) ?? [];
    const molecule = heavyMolecule(f);
    const layout = sketch.slice(0, f.heavy);
    const leaving = attach === attachAtomOf(f, null) ? f.attach : (leavingHydrogenOf(f, attach) ?? f.attach);
    const dir = fragmentAttachDirection(f, sketch, attach, leaving);
    const from = layout[attach]!;
    const stub: [Vec2, Vec2] = [from, [from[0] + dir[0] * 1.1, from[1] + dir[1] * 1.1]];
    const box = bounds([...layout, stub[1]]);
    const pad = 0.75;
    return {
      molecule,
      layout,
      stub,
      segments: bondSegments(molecule, layout, false),
      near: neighbours(molecule),
      viewBox: `${box.minX - pad} ${box.minY - pad} ${box.maxX - box.minX + 2 * pad} ${box.maxY - box.minY + 2 * pad}`,
    };
  }, [f, attach]);
  const choosable = onPick ? new Set(attachableAtoms(f)) : null;
  const key = (atom: number) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onPick?.(atom);
    }
  };
  return (
    <svg viewBox={drawing.viewBox} className={cx("text-ink", className)} aria-hidden={onPick ? undefined : true}>
      {drawing.segments.map((s, k) => (
        <line key={k} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke="currentColor" strokeWidth={0.11} strokeLinecap="round" />
      ))}
      <line
        x1={drawing.stub[0][0]}
        y1={drawing.stub[0][1]}
        x2={drawing.stub[1][0]}
        y2={drawing.stub[1][1]}
        className="text-accent"
        stroke="currentColor"
        strokeWidth={0.11}
        strokeDasharray="0.18 0.14"
      />
      <circle cx={drawing.stub[1][0]} cy={drawing.stub[1][1]} r={0.16} className="fill-accent" />
      {drawing.molecule.atoms.map((a, i) => {
        const p = drawing.layout[i]!;
        const label = labelled(drawing.molecule, i, false, drawing.near) ? (a.charge ? `${a.el}${a.charge > 0 ? "+" : "−"}` : a.el) : null;
        const pickable = choosable?.has(i);
        return (
          <g key={i}>
            {label && (
              <text x={p[0]} y={p[1]} textAnchor="middle" dominantBaseline="central" fontSize={0.62} fontWeight={600} className={cx("fill-current", elementInk(a.el))}>
                {label}
              </text>
            )}
            {pickable && (
              <circle
                cx={p[0]}
                cy={p[1]}
                r={0.42}
                role="button"
                tabIndex={0}
                aria-label={t("build.attachBy", { n: i + 1, element: nameInSentence(t(`elements:element.${a.el}`), i18n.language) })}
                aria-pressed={attach === i}
                data-testid={`attach-atom-${i}`}
                onClick={() => onPick?.(i)}
                onKeyDown={key(i)}
                className={cx(
                  "cursor-pointer outline-none transition-colors duration-1 focus-visible:stroke-accent",
                  attach === i ? "fill-accent/35 stroke-accent" : "fill-transparent stroke-ink-3/50 hover:fill-accent/20",
                )}
                strokeWidth={0.06}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** A fragment's name under its drawing, continued in the next line between its parts where it is too long for one. */
function FragmentCaption({ name }: { name: string }) {
  const parts = nameParts(name);
  return (
    <span className="line-clamp-3 w-full text-2xs leading-4 text-ink-2 [overflow-wrap:break-word]">
      {hyphenated(name)
        ? parts.join("\u00ad")
        : parts.map((part, i) => (
            <span key={i} className="inline-block max-w-full">
              {part}
            </span>
          ))}
    </span>
  );
}

export function BuildPalette({ className, onClose, onChosen }: { className?: string; onClose?: () => void; onChosen?: () => void }) {
  const { t } = useTranslation();
  const tool = useEditor((s) => s.tool);
  const fragment = useEditor((s) => s.fragment);
  const fragmentAtom = useEditor((s) => s.fragmentAtom);
  const [category, setCategory] = useState<FragmentCategory>("rings");
  const [query, setQuery] = useState("");
  const q = searchable(query);
  // Search matches the name in the interface language, or the English key.
  const list = useMemo(
    () =>
      q
        ? FRAGMENTS_3D.filter((f) => searchable(t(`build.fragment.${f.key}`)).includes(q) || searchable(f.key).includes(q))
        : FRAGMENTS_3D.filter((f) => f.category === category),
    [q, category, t],
  );
  const chosen = tool === "fragment" && fragment ? fragment3D(fragment) : undefined;
  const attach = chosen ? attachAtomOf(chosen, fragmentAtom) : 0;

  return (
    <section aria-label={t("build.palette")} data-testid="build-palette" className={cx("flex min-h-0 flex-col gap-2 bg-surface-1 p-3", className)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-2xs font-semibold uppercase tracking-wide text-ink-3">{t("build.palette")}</h2>
        {onClose && (
          <IconButton size="sm" label={t("action.close")} onClick={onClose} data-testid="build-palette-close">
            <X className="size-3.5" />
          </IconButton>
        )}
      </div>
      <label className="relative block">
        <span className="sr-only">{t("build.search")}</span>
        <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("build.search")}
          className="h-8 w-full rounded bg-surface-2 ps-7 pe-2 text-sm text-ink hairline placeholder:text-ink-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          data-testid="build-search"
        />
      </label>
      {!q && (
        <Segmented
          size="sm"
          label={t("build.categories")}
          value={category}
          onChange={setCategory}
          options={FRAGMENT_CATEGORIES.map((c) => ({ value: c, label: t(`build.category.${c}`) }))}
        />
      )}
      <ul className="grid min-h-0 grid-cols-3 gap-1 overflow-y-auto pe-0.5" aria-label={q ? t("build.results") : t(`build.category.${category}`)}>
        {list.map((f) => {
          const on = tool === "fragment" && fragment === f.key;
          return (
            <li key={f.key}>
              <button
                type="button"
                aria-label={fragmentName(f)}
                aria-pressed={on}
                onClick={() => {
                  useEditor.getState().setFragment(f.key);
                  onChosen?.();
                }}
                title={fragmentName(f)}
                data-testid={`fragment-${f.key}`}
                className={cx(
                  "flex h-full w-full flex-col items-center gap-0.5 rounded px-0.5 py-1 text-center transition-colors duration-1",
                  on ? "bg-accent-soft hairline" : "hover:bg-surface-3",
                )}
              >
                <FragmentDrawing f={f} attach={attachAtomOf(f, null)} className="h-10 w-full" />
                <FragmentCaption name={fragmentName(f)} />
              </button>
            </li>
          );
        })}
        {!list.length && <li className="col-span-3 py-3 text-center text-xs text-ink-3">{t("build.noMatch", { query })}</li>}
      </ul>
      {chosen ? (
        <div className="space-y-1.5 border-t border-line pt-2" data-testid="fragment-attach">
          <p className="text-xs font-semibold text-ink">{fragmentName(chosen)}</p>
          <FragmentDrawing
            f={chosen}
            attach={attach}
            onPick={(atom) => useEditor.getState().setFragment(chosen.key, atom === attachAtomOf(chosen, null) ? null : atom)}
            className="h-28 w-full"
          />
          <p className="text-2xs leading-4 text-ink-3">
            {joinSentences(fragmentAtom === null ? t("build.attachDefault") : t("build.attachChosen", { n: attach + 1 }), t("build.attachHint"))}
          </p>
          <p className="text-2xs leading-4 text-ink-3">{t("build.hint.fragment")}</p>
        </div>
      ) : (
        <p className="border-t border-line pt-2 text-2xs leading-4 text-ink-3">{t("build.hint.palette")}</p>
      )}
    </section>
  );
}
