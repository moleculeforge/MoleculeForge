/** Application shell: navigation rail, header, views, assistant drawer, command palette, toasts. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { motion } from "framer-motion";
import { BookOpen, Bot, Command, FlaskConical, Gamepad2, Grid3x3, Languages, Library, Moon, PenTool, Sigma, Sun } from "lucide-react";
import { type ReactNode, Suspense, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Toaster } from "@/design-system/overlays";
import { Badge, IconButton, Kbd, TooltipProvider, cx } from "@/design-system/primitives";
import { IS_LITE } from "@/lib/edition";
import { errorText } from "@/lib/errors";
import { changeLanguage, LOCALES } from "@/lib/i18n";
import { composing, shortcutKey } from "@/lib/keys";
import { part } from "@/lib/part";
import { useApp, type View } from "@/state/app";
import { useEditor } from "@/state/editor";
import { AssistantPanel } from "../features/assistant/AssistantPanel";
import { CanvasView } from "../features/canvas/CanvasView";
import { LibraryView } from "../features/library/LibraryView";
import { PeriodicTableView } from "../features/periodic/PeriodicTableView";
import { QuantumView } from "../features/quantum/QuantumView";
import { SimulateView } from "../features/simulate/SimulateView";
import { CommandPalette } from "./CommandPalette";
import { ErrorBoundary } from "./ErrorBoundary";
import { newMoleculeWayOut, openMoleculeFile } from "../features/canvas/io";
import { openHelp } from "../features/manual/help";
import { AboutLite, StorageBanner, TrialBanner } from "./LiteNotice";
import { Logo } from "./Logo";
import { Onboarding } from "./Onboarding";

// The manual is its own chunk: its renderer and documents load the first time it is opened.
const ManualView = part(() => import("../features/manual/ManualView").then((m) => ({ default: m.ManualView })));
// So is the game: the workbench starts without it. It opens once its texts are there in the reader's language.
const GameApp = part(async () => {
  const [game, { loadStrings }] = await Promise.all([import("../game/GameApp"), import("../game/strings")]);
  await loadStrings();
  return game;
});

/** The views that show the open molecule. */
const MOLECULE_VIEWS = new Set<View>(["build", "simulate", "quantum"]);

/** ``phone: false``: not in the phone tab bar (the manual has a header button there instead). */
const NAV: { id: View; icon: ReactNode; key: string; phone?: false }[] = [
  { id: "build", icon: <PenTool className="size-5" />, key: "1" },
  { id: "elements", icon: <Grid3x3 className="size-5" />, key: "2" },
  { id: "library", icon: <Library className="size-5" />, key: "3" },
  { id: "simulate", icon: <FlaskConical className="size-5" />, key: "4" },
  { id: "quantum", icon: <Sigma className="size-5" />, key: "5" },
  { id: "manual", icon: <BookOpen className="size-5" />, key: "6", phone: false },
  { id: "play", icon: <Gamepad2 className="size-5" />, key: "7" },
];

function SidecarStatus() {
  const { t } = useTranslation();
  const sidecar = useApp((s) => s.sidecar);
  const error = useApp((s) => s.sidecarError);
  const progress = useApp((s) => s.engineProgress);
  const caps = useApp((s) => s.capabilities);
  const tone = sidecar === "ready" ? "success" : sidecar === "error" ? "danger" : "neutral";
  let label: string;
  if (sidecar === "ready") {
    label = IS_LITE
      ? t("status.liteReady")
      : caps
        ? caps.cpu.physicalCores
          ? t("status.ready", { device: caps.gpu.accelerated ? t("status.gpu") : t("status.cpu"), cores: caps.cpu.physicalCores })
          : t("status.readyDevice", { device: caps.gpu.accelerated ? t("status.gpu") : t("status.cpu") })
        : t("status.starting");
  } else if (sidecar === "starting" && IS_LITE) {
    label = t("status.liteStarting", { percent: Math.round(progress ?? 0) });
  } else {
    label = t(`status.${sidecar}`);
  }
  return (
    <Badge tone={tone} data-testid="engine-status" title={sidecar === "error" && error != null ? errorText(error) : label}>
      <span className={cx("size-1.5 rounded-full", sidecar === "ready" ? "bg-success" : sidecar === "error" ? "bg-danger" : "animate-pulse bg-ink-3")} />
      {/* Phones show the dot; the label stays for screen readers. */}
      <span className="max-md:sr-only">{label}</span>
    </Badge>
  );
}

export function App() {
  const { t, i18n } = useTranslation();
  const view = useApp((s) => s.view);
  const theme = useApp((s) => s.theme);
  const setView = useApp((s) => s.setView);
  const docName = useEditor((s) => s.doc.molecule.name);
  const dirty = useEditor((s) => s.dirty);

  const playing = view === "play";
  useEffect(() => {
    if (!playing) document.documentElement.dataset.theme = theme; // the game has looks of its own
  }, [theme, playing]);

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash.startsWith("#play")) setView("play");
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [setView]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Keys an input method is composing with are its own; AltGr (Ctrl and Alt on Windows) types characters.
      if (composing(e)) return;
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      const key = shortcutKey(e);
      const nav = mod ? NAV.find((item) => item.key === key) : undefined;
      if (nav) {
        e.preventDefault();
        setView(nav.id);
      } else if (useApp.getState().view === "play") {
        return; // the workbench's palette, assistant and files would act on the game's drawing
      } else if (mod && key === "k") {
        e.preventDefault();
        useApp.getState().setPaletteOpen(true);
      } else if (mod && key === "j") {
        e.preventDefault();
        useApp.getState().toggleAssistant();
      } else if (mod && key === "o") {
        e.preventDefault();
        void openMoleculeFile();
      } else if (e.key === "F1" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        openHelp();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setView]);

  if (playing) {
    return (
      <TooltipProvider>
        <ErrorBoundary area="play" recover={() => ({ label: t("nav.build"), run: () => setView("build") })}>
          <Suspense fallback={null}>
            <GameApp />
          </Suspense>
        </ErrorBoundary>
        <Toaster />
      </TooltipProvider>
    );
  }
  return (
    <TooltipProvider>
      {/* Desktop: a navigation rail on the left. Phones: a tab bar along the bottom. */}
      <div className="flex h-full max-md:flex-col">
        <nav
          className="flex w-min min-w-[68px] max-w-24 shrink-0 flex-col items-center gap-1 border-e border-line bg-surface-1 px-1 py-3 max-md:order-last max-md:h-[calc(3.5rem+env(safe-area-inset-bottom))] max-md:w-full max-md:min-w-0 max-md:max-w-none max-md:flex-row max-md:items-stretch max-md:gap-0 max-md:border-e-0 max-md:border-t max-md:px-1 max-md:py-0 max-md:pb-[env(safe-area-inset-bottom)]"
          aria-label={t("nav.label")}
        >
          <div className="mb-3 max-md:hidden">
            <Logo className="size-9" />
          </div>
          {NAV.map((item) => (
            <button
              key={item.id}
              onClick={() => setView(item.id)}
              aria-current={view === item.id ? "page" : undefined}
              data-testid={`nav-${item.id}`}
              className={cx(
                "group relative flex min-w-14 flex-col items-center gap-1 self-stretch rounded-lg py-2 text-2xs font-medium transition-colors duration-1 max-md:min-w-0 max-md:flex-1 max-md:justify-center max-md:rounded-none max-md:px-0.5 max-md:py-1",
                view === item.id ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-surface-3 hover:text-ink",
                item.phone === false && "max-md:hidden",
              )}
              title={`${t(`nav.${item.id}`)} (Ctrl+${item.key}${item.id === "manual" ? ", F1" : ""})`}
            >
              {view === item.id && (
                <motion.span
                  layoutId="nav-indicator"
                  className="absolute inset-y-2 start-0 w-0.5 rounded-full bg-accent max-md:inset-x-4 max-md:inset-y-auto max-md:top-0 max-md:h-0.5 max-md:w-auto"
                />
              )}
              {item.icon}
              <span className="max-w-full text-center max-md:leading-3">{t(`nav.${item.id}`)}</span>
            </button>
          ))}
          <div className="mt-auto flex flex-col items-center gap-1 max-md:mt-0 max-md:flex-1 max-md:justify-center">
            <IconButton label={t("nav.assistant")} shortcut="Ctrl J" tooltipSide="right" onClick={() => useApp.getState().toggleAssistant()} data-testid="nav-assistant">
              <Bot className="size-5" />
            </IconButton>
          </div>
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface-1 px-4 max-md:h-[calc(3rem+env(safe-area-inset-top))] max-md:gap-2 max-md:px-3 max-md:pt-[env(safe-area-inset-top)]">
            <h1 className="min-w-0 truncate text-sm font-semibold text-ink">
              <span className="max-md:hidden">{t("app.name")}</span>
              <span className="ms-2 font-normal text-ink-3 max-md:ms-0 max-md:font-semibold max-md:text-ink">
                {t(`nav.${view}`)}
                {view === "build" && <span className="max-md:font-normal max-md:text-ink-3">{` · ${docName || t("inspector.untitled")}${dirty ? " •" : ""}`}</span>}
              </span>
            </h1>
            <div className="ms-auto flex items-center gap-2">
              <SidecarStatus />
              <button
                onClick={() => useApp.getState().setPaletteOpen(true)}
                className="flex h-8 items-center gap-2 rounded bg-surface-2 px-2.5 text-xs text-ink-3 hover:text-ink hairline max-md:hidden"
                data-testid="open-palette"
              >
                <Command className="size-3.5" />
                {t("palette.trigger")}
                <Kbd>Ctrl K</Kbd>
              </button>
              <Dropdown.Root>
                <Dropdown.Trigger asChild>
                  <IconButton label={t("settings.language")} data-testid="language-menu">
                    <Languages className="size-4" />
                  </IconButton>
                </Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content align="end" sideOffset={6} className="z-50 min-w-40 rounded bg-surface-1 p-1 shadow-3 hairline">
                    {LOCALES.map((loc) => (
                      <Dropdown.Item
                        key={loc.code}
                        onSelect={() => void changeLanguage(loc.code)}
                        className={cx("cursor-pointer rounded-sm px-3 py-1.5 text-sm outline-none data-[highlighted]:bg-surface-3", i18n.language === loc.code ? "font-semibold text-accent" : "text-ink")}
                        data-testid={`language-${loc.code}`}
                      >
                        {loc.label}
                      </Dropdown.Item>
                    ))}
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
              <IconButton label={t("nav.manual")} className="md:hidden" onClick={() => openHelp()} data-testid="open-manual">
                <BookOpen className="size-4" />
              </IconButton>
              <AboutLite />
              <IconButton label={theme === "dark" ? t("settings.light") : t("settings.dark")} onClick={() => useApp.getState().setTheme(theme === "dark" ? "light" : "dark")} data-testid="theme-toggle">
                {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </IconButton>
            </div>
          </header>
          <TrialBanner />
          <StorageBanner />
          <main className="min-h-0 flex-1">
            {/* Enter-only transition: an exit animation with mode="wait" can stall when the view
                changes again mid-exit (e.g. opening a molecule from the library), leaving no view. */}
            <motion.div
              key={view}
              className="h-full"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
            >
              {/* The views that show the open molecule offer a new one as a way out of an error. */}
              <ErrorBoundary key={view} area={view} recover={MOLECULE_VIEWS.has(view) ? newMoleculeWayOut : undefined}>
                {view === "build" && <CanvasView />}
                {view === "elements" && <PeriodicTableView />}
                {view === "library" && <LibraryView />}
                {view === "simulate" && <SimulateView />}
                {view === "quantum" && <QuantumView />}
                {view === "manual" && (
                  <Suspense fallback={<p className="p-8 text-sm text-ink-3">{t("manual.loading")}</p>}>
                    <ManualView />
                  </Suspense>
                )}
              </ErrorBoundary>
            </motion.div>
          </main>
        </div>
        <AssistantPanel />
      </div>
      <CommandPalette />
      <Onboarding />
      <Toaster />
    </TooltipProvider>
  );
}
