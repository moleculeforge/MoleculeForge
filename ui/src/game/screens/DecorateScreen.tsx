/** Arranging one's own Cozy Lab, and looking around in someone else's. */
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Link2, Plus, RotateCw, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cx, IconButton, inputClass } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { LAB_EXTENT, LAB_LIMIT, type LabItem, type LabLayout, type LabVisit } from "@shared/api.ts";
import { COSMETIC_IDS, COSMETICS, type CosmeticId, laureateStars } from "@shared/rewards.ts";
import { freeSpot } from "../lab/arrange";
import { CosmeticIcon, sourceOf } from "../lab/cosmetics";
import { LabStage } from "../lab/LabStage";
import { shownLayout } from "../lab/room";
import { catalog, nameOf } from "../lib/chem";
import { attempt, cheer, errorMessage } from "../lib/say";
import { search } from "../lib/search";
import { audio } from "../state/audio";
import { go, remote, saveLab, useGame } from "../state/game";
import { LazyMolecule } from "../ui/LazyMolecule";
import { Avatar, Waiting } from "../ui/parts";
import { Shell } from "../ui/Shell";

/** Address of a lab for others to open. */
const linkTo = (handle: string): string => new URL(`/#play/lab/${encodeURIComponent(handle)}`, window.location.origin).href;

function Visit({ handle }: { handle: string }) {
  const { t, i18n } = useTranslation();
  const theme = useGame((s) => s.theme);
  const [lab, setLab] = useState<LabVisit | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    setLab(null);
    setProblem(null);
    const server = remote();
    if (!server) setProblem(t("game:visit.offline"));
    else server.visitLab(handle).then((v) => here && setLab(v), (e: unknown) => here && setProblem(errorMessage(e)));
    return () => {
      here = false;
    };
  }, [handle, t]);
  return (
    <Shell
      title={t("game:visit.title", { handle: lab?.handle ?? handle })}
      scroll={false}
      backdrop={lab ? <LabStage layout={shownLayout(lab.layout, [])} theme={theme} mascot label={t("game:visit.scene", { handle: lab.handle })} className="!absolute inset-0" /> : undefined}
    >
      {problem && (
        <div className="grid h-full place-items-center" data-testid="visit-problem"><div className="text-center"><p className="text-md text-ink-2">{problem}</p><Button className="mt-3" onClick={() => go("hub")}>{t("game:victory.home")}</Button></div></div>
      )}
      {lab && (
        <div className="glass absolute bottom-20 start-6 flex items-center gap-4 rounded-xl p-4 max-md:bottom-3 max-md:start-3 max-md:end-3 low:bottom-2 low:end-auto low:start-3 low:gap-3 low:p-2.5" data-testid="visit" data-handle={lab.handle}>
          <Avatar handle={lab.handle} frame={lab.frame} size={56} />
          <div className="min-w-0 text-sm">
            <p className="game-display truncate text-lg text-ink">{lab.handle}</p>
            {lab.school && <p className="truncate text-ink-2">{lab.school}</p>}
            <p className="text-ink-3">{t("game:visit.molecules", { count: lab.molecules, total: formatNumber(lab.molecules, i18n.language, 0) })}</p>
            {laureateStars(lab.laureateMonths) > 0 && <p className="text-gold">{t("game:profile.stars", { months: lab.laureateMonths })}</p>}
          </div>
        </div>
      )}
    </Shell>
  );
}

const STEP = 0.25;
const TURN = Math.PI / 8;
const inside = (v: number) => Math.round(Math.max(-LAB_EXTENT + 0.3, Math.min(LAB_EXTENT - 0.3, v)) * 100) / 100;

function Editor() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [saved, codex, theme, skin, profile, online] = [useGame((s) => s.lab), useGame((s) => s.codex), useGame((s) => s.theme), useGame((s) => s.skin), useGame((s) => s.profile), useGame((s) => s.service.online)];
  const molecules = useMemo(() => codex?.cards.flatMap((c) => c.key ?? []) ?? [], [codex]);
  const [draft, setDraft] = useState<LabLayout>(() => shownLayout(saved, molecules));
  const [chosen, setChosen] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const owned = new Set<CosmeticId>(codex?.owned ?? []);
  const entries = useMemo(() => search(molecules.map((k) => catalog.get(k)!), query), [molecules, query]);
  const nameOfItem = (i: LabItem) => (i.item === "TERRARIUM" ? t("game:decorate.terrariumOf", { name: nameOf(i.molecule ?? "", lang) }) : t(`game:cosmetic.${i.item}`));

  const change = (items: readonly LabItem[]) => {
    setDraft((d) => ({ ...d, items }));
    setDirty(true);
  };
  const patch = (index: number, next: Partial<LabItem>) => change(draft.items.map((it, i) => (i === index ? { ...it, ...next } : it)));
  const add = (item: LabItem["item"], molecule?: string) => {
    if (draft.items.length >= LAB_LIMIT) return;
    change([...draft.items, { item, ...(molecule ? { molecule } : {}), ...freeSpot(draft.items), turn: 0 }]);
    setChosen(draft.items.length);
    audio.play({ kind: "sticker" });
  };
  const save = () => {
    setBusy(true);
    attempt(async () => {
      try {
        await saveLab(draft);
        setDirty(false);
        cheer(t("game:decorate.saved"));
      } finally {
        setBusy(false);
      }
    });
  };
  const item = chosen === null ? undefined : draft.items[chosen];
  const nudge = (dx: number, dz: number) => item && patch(chosen!, { x: inside(item.x + dx), z: inside(item.z + dz) });
  const full = draft.items.length >= LAB_LIMIT;
  const furniture = COSMETIC_IDS.filter((id) => COSMETICS[id].kind === "decor");

  return (
    <Shell
      title={t("game:decorate.title")}
      scroll={false}
      tools={
        <>
          {online && profile && <Button size="sm" variant="ghost" icon={<Link2 className="size-3.5" />} onClick={() => attempt(async () => (await navigator.clipboard.writeText(linkTo(profile.handle)), cheer(t("game:decorate.copied"))))} data-testid="copy-link"><span className="max-md:sr-only">{t("game:decorate.copy")}</span></Button>}
          <Button size="sm" variant="primary" onClick={save} loading={busy} disabled={!dirty} data-testid="save-lab">{t("game:decorate.save")}</Button>
        </>
      }
    >
      <div className="flex h-full max-md:flex-col md:pt-3 low:flex-row low:pt-0" data-testid="decorate" data-items={draft.items.length}>
        <div className="relative min-h-0 min-w-0 flex-1">
          <LabStage
            layout={draft}
            theme={theme}
            skin={skin}
            near
            label={t("game:decorate.scene")}
            className="!absolute inset-0"
            selected={chosen}
            onSelect={setChosen}
            onMove={(index, x, z, done) => {
              if (done) patch(index, { x, z });
            }}
          />
          <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3 max-md:top-2">
            {item ? (
              <div className="glass pointer-events-auto flex flex-wrap items-center justify-center gap-1 rounded-xl px-3 py-1.5" role="toolbar" aria-label={nameOfItem(item)} data-testid="item-tools">
                <span className="game-display me-2 max-w-48 truncate text-sm text-ink">{nameOfItem(item)}</span>
                <IconButton size="sm" label={t("game:decorate.left")} onClick={() => nudge(-STEP, 0)}><ArrowLeft className="size-4" /></IconButton>
                <IconButton size="sm" label={t("game:decorate.back")} onClick={() => nudge(0, -STEP)}><ArrowUp className="size-4" /></IconButton>
                <IconButton size="sm" label={t("game:decorate.front")} onClick={() => nudge(0, STEP)}><ArrowDown className="size-4" /></IconButton>
                <IconButton size="sm" label={t("game:decorate.right")} onClick={() => nudge(STEP, 0)} data-testid="item-right"><ArrowRight className="size-4" /></IconButton>
                <IconButton size="sm" label={t("game:decorate.turn")} onClick={() => patch(chosen!, { turn: (item.turn + TURN) % (2 * Math.PI) })} data-testid="item-turn"><RotateCw className="size-4" /></IconButton>
                <IconButton
                  size="sm"
                  label={t("game:decorate.remove")}
                  onClick={() => {
                    change(draft.items.filter((_i, k) => k !== chosen));
                    setChosen(null);
                  }}
                  data-testid="item-remove"
                >
                  <Trash2 className="size-4" />
                </IconButton>
                <IconButton size="sm" label={t("game:decorate.done")} onClick={() => setChosen(null)}><Check className="size-4" /></IconButton>
              </div>
            ) : <p className="glass rounded-full px-4 py-1.5 text-center text-sm text-ink-2">{t("game:decorate.hint")}</p>}
          </div>
        </div>
        <aside className="glass flex min-h-0 w-80 shrink-0 flex-col overflow-hidden rounded-s-xl max-md:h-[44%] max-md:w-full max-md:rounded-none max-md:border-x-0 md:max-xl:mb-20 xl:rounded-none xl:border-y-0 xl:border-e-0 low:mb-0 low:h-full low:w-[clamp(16rem,38vw,20rem)] low:rounded-none low:border-y-0 low:border-e-0 low:border-s" aria-label={t("game:decorate.box")}>
          <p className="flex items-baseline justify-between px-4 pt-4"><span className="game-display text-md text-ink">{t("game:decorate.box")}</span><span className={cx("text-xs tabular-nums", full ? "text-warning" : "text-ink-3")}>{t("game:decorate.count", { count: draft.items.length, limit: LAB_LIMIT })}</span></p>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-2">
            <ul>
              {furniture.map((id) => {
                const mine = owned.has(id);
                return (
                  <li key={id}>
                    <button type="button" disabled={!mine || full} onClick={() => add(id)} className="flex w-full items-center gap-3 rounded px-2 py-1.5 text-start text-sm enabled:hover:bg-surface-2" data-testid={`add-${id}`}>
                      <CosmeticIcon id={id} className={cx("size-4 shrink-0", mine ? "text-accent" : "text-ink-3")} />
                      <span className="min-w-0 flex-1 leading-5"><span className={mine ? "text-ink" : "text-ink-2"}>{t(`game:cosmetic.${id}`)}</span>{!mine && <span className="block text-xs leading-4 text-ink-3">{sourceOf(id, t)}</span>}</span>
                      {mine && <Plus className="size-4 text-ink-3" aria-hidden="true" />}
                    </button>
                  </li>
                );
              })}
            </ul>
            <h2 className="game-display mt-4 px-2 text-md text-ink">{t("game:decorate.terrariums")}</h2>
            {molecules.length === 0 ? <p className="px-2 py-1 text-sm text-ink-3">{t("game:decorate.noMolecules")}</p> : (
              <>
                <label className="relative mx-2 mt-1.5 block">
                  <span className="sr-only">{t("game:codex.search")}</span>
                  <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" aria-hidden="true" />
                  <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("game:codex.search")} className={cx(inputClass, "ps-8")} />
                </label>
                <ul className="mt-2 grid grid-cols-3 gap-1">
                  {entries.map((e) => (
                    <li key={e.key}>
                      <button type="button" disabled={full} onClick={() => add("TERRARIUM", e.key)} className="w-full rounded p-1.5 text-center enabled:hover:bg-surface-2" aria-label={t("game:decorate.addTerrarium", { name: nameOf(e.key, lang) })} data-testid={`terrarium-${e.key}`}>
                        <LazyMolecule molecule={e.key} className="mx-auto h-14 w-full" />
                        <span className="line-clamp-2 pt-0.5 text-2xs leading-[0.95rem] text-ink-2">{nameOf(e.key, lang)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </aside>
      </div>
    </Shell>
  );
}

export default function DecorateScreen() {
  const { t } = useTranslation();
  const visiting = useGame((s) => s.visiting);
  const own = useGame((s) => s.profile?.handle);
  const known = useGame((s) => s.codex !== null);
  if (visiting && visiting !== own) return <Visit handle={visiting} />;
  // Terrariums need the list of discovered molecules, which has to have arrived first.
  return known ? <Editor /> : <Shell title={t("game:decorate.title")}><Waiting /></Shell>;
}
