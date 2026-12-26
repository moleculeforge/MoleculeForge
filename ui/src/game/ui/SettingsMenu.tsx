/** Look, language and sound, one tap away on every screen. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import { Check, Languages, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cx, IconButton, Segmented, Switch } from "@/design-system/primitives";
import { LOCALES, type LocaleCode } from "@/lib/i18n";
import { GAME_THEMES, type GameTheme } from "@shared/api.ts";
import { COSMETIC_IDS, oneOf } from "@shared/rewards.ts";
import { AMBIENTS } from "../audio/ambient";
import { type Ambient, setAmbient, setCalcMode, setLanguage, setLetters, setLevels, setTheme, useGame } from "../state/game";

/** Stage, panel and accent of each theme, for its swatch. */
const SWATCH: Readonly<Record<GameTheme, readonly [string, string, string]>> = {
  "quantum-midnight": ["#090D1A", "#24304f", "#38BDF8"],
  "cozy-botanical": ["#1A241E", "#3a5243", "#6EE7B7"],
  "daylight-studio": ["#E2E8F0", "#ffffff", "#0284C7"],
};

export function ThemeSwitch({ className }: { className?: string }) {
  const { t } = useTranslation();
  const theme = useGame((s) => s.theme);
  return (
    <div className={cx("flex gap-1.5", className)} role="radiogroup" aria-label={t("game:settings.theme")}>
      {GAME_THEMES.map((id) => {
        const [stage, panel, accent] = SWATCH[id];
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={theme === id}
            aria-label={t(`game:theme.${id}`)}
            title={t(`game:theme.${id}`)}
            onClick={() => setTheme(id)}
            className="game-compact relative h-8 w-11 overflow-hidden rounded border border-line-strong aria-checked:ring-2 aria-checked:ring-accent"
            style={{ background: stage }}
            data-testid={`theme-${id}`}
          >
            <span className="absolute inset-x-1.5 bottom-1 top-3 rounded-sm" style={{ background: panel }} />
            <span className="absolute start-1.5 top-1 size-1.5 rounded-full" style={{ background: accent }} />
          </button>
        );
      })}
    </div>
  );
}

/** The app's languages, each under its own name, as in the workbench. */
export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button type="button" className="flex h-9 items-center gap-2 rounded px-2.5 text-sm text-ink-2 hover:bg-surface-3 hover:text-ink data-[state=open]:bg-surface-3" aria-label={t("settings.language")} data-testid="game-language">
          <Languages className="size-4" aria-hidden="true" />
          {LOCALES.find((l) => l.code === i18n.language)?.label}
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content align="end" sideOffset={6} collisionPadding={8} className="glass z-50 max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] min-w-40 overflow-auto rounded-lg p-1 shadow-3">
          <Dropdown.RadioGroup value={i18n.language} onValueChange={(code) => void setLanguage(code as LocaleCode)}>
            {LOCALES.map((l) => (
              <Dropdown.RadioItem key={l.code} value={l.code} lang={l.code} className="flex cursor-pointer items-center justify-between gap-3 rounded-sm px-3 py-1.5 text-sm text-ink outline-none data-[highlighted]:bg-surface-3 data-[state=checked]:text-accent" data-testid={`game-language-${l.code}`}>
                {l.label}
                <Dropdown.ItemIndicator><Check className="size-4" aria-hidden="true" /></Dropdown.ItemIndicator>
              </Dropdown.RadioItem>
            ))}
          </Dropdown.RadioGroup>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function Level({ id, label, value, onChange }: { id: string; label: string; value: number; onChange: (value: number) => void }) {
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="w-20 shrink-0 text-sm text-ink-2">{label}</label>
      <input id={id} type="range" min={0} max={1} step={0.05} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-6 min-w-0 flex-1 accent-accent" data-testid={id} />
    </div>
  );
}

export function SettingsPanel() {
  const { t } = useTranslation();
  const effects = useGame((s) => s.effectsLevel);
  const music = useGame((s) => s.musicLevel);
  const ambient = useGame((s) => s.ambient);
  const calcMode = useGame((s) => s.calcMode);
  const letters = useGame((s) => s.letters);
  const owned = useGame((s) => s.codex?.owned);
  // Two of the soundscapes are rewards of the season pass.
  const scenes: Ambient[] = ["NONE", ...AMBIENTS.filter((a) => !oneOf(COSMETIC_IDS, a) || owned?.includes(a))];
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <ThemeSwitch />
        <LanguageSwitch />
      </div>
      <Switch id="game-letters" checked={letters} onChange={setLetters} label={t("game:settings.letters")} />
      <fieldset>
        <legend className="mb-1.5 text-xs text-ink-3">{t("game:settings.soundscape")}</legend>
        <div className="grid gap-0.5" role="radiogroup" aria-label={t("game:settings.soundscape")}>
          {scenes.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={ambient === id} onClick={() => setAmbient(id)} className="flex items-center justify-between rounded-sm px-2.5 py-1.5 text-start text-sm text-ink-2 hover:bg-surface-3 aria-checked:bg-accent-soft aria-checked:text-accent" data-testid={`ambient-${id}`}>
              {t(`game:ambient.${id}`)}
              {ambient === id && <Check className="size-4" aria-hidden="true" />}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="space-y-1">
        <Level id="level-music" label={t("game:settings.music")} value={music} onChange={(v) => setLevels(effects, v)} />
        <Level id="level-effects" label={t("game:settings.effects")} value={effects} onChange={(v) => setLevels(v, music)} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-ink-2">{t("game:settings.calcMode")}</span>
        <Segmented value={calcMode} onChange={setCalcMode} label={t("game:settings.calcMode")} options={[{ value: "VISUAL", label: t("game:settings.puzzles") }, { value: "PRO", label: t("game:settings.formulas") }]} />
      </div>
    </div>
  );
}

export function SettingsMenu({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <IconButton label={t("game:settings.title")} className={className} tooltipSide="bottom" data-testid="game-settings"><SlidersHorizontal className="size-4" /></IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} collisionPadding={12} aria-label={t("game:settings.title")} className="game-sheet z-50 max-h-[var(--radix-popover-content-available-height)] w-80 overflow-auto rounded-lg bg-surface-1 p-4 shadow-3 hairline">
          <SettingsPanel />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
