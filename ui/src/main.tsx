import "@/design-system/global.css";
import { MotionConfig } from "framer-motion";
import i18next from "i18next";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { api } from "@/ipc/api";
import { RpcError, rpc } from "@/ipc/client";
import { IS_LITE } from "@/lib/edition";
import { isFramed, renderFramedNotice } from "@/lib/frame-guard";
import { watchForUpdates } from "@/lib/sw-update";
import { initI18n } from "@/lib/i18n";
import { useApp } from "@/state/app";
import { keepLastDocument } from "@/state/lastDocument";
import { App } from "./app/App";
import { ErrorBoundary } from "./app/ErrorBoundary";
import { checkOpenDocument, newMoleculeWayOut, restoreLastDocument } from "./features/canvas/io";

/** Lite's engine announces "ready" once RDKit, OpenChemLib and the data have loaded in its worker
 * (several megabytes on a first visit), or "engine.failed" when this browser cannot run it. */
function waitForLiteEngine(): Promise<void> {
  return new Promise((resolve, reject) => {
    const off = rpc().onNotification((method, params) => {
      if (method === "engine.loading") useApp.getState().setEngineProgress(Number(params.percent) || 0);
      if (method === "engine.failed") {
        off();
        reject(new Error(String(params.message ?? "The compute engine could not start in this browser.")));
      }
    });
    void rpc().ready.then(() => {
      off();
      useApp.getState().setEngineProgress(null);
      resolve();
    });
  });
}

async function bootstrap(): Promise<void> {
  document.documentElement.dataset.theme = useApp.getState().theme;
  await initI18n();
  // The molecule left on the canvas last time is there again (closing the app loses nothing), and from now on
  // the one open is kept for the next start.
  restoreLastDocument();
  keepLastDocument();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary area="app" recover={newMoleculeWayOut}>
        {/* Slides and springs stand still when the system asks for reduced motion; fades remain. */}
        <MotionConfig reducedMotion="user">
          <App />
        </MotionConfig>
      </ErrorBoundary>
    </StrictMode>,
  );
  try {
    // The desktop shell reports an engine that stopped unexpectedly as a notification.
    rpc().onNotification((method, params) => {
      if (method !== "sidecar.exit") return;
      const exitCode = typeof params.code === "number" ? params.code : null;
      useApp.getState().setSidecar("error", new RpcError(-32001, `Compute engine stopped (exit code ${exitCode ?? "?"})`, { code: "ENGINE_STOPPED", exitCode }));
    });
    if (IS_LITE) await waitForLiteEngine();
    else await rpc().waitUntilReady(api.ping);
    const [caps, elements] = await Promise.all([api.capabilities(), api.elementsAll()]);
    useApp.getState().setCapabilities(caps);
    useApp.getState().setElements(elements.elements);
    useApp.getState().setSidecar("ready");
    checkOpenDocument();
  } catch (err) {
    // An engine that stopped while starting (sidecar.exit) keeps that reason rather than the timeout that follows.
    if (useApp.getState().sidecar !== "error") useApp.getState().setSidecar("error", err);
    // The title says what failed in the reader's language; the browser's own words follow as the detail.
    if (IS_LITE) useApp.getState().pushToast({ tone: "danger", title: i18next.t("lite.failed"), body: err instanceof Error ? err.message : String(err) });
  }
}

if (isFramed()) {
  // F-10: inside another site's frame the app does not start (no engine, no library access).
  renderFramedNotice(document, window.location.href);
} else {
  bootstrap().catch((error: unknown) => window.mfShowFatal?.(error));

  // The web trial caches itself for offline use (ui/vite.config.ts writes sw.js). The Android app
  // already ships every file and the desktop app has no web server, so neither registers one.
  if (IS_LITE && import.meta.env.PROD && "serviceWorker" in navigator && !window.MoleculeForgeAndroid) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register(new URL("sw.js", document.baseURI))
        .then((registration) =>
          watchForUpdates(registration, (apply) =>
            useApp.getState().pushToast({
              tone: "info",
              title: i18next.t("lite.update.title"),
              body: i18next.t("lite.update.body"),
              action: { label: i18next.t("lite.update.reload"), run: apply },
            }),
          ),
        )
        .catch(() => undefined);
    });
  }
}
