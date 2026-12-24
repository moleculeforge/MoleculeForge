/** The game: eight screens on one stage, with its own looks, sounds and keeper of progress. */
import "./themes/themes.css";
import "./strings";
import i18next from "i18next";
import { lazy, Suspense, useEffect, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { cx } from "@/design-system/primitives";
import { ErrorBoundary } from "@/app/ErrorBoundary";
import { useApp } from "@/state/app";
import { AuthDialog } from "./auth/AuthDialog";
import { MergeDialog } from "./auth/MergeDialog";
import { bridge } from "./bridge/adapter";
import { attempt } from "./lib/say";
import { Orbit } from "./mascot/Orbit";
import PortalScreen from "./screens/PortalScreen";
import { audio } from "./state/audio";
import { boot, readLink, type Screen, useGame } from "./state/game";
import { loadCeremony, useSeason } from "./state/season";
import { applyGameTheme, leaveGameTheme } from "./themes/theme";

const StudioScreen = lazy(() => import("./screens/StudioScreen"));
const HubScreen = lazy(() => import("./screens/HubScreen"));
const CodexScreen = lazy(() => import("./screens/CodexScreen"));
const ArenaScreen = lazy(() => import("./screens/ArenaScreen"));
const ProfileScreen = lazy(() => import("./screens/ProfileScreen"));
const DecorateScreen = lazy(() => import("./screens/DecorateScreen"));
const Ceremony = lazy(() => import("./screens/Ceremony").then((m) => ({ default: m.Ceremony })));

/** While a screen's code arrives. */
function Waiting() {
  const { t } = useTranslation();
  return <div className="grid h-full place-items-center" role="status"><Orbit mood="think" size={96} /><span className="sr-only">{t("game:loading")}</span></div>;
}

function Current({ screen }: { screen: Screen }) {
  const challenge = useGame((s) => s.challenge);
  const visiting = useGame((s) => s.visiting);
  switch (screen) {
    case "portal": return <PortalScreen />;
    case "hub": return <HubScreen />;
    // A new target is a new bench; renewing the challenge for the same one keeps the drawing.
    case "studio": return <StudioScreen key={`${challenge?.mode}|${challenge?.target}|${challenge?.quest}`} />;
    case "codex": return <CodexScreen />;
    case "arena": return <ArenaScreen />;
    case "profile": return <ProfileScreen />;
    case "decorate": return <DecorateScreen key={visiting ?? ""} />;
  }
}

export default function GameApp() {
  const screen = useGame((s) => s.screen);
  const theme = useGame((s) => s.theme);
  const profile = useGame((s) => s.profile);
  const celebrating = useSeason((s) => s.celebrating);

  // Before the first paint, so that the workbench's colours never flash up.
  useLayoutEffect(() => {
    applyGameTheme(useGame.getState().theme);
    return leaveGameTheme;
  }, []);

  useEffect(() => {
    if (readLink(window.location.hash)?.kind === "oauth-failed") useApp.getState().pushToast({ tone: "warning", title: i18next.t("game:error.OAUTH_FAILED") });
    attempt(boot);
    const follow = () => {
      if (window.location.hash.startsWith("#play/")) attempt(boot);
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  // The last closed month is celebrated once per player.
  const handle = profile?.handle;
  useEffect(() => {
    if (handle) attempt(loadCeremony);
  }, [handle]);

  useEffect(() => {
    const { effectsLevel, musicLevel, ambient } = useGame.getState();
    audio.setLevels({ effects: effectsLevel, music: musicLevel });
    audio.playAmbient(ambient === "NONE" ? null : ambient);
    const disarm = audio.armUnlock();
    const hush = () => void (document.hidden ? audio.suspend() : audio.resume());
    hush();
    document.addEventListener("visibilitychange", hush);
    return () => {
      document.removeEventListener("visibilitychange", hush);
      disarm();
      void audio.suspend();
    };
  }, []);

  // The address says that this is the game, so reloading the page comes back to it.
  useEffect(() => {
    if (!window.location.hash.startsWith("#play")) history.replaceState(null, "", "#play");
    return () => history.replaceState(null, "", window.location.pathname + window.location.search);
  }, []);

  // Give the borrowed editor back to the workbench whatever way the player leaves.
  useEffect(
    () => () => {
      bridge.close();
      useGame.setState({ challenge: null, auth: null, ...(useGame.getState().screen === "studio" ? { screen: "hub" as const } : {}) });
    },
    [],
  );

  return (
    <div className={cx("game-root")} data-testid="game" data-screen={screen} data-look={theme}>
      <ErrorBoundary key={screen} area={`game-${screen}`}>
        <Suspense fallback={<Waiting />}>
          <Current screen={screen} />
        </Suspense>
      </ErrorBoundary>
      <AuthDialog />
      <MergeDialog />
      {celebrating && <Suspense fallback={null}><Ceremony /></Suspense>}
    </div>
  );
}
