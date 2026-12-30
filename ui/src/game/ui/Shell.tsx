/** The frame around the game's pages: a floating dock to get about, and one row of tools. */
import { BookOpen, FlaskConical, House, LogIn, PenTool, Trophy } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, cx } from "@/design-system/primitives";
import { useApp } from "@/state/app";
import { attempt } from "../lib/say";
import { go, openAuth, play, type Screen, useGame } from "../state/game";
import { Avatar, Stardust } from "./parts";
import { SettingsMenu } from "./SettingsMenu";

const PAGES: readonly { id: Screen; icon: typeof House }[] = [{ id: "hub", icon: House }, { id: "studio", icon: FlaskConical }, { id: "codex", icon: BookOpen }, { id: "arena", icon: Trophy }];

/** Bottom bar on phones, a pill at the bottom of the stage elsewhere. */
function PageDock() {
  const { t } = useTranslation();
  const screen = useGame((s) => s.screen);
  return (
    <nav className="glass z-30 flex shrink-0 gap-1 max-md:justify-around max-md:border-x-0 max-md:border-b-0 max-md:px-2 max-md:pb-[env(safe-area-inset-bottom)] md:absolute md:bottom-4 md:start-1/2 md:-translate-x-1/2 md:rounded-full md:p-1.5 md:shadow-3 rtl:md:translate-x-1/2 low:static low:!translate-x-0 low:justify-around low:rounded-none low:border-x-0 low:border-b-0 low:p-0 low:pb-[env(safe-area-inset-bottom)] low:shadow-none" aria-label={t("game:nav.label")}>
      {PAGES.map(({ id, icon: Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => (id === "studio" ? attempt(() => play({ mode: "ZEN_SANDBOX" })) : go(id))}
          aria-current={screen === id ? "page" : undefined}
          className={cx("flex items-center gap-2 text-sm transition-colors duration-1 max-md:flex-1 max-md:flex-col max-md:gap-0.5 max-md:py-1.5 max-md:text-2xs md:h-10 md:rounded-full md:px-4 low:h-10 low:flex-1 low:flex-row low:justify-center low:gap-2 low:rounded-none low:py-0 low:text-sm", screen === id ? "text-accent md:bg-accent-soft low:bg-transparent" : "text-ink-2 hover:text-ink md:hover:bg-surface-3")}
          data-testid={`game-nav-${id}`}
        >
          <Icon className="size-5 md:size-4" aria-hidden="true" />
          {t(`game:nav.${id}`)}
        </button>
      ))}
    </nav>
  );
}

export function AccountButton({ narrow = false }: { narrow?: boolean }) {
  const { t } = useTranslation();
  const profile = useGame((s) => s.profile);
  const online = useGame((s) => s.service.online);
  const stardust = useGame((s) => s.codex?.stardust ?? 0);
  return (
    <>
      <Stardust amount={stardust} className={cx("px-1 text-sm", narrow && "max-md:hidden")} />
      {online && !profile && <Button size="sm" icon={<LogIn className="size-3.5" />} onClick={() => openAuth("signIn")} data-testid="sign-in"><span className="max-md:sr-only">{t("game:auth.signIn")}</span></Button>}
      <button type="button" onClick={() => go("profile")} className="game-compact flex items-center gap-2 rounded-full py-0.5 pe-3 ps-0.5 text-sm text-ink hover:bg-surface-3" data-testid="open-profile">
        <Avatar handle={profile?.handle ?? t("game:guest.name")} frame={profile?.frame ?? "DEFAULT"} size={36} />
        <span className="max-w-32 truncate max-md:sr-only">{profile?.handle ?? t("game:guest.name")}</span>
      </button>
    </>
  );
}

/** Back to the simulator's own workspace. */
export function WorkbenchButton({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  return <Button size="sm" variant="ghost" className={className} icon={<PenTool className="size-3.5" />} onClick={() => useApp.getState().setView("build")} data-testid="to-workbench"><span className="max-md:sr-only">{t("game:nav.workbench")}</span></Button>;
}

export function Shell({ title, children, backdrop, scroll = true, tools, footer }: { title: string; children: ReactNode; backdrop?: ReactNode; scroll?: boolean; tools?: ReactNode; footer?: ReactNode }) {
  return (
    <div className="relative flex h-full flex-col">
      {backdrop}
      <header className="relative z-20 flex shrink-0 items-center gap-2 px-6 pt-4 max-md:px-4 max-md:pt-[calc(0.5rem+env(safe-area-inset-top))] low:pt-1 low:[padding-inline:max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))]">
        <h1 className="game-display min-w-0 truncate text-xl text-ink">{title}</h1>
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          {tools}
          {/* On a phone a page's own tools need the room of what every other page has too. */}
          <WorkbenchButton className={cx(Boolean(tools) && "max-md:hidden")} />
          <SettingsMenu />
          <AccountButton narrow={Boolean(tools)} />
        </div>
      </header>
      <main className={cx("relative z-10 min-h-0 flex-1", scroll ? "overflow-y-auto px-6 pb-24 pt-5 max-md:px-4 max-md:pb-6 low:pb-4 low:pt-2 low:[padding-inline:max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))]" : "overflow-hidden")}>{children}</main>
      {footer}
      <PageDock />
    </div>
  );
}
