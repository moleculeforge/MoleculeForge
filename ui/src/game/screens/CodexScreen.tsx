/** Screen 06: every molecule there is to find, in the order of the spectrum, and the eight albums that collect them. */
import * as Tabs from "@radix-ui/react-tabs";
import { Check, Search } from "lucide-react";
import { type CSSProperties, useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Formula } from "@/design-system/formula";
import { Button, cx, inputClass, Segmented } from "@/design-system/primitives";
import { useApp } from "@/state/app";
import { type Album, ALBUMS } from "@shared/albums.ts";
import type { CodexCard } from "@shared/api.ts";
import { displayFormula } from "@shared/canonical.ts";
import type { CatalogEntry } from "@shared/catalog.ts";
import { COSMETIC_IDS, COSMETICS, type CosmeticId } from "@shared/rewards.ts";
import { CosmeticIcon, isInUse, putToUse } from "../lab/cosmetics";
import { catalog, nameOf } from "../lib/chem";
import { attempt, cheer } from "../lib/say";
import { search } from "../lib/search";
import { audio } from "../state/audio";
import { go, useGame } from "../state/game";
import { LazyMolecule } from "../ui/LazyMolecule";
import { MoleculeDetail } from "../ui/MoleculeDetail";
import { bandColor } from "../ui/parts";
import { Shell } from "../ui/Shell";

const useView = create<{ tab: "molecules" | "albums"; open: string | null }>(() => ({ tab: "molecules", open: null }));
const show = (open: string | null) => useView.setState({ open });
export function openAlbums(): void {
  useView.setState({ tab: "albums", open: null });
  go("codex");
}

const BANDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
const byScore = [...catalog.entries].sort((a, b) => a.score - b.score);

function Tile({ entry, card, lang }: { entry: CatalogEntry; card: CodexCard | undefined; lang: string }) {
  const { t } = useTranslation();
  const name = nameOf(entry.key, lang);
  return (
    <button type="button" onClick={() => show(entry.key)} aria-label={t(card ? "game:codex.tileBuilt" : "game:codex.tileOpen", { name, best: card?.best ?? 0 })} className="group flex w-full flex-col items-center rounded-lg p-2 text-center hover:bg-surface-2" data-testid={`tile-${entry.key}`} data-built={card !== undefined}>
      <LazyMolecule molecule={entry.key} hidden={!card} className="h-24 w-full transition-transform duration-3 group-hover:scale-105" />
      <span className={cx("mt-1.5 line-clamp-2 text-sm leading-[1.15rem]", card ? "text-ink" : "text-ink-3")}>{name}</span>
      <span className="mt-0.5 flex items-baseline gap-1.5 text-xs text-ink-3">
        <Formula value={displayFormula(entry.formula)} className="font-mono" />
        {card && <span className="tabular-nums text-gold">{card.best}</span>}
      </span>
    </button>
  );
}

function Molecules() {
  const { t, i18n } = useTranslation();
  const codex = useGame((s) => s.codex);
  const [query, setQuery] = useState("");
  const [bands, setBands] = useState<ReadonlySet<number>>(new Set());
  const [only, setOnly] = useState<"all" | "built" | "open">("all");
  const wanted = useDeferredValue(query);
  const cards = useMemo(() => new Map(codex?.cards.flatMap((c) => (c.key ? [[c.key, c] as const] : [])) ?? []), [codex]);
  const found = useMemo(() => search(byScore, wanted).filter((e) => (bands.size === 0 || bands.has(e.band)) && (only === "all" || (only === "built") === cards.has(e.key))), [wanted, bands, only, cards]);
  const uncharted = codex?.cards.filter((c) => c.key === null) ?? [];
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-3">
        <label className="relative w-80 max-md:w-full">
          <span className="sr-only">{t("game:codex.search")}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden="true" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("game:codex.search")} className={cx(inputClass, "h-10 w-full ps-9")} data-testid="codex-search" />
        </label>
        <div role="group" aria-label={t("game:codex.bands")} className="flex h-10 gap-0.5 overflow-hidden rounded max-md:w-full">
          {BANDS.map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={bands.has(b)}
              aria-label={t("game:gauge.band", { band: b })}
              onClick={() => setBands((now) => (now.has(b) ? new Set([...now].filter((x) => x !== b)) : new Set([...now, b])))}
              className={cx("game-compact grid w-9 place-items-end justify-center border-b-4 bg-surface-2 pb-1 font-mono text-sm transition-opacity duration-1 max-md:flex-1", bands.has(b) ? "bg-surface-3 text-ink" : bands.size > 0 ? "text-ink-3 opacity-60" : "text-ink-2 hover:bg-surface-3")}
              style={{ borderColor: bandColor(b) }}
              data-testid={`band-${b}`}
            >
              {b}
            </button>
          ))}
        </div>
        <Segmented value={only} onChange={setOnly} label={t("game:codex.show")} options={[{ value: "all", label: t("game:codex.all") }, { value: "built", label: t("game:codex.built") }, { value: "open", label: t("game:codex.open") }]} />
        <p className="text-sm tabular-nums text-ink-3" role="status">{t("game:codex.count", { count: found.length })}</p>
      </div>

      {found.length === 0 && <p className="max-w-prose text-md text-ink-2">{t("game:codex.nothing")}</p>}
      {BANDS.map((band) => {
        const entries = found.filter((e) => e.band === band);
        if (entries.length === 0) return null;
        return (
          <section key={band} className="relative mb-8 ps-5" style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${Math.ceil(entries.length / 7) * 168 + 36}px` }} aria-label={t("game:gauge.band", { band })}>
            <span className="absolute inset-y-0 start-0 w-1.5 rounded-full" style={{ background: bandColor(band) }} aria-hidden="true" />
            <h2 className="mb-2 flex items-baseline gap-3"><span className="game-display text-lg text-ink">{t("game:gauge.band", { band })}</span><span className="text-sm tabular-nums text-ink-3">{t("game:codex.bandCount", { found: entries.filter((e) => cards.has(e.key)).length, total: entries.length, from: band * 100 - 99, to: band * 100 })}</span></h2>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-1 max-md:grid-cols-2">
              {entries.map((entry) => <li key={entry.key}><Tile entry={entry} card={cards.get(entry.key)} lang={i18n.language} /></li>)}
            </ul>
          </section>
        );
      })}
      {uncharted.length > 0 && !wanted && only !== "open" && (
        <section className="mb-8" aria-label={t("game:codex.uncharted")}>
          <h2 className="game-display text-lg text-ink">{t("game:codex.uncharted")}</h2>
          <p className="mb-2 max-w-prose text-sm text-ink-3">{t("game:codex.unchartedNote")}</p>
          <ul className="flex flex-wrap gap-2">
            {uncharted.map((c) => <li key={c.hash} className="rounded bg-surface-2 px-3 py-1.5 text-sm text-ink"><Formula value={displayFormula(c.formula)} className="font-mono" /><span className="ms-2 tabular-nums text-gold">{c.best}</span></li>)}
          </ul>
        </section>
      )}
    </>
  );
}

/** The colour of each album's pages. */
const PAPER: Readonly<Record<string, string>> = {
  KITCHEN_PANTRY: "#e0a030", AROMA_GARDEN: "#d8679a", MEDICINE_CABINET: "#3fa37c", MOLECULES_OF_JOY: "#e8734a", COSMIC_ATMOSPHERES: "#6f7be0", IONIC_CRYSTALS: "#3aa6c4", BUILDING_BLOCKS: "#8bab3c", LEGENDARY_MACROMOLECULES: "#a573cf",
};

function Reward({ id, complete, left }: { id: CosmeticId; complete: boolean; left: number }) {
  const { t } = useTranslation();
  const [skin, lab, ambient, codex] = [useGame((s) => s.skin), useGame((s) => s.lab), useGame((s) => s.ambient), useGame((s) => s.codex)];
  const [busy, setBusy] = useState(false);
  const { kind } = COSMETICS[id];
  const molecules = codex?.cards.flatMap((c) => c.key ?? []) ?? [];
  const used = complete && isInUse(id, { skin, lab, ambient, molecules });
  return (
    <div className="flex items-center gap-2.5" data-testid={`reward-${id}`}>
      <span className={cx("grid size-9 shrink-0 place-items-center rounded-full", complete ? "bg-gold text-surface-1" : "bg-surface-1 text-ink-3")}><CosmeticIcon id={id} /></span>
      <span className="min-w-0 flex-1 text-sm leading-[1.15rem] text-ink">{t(`game:cosmetic.${id}`)}<span className="block text-xs text-ink-2">{complete ? t(`game:reward.kind.${kind}`) : t("game:codex.stickersLeft", { count: left })}</span></span>
      {complete && (
        <Button
          size="sm"
          variant={used ? "ghost" : "primary"}
          disabled={used}
          loading={busy}
          icon={used ? <Check className="size-3.5" /> : undefined}
          onClick={() => {
            setBusy(true);
            attempt(async () => {
              try {
                if (await putToUse(id, molecules)) {
                  audio.play({ kind: "sticker" });
                  cheer(t(`game:reward.done.${kind}`, { name: t(`game:cosmetic.${id}`) }));
                } else useApp.getState().pushToast({ tone: "info", title: t("game:victory.labFull") });
              } finally {
                setBusy(false);
              }
            });
          }}
          data-testid={`claim-${id}`}
        >
          {t(used ? "game:reward.inUse" : `game:reward.claim.${kind}`)}
        </Button>
      )}
    </div>
  );
}

function AlbumPage({ album, built }: { album: Album; built: ReadonlySet<string> }) {
  const { t, i18n } = useTranslation();
  const found = album.molecules.filter((m) => built.has(m)).length;
  const complete = found === album.molecules.length;
  const rewards = COSMETIC_IDS.filter((id) => COSMETICS[id].from === album.code);
  return (
    <section className="flex flex-col rounded-lg p-5" style={{ background: `color-mix(in srgb, ${PAPER[album.code]} 17%, hsl(var(--surface-1)))`, borderInlineStart: `10px solid ${PAPER[album.code]}` } as CSSProperties} aria-labelledby={`album-${album.code}`} data-testid={`album-${album.code}`} data-found={found}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`album-${album.code}`} className="game-display text-lg text-ink">{t(`game:album.${album.code}`)}</h2>
        <span className="whitespace-nowrap text-sm tabular-nums text-ink-2">{t("game:codex.progress", { found, total: album.molecules.length })}</span>
      </div>
      <ul className="my-4 grid flex-1 grid-cols-5 gap-x-1.5 gap-y-3 max-md:grid-cols-4">
        {album.molecules.map((m, i) => (
          <li key={m}>
            <button type="button" onClick={() => show(m)} className="sticker-slot flex w-full flex-col items-center" aria-label={t(built.has(m) ? "game:codex.sticker" : "game:codex.stickerMissing", { name: nameOf(m, i18n.language) })} data-testid={`sticker-${m}`} data-built={built.has(m)}>
              {built.has(m) ? (
                <span className="sticker grid size-[4.5rem] place-items-center p-2" style={{ transform: `rotate(${((i * 37) % 13) - 6}deg)` }}><LazyMolecule molecule={m} className="size-full" /></span>
              ) : (
                <span className="grid size-[4.5rem] place-items-center rounded-full border-2 border-dashed border-line-strong p-3"><LazyMolecule molecule={m} hidden className="size-full" /></span>
              )}
              <span className="mt-1 line-clamp-2 text-2xs leading-[0.95rem] text-ink-2">{nameOf(m, i18n.language)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="grid gap-2 border-t border-line pt-3">{rewards.map((id) => <Reward key={id} id={id} complete={complete} left={album.molecules.length - found} />)}</div>
    </section>
  );
}

function Albums() {
  const codex = useGame((s) => s.codex);
  const built = useMemo(() => new Set(codex?.cards.flatMap((c) => c.key ?? []) ?? []), [codex]);
  return <div className="grid grid-cols-2 gap-5 max-xl:grid-cols-1">{ALBUMS.map((a) => <AlbumPage key={a.code} album={a} built={built} />)}</div>;
}

export default function CodexScreen() {
  const { t } = useTranslation();
  const { tab, open } = useView();
  const tabClass = "game-display border-b-2 border-transparent px-1 pb-2 text-lg text-ink-3 hover:text-ink data-[state=active]:border-accent data-[state=active]:text-ink";
  return (
    <Shell title={t("game:nav.codex")}>
      <Tabs.Root value={tab} onValueChange={(v) => useView.setState({ tab: v as "molecules" | "albums" })} className="mx-auto max-w-7xl" data-testid="codex">
        <Tabs.List className="mb-5 flex gap-6" aria-label={t("game:nav.codex")}>
          <Tabs.Trigger value="molecules" className={tabClass} data-testid="tab-molecules">{t("game:codex.molecules")}</Tabs.Trigger>
          <Tabs.Trigger value="albums" className={tabClass} data-testid="tab-albums">{t("game:codex.albums")}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="molecules" className="outline-none"><Molecules /></Tabs.Content>
        <Tabs.Content value="albums" className="outline-none"><Albums /></Tabs.Content>
      </Tabs.Root>
      <MoleculeDetail molecule={open} onClose={() => show(null)} />
    </Shell>
  );
}
