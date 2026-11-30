/**
 * Offers a new version of the web trial as soon as it is downloaded (security review Q-11).
 *
 * The service worker serves the cached build so the trial works offline; a new deployment used to
 * take over only once every tab of the old one was closed, so a security fix could take days to
 * reach someone who keeps the trial open. When a new version is waiting, the user is offered a
 * reload; accepting it activates the new service worker and reloads every open tab, so no tab keeps
 * running the old build against the new files.
 */
export type OfferUpdate = (apply: () => void) => void;

export function watchForUpdates(
  registration: ServiceWorkerRegistration,
  offer: OfferUpdate,
  container: ServiceWorkerContainer = navigator.serviceWorker,
  reload: () => void = () => window.location.reload(),
): void {
  const offerWorker = (worker: ServiceWorker | null) => {
    // Without a controller this is the first install: there is no older version to replace.
    if (!worker || !container.controller) return;
    offer(() => worker.postMessage({ type: "skip-waiting" }));
  };
  if (registration.waiting) offerWorker(registration.waiting);
  registration.addEventListener("updatefound", () => {
    const installing = registration.installing;
    installing?.addEventListener("statechange", () => {
      if (installing.state === "installed") offerWorker(installing);
    });
  });
  let reloading = false;
  container.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    reload();
  });
}
