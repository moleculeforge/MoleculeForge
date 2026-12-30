/** One molecule of the Codex: turning in 3D once it has been built, face down until then. */
import { FlaskConical, Sprout } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { Dialog } from "@/design-system/overlays";
import { Button, inputClass } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { useApp } from "@/state/app";
import type { ChemistTip } from "@shared/api.ts";
import { displayFormula } from "@shared/canonical.ts";
import type { CatalogEntry } from "@shared/catalog.ts";
import { MAX_TIP } from "@shared/identity.ts";
import { withTerrarium } from "../lab/arrange";
import { catalog, factOf, nameOf, structureOf } from "../lib/chem";
import { attempt, cheer } from "../lib/say";
import { MoleculeStage } from "../scene/MoleculeStage";
import { play, refreshCodex, remote, saveLab, useGame } from "../state/game";
import { useSeason } from "../state/season";
import { CardCover, CardFrame } from "./MoleculeCard";
import { BandTag } from "./parts";

/** Chemists of the last podium leave their notes on molecules from this band up. */
const TIP_BAND = 6;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5">
      <dt className="w-32 shrink-0 text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

function Tips({ entry, tips, discovered }: { entry: CatalogEntry; tips: readonly ChemistTip[]; discovered: boolean }) {
  const { t } = useTranslation();
  const ceremony = useSeason((s) => s.ceremony);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const mayWrite = entry.band >= TIP_BAND && discovered && ceremony?.rewards.some((r) => r.key === "R09_CODEX_PRO_TIP_NOTE");
  if (tips.length === 0 && !mayWrite) return null;
  return (
    <section className="mt-4" aria-label={t("game:codex.tips")} data-testid="tips">
      <h3 className="game-display text-md text-ink">{t("game:codex.tips")}</h3>
      <ul className="mt-1.5 space-y-2">
        {tips.map((tip) => (
          <li key={tip.rank} className="border-s-2 border-gold ps-3 text-sm leading-5 text-ink">
            {tip.text}
            <span className="block text-xs text-ink-3">{t("game:codex.tipBy", { handle: tip.handle, rank: tip.rank, season: tip.season })}</span>
          </li>
        ))}
      </ul>
      {mayWrite && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            attempt(async () => {
              try {
                await remote()?.writeTip(entry.hash, text);
                await refreshCodex();
                setText("");
                cheer(t("game:codex.tipSaved"));
              } finally {
                setBusy(false);
              }
            });
          }}
        >
          <label htmlFor="tip" className="text-sm text-ink-2">{t("game:codex.tipWrite")}</label>
          <textarea id="tip" value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_TIP} rows={2} className={`${inputClass} mt-1 h-auto w-full py-2`} data-testid="tip-text" />
          <div className="mt-1.5 flex items-center justify-between">
            <span className="text-xs tabular-nums text-ink-3">{t("game:codex.tipLeft", { count: MAX_TIP - [...text].length })}</span>
            <Button type="submit" size="sm" variant="primary" loading={busy} disabled={!text.trim()} data-testid="tip-send">{t("game:codex.tipPost")}</Button>
          </div>
        </form>
      )}
    </section>
  );
}

export function MoleculeDetail({ molecule, onClose }: { molecule: string | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const codex = useGame((s) => s.codex);
  const lab = useGame((s) => s.lab);
  const skin = useGame((s) => s.skin);
  const letters = useGame((s) => s.letters);
  const [busy, setBusy] = useState(false);
  const entry = molecule ? catalog.get(molecule) : undefined;
  if (!entry) return null;
  const card = codex?.cards.find((c) => c.key === entry.key);
  const inLab = lab.items.some((i) => i.item === "TERRARIUM" && i.molecule === entry.key);
  const groups = Object.keys(entry.groups);
  const day = (iso: string) => new Date(iso).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric" });

  const build = () => {
    onClose();
    attempt(() => play({ mode: entry.album ? "STICKER_ALBUMS" : "RANKED_ARENA", target: entry.key }));
  };
  const display = () => {
    setBusy(true);
    attempt(async () => {
      try {
        const next = withTerrarium(lab, codex?.cards.flatMap((c) => c.key ?? []) ?? [], entry.key);
        if (!next) useApp.getState().pushToast({ tone: "info", title: t("game:victory.labFull") });
        else {
          await saveLab(next);
          cheer(t("game:victory.inLabTitle"), t("game:victory.inLabBody", { name: nameOf(entry.key, lang) }));
        }
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={<span className="game-display text-xl">{nameOf(entry.key, lang)}</span>}
      description={nameOf(entry.key, lang.startsWith("th") ? "en" : "th")}
      width="lg"
      footer={
        <>
          {card && <Button icon={<Sprout className="size-4" />} onClick={display} disabled={inLab} loading={busy} data-testid="detail-to-lab">{t(inLab ? "game:victory.alreadyInLab" : "game:victory.toLab")}</Button>}
          <Button variant="primary" icon={<FlaskConical className="size-4" />} onClick={build} data-testid="detail-build">{t(card ? "game:codex.buildAgain" : "game:codex.build")}</Button>
        </>
      }
    >
      <div className="flex gap-6 max-md:flex-col max-md:items-center" data-testid="molecule-detail" data-molecule={entry.key}>
        <div className="h-72 w-56 shrink-0">
          {card ? (
            <CardFrame band={entry.band}><MoleculeStage snapshot={structureOf(entry.key)!} id={entry.key} skin={skin} letters={letters} label={t("game:codex.stage", { name: nameOf(entry.key, lang) })} className="size-full" /></CardFrame>
          ) : <CardCover band={entry.band} />}
        </div>
        <div className="min-w-0 flex-1 self-stretch">
          <p className="max-w-prose text-md leading-6 text-ink" data-testid="fact">{card ? factOf(entry, lang) : t("game:codex.locked")}</p>
          <dl className="mt-3 divide-y divide-line text-sm">
            <Row label={t("game:codex.score")}><span className="flex items-center gap-3"><span className="game-display text-lg tabular-nums">{entry.score}</span><BandTag band={entry.band} /></span></Row>
            {card && <Row label={t("game:codex.best")}>{t("game:codex.bestValue", { best: card.best, count: card.timesBuilt, date: day(card.discoveredAt) })}</Row>}
            <Row label={t("game:drawer.formula")}><Formula value={displayFormula(entry.formula)} className="font-mono" /></Row>
            <Row label={t("game:drawer.mass")}>{t("game:codex.mass", { mass: formatNumber(entry.mw, lang, 3) })}</Row>
            <Row label={t("game:codex.iupac")}><span lang="en">{entry.iupac}</span></Row>
            {groups.length > 0 && <Row label={t("game:drawer.groups")}>{groups.map((g) => t(`game:group.${g}`)).join(", ")}</Row>}
            {entry.album && <Row label={t("game:codex.album")}>{t(`game:album.${entry.album}`)}</Row>}
          </dl>
          <Tips entry={entry} tips={codex?.tips[entry.key] ?? []} discovered={card !== undefined} />
        </div>
      </div>
    </Dialog>
  );
}
