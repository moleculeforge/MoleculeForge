import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The page CSP. Desktop builds allow only the Tauri IPC origin; the loopback WebSocket used by the
 * dev/e2e bridge is added solely in development or when VITE_ENABLE_BRIDGE=1 (test builds), so
 * packaged builds can open no socket at all from the web view. MoleculeForge Lite (web trial and
 * Android) talks to nothing but its own origin: its engine is WebAssembly in a Web Worker, so it
 * needs 'wasm-unsafe-eval' (WebAssembly compilation only; JavaScript eval stays blocked).
 */
function contentSecurityPolicy(edition: "desktop" | "lite", bridge: boolean): Plugin {
  const connect = edition === "lite" ? "'self'" : bridge ? "'self' ipc: http://ipc.localhost ws://127.0.0.1:*" : "'self' ipc: http://ipc.localhost";
  const script = edition === "lite" ? "'self' 'wasm-unsafe-eval'" : "'self'";
  return {
    name: "moleculeforge-csp",
    transformIndexHtml: (html) => html.replace("%MF_CONNECT_SRC%", connect).replace("%MF_SCRIPT_SRC%", script),
  };
}

/** Data files the Lite engine fetches from its own origin: the element data and the prebuilt
 * library. Served in development, emitted into the build. (OpenChemLib's force-field tables are
 * emitted by Vite itself: the library references them relative to its own module.) */
const LITE_FILES: Record<string, string> = {
  "data/elements.json": here("../data/elements.json"),
  "data/molecules/library.json": here("../data/molecules/library.json"),
  // Every licence text of what Lite ships (scripts/collect_licenses.py); shown in the About dialog.
  "licenses/THIRD_PARTY_LICENSES.txt": here("../LICENSES/lite/THIRD_PARTY_LICENSES.txt"),
};
/** Lite-only static files (web-app icons; scripts/gen_app_icons.py). */
const LITE_PUBLIC = here("./public-lite");

/** The web app manifest: the trial can be installed to a home screen or desktop and run offline. */
const MANIFEST = {
  name: "MoleculeForge Lite",
  short_name: "MoleculeForge",
  description: "Free trial of MoleculeForge: draw, check, repair and analyse molecules. Everything runs on your device.",
  start_url: "./",
  scope: "./",
  display: "standalone",
  background_color: "#F4F1EA",
  theme_color: "#17181C",
  lang: "en",
  categories: ["education", "productivity"],
  icons: [
    { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

/**
 * The trial's public address, when it is known: the Pages workflow sets MF_SITE_URL from the
 * repository (https://<owner>.github.io/<repository>/), so it follows a rename or a transfer.
 * Unset for the Android app and local builds.
 */
function siteUrl(): string | undefined {
  const value = process.env.MF_SITE_URL;
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error(`MF_SITE_URL must be a plain https:// address, not ${JSON.stringify(value)}`);
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}

/**
 * How a shared link to the trial looks in chat apps and on social sites: name, description and
 * the app icon. The canonical address and the image need the absolute address, so they are added
 * only when it is known.
 */
function shareTags(site: string | undefined): HtmlTagDescriptor[] {
  const meta = (property: string, content: string): HtmlTagDescriptor => ({ tag: "meta", attrs: { property, content }, injectTo: "head" });
  const tags: HtmlTagDescriptor[] = [
    meta("og:type", "website"),
    meta("og:site_name", "MoleculeForge"),
    meta("og:title", MANIFEST.name),
    meta("og:description", MANIFEST.description),
    { tag: "meta", attrs: { name: "twitter:card", content: "summary" }, injectTo: "head" },
  ];
  if (site) {
    tags.push(
      { tag: "link", attrs: { rel: "canonical", href: site }, injectTo: "head" },
      meta("og:url", site),
      meta("og:image", new URL("icons/icon-512.png", site).href),
      meta("og:image:width", "512"),
      meta("og:image:height", "512"),
      meta("og:image:alt", "MoleculeForge icon"),
    );
  }
  return tags;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}
const posix = (path: string) => path.split(sep).join("/");

/**
 * The service worker: on first visit it caches every file of the build (versioned by a hash of
 * their contents) and then serves the app from that cache, so the trial keeps working offline. A
 * new deployment is offered to the user as soon as it is downloaded (ui/src/lib/sw-update.ts). Same-origin GET only.
 * Where the game's server serves the app (server/), it answers /api/ and /verify/ itself: those requests are left alone.
 */
export function serviceWorker(version: string, files: string[]): string {
  return `/* MoleculeForge Lite offline cache. Generated by ui/vite.config.ts at build time. */
const CACHE = "moleculeforge-lite-${version}";
const FILES = ${JSON.stringify(["./", ...files])};
const HOME = new URL("./", self.location.href);
const SERVED = ["api/", "verify/"].map((path) => new URL(path, HOME).pathname);
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});
// The page asks for this when the user accepts the update offer (ui/src/lib/sw-update.ts).
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "skip-waiting") self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("moleculeforge-lite-") && key !== CACHE).map((key) => caches.delete(key)))),
  );
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== HOME.origin || SERVED.some((path) => pathname.startsWith(path))) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      // Files are immutable per version, so Vary headers (e.g. Origin on module scripts) are ignored.
      const options = { ignoreSearch: true, ignoreVary: true };
      const hit = (await cache.match(request, options)) || (request.mode === "navigate" ? await cache.match("./", options) : undefined);
      return hit || fetch(request);
    }),
  );
});
`;
}

function liteAssets(): Plugin {
  let outDir = "";
  let building = false;
  return {
    name: "moleculeforge-lite-assets",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      building = config.command === "build";
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0]!.replace(/^\/+/, "");
        if (path === "manifest.webmanifest") {
          res.setHeader("Content-Type", "application/manifest+json");
          res.end(JSON.stringify(MANIFEST));
          return;
        }
        const file = LITE_FILES[path] ?? (path.startsWith("icons/") && existsSync(join(LITE_PUBLIC, path)) ? join(LITE_PUBLIC, path) : undefined);
        if (!file) return next();
        res.setHeader("Content-Type", file.endsWith(".png") ? "image/png" : file.endsWith(".txt") ? "text/plain; charset=utf-8" : "application/json; charset=utf-8");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(LITE_FILES)) this.emitFile({ type: "asset", fileName, source: readFileSync(source) });
      for (const path of filesUnder(LITE_PUBLIC)) this.emitFile({ type: "asset", fileName: posix(relative(LITE_PUBLIC, path)), source: readFileSync(path) });
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify(MANIFEST, null, 2) + "\n" });
    },
    closeBundle() {
      if (!building) return;
      // Every file except the worker itself and legacy .woff fonts (browsers that run WebAssembly use .woff2).
      const files = filesUnder(outDir).map((path) => posix(relative(outDir, path))).filter((name) => name !== "sw.js" && !name.endsWith(".woff")).sort();
      const hash = createHash("sha256");
      for (const name of files) hash.update(name).update(readFileSync(join(outDir, name)));
      writeFileSync(join(outDir, "sw.js"), serviceWorker(hash.digest("hex").slice(0, 16), files));
    },
    transformIndexHtml: (html) => ({
      html: html.replace("<title>MoleculeForge</title>", "<title>MoleculeForge Lite</title>"),
      tags: [
        { tag: "meta", attrs: { name: "description", content: MANIFEST.description }, injectTo: "head" },
        { tag: "meta", attrs: { name: "theme-color", content: MANIFEST.theme_color }, injectTo: "head" },
        { tag: "link", attrs: { rel: "manifest", href: "manifest.webmanifest" }, injectTo: "head" },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "icons/icon-192.png" }, injectTo: "head" },
        ...shareTags(siteUrl()),
      ],
    }),
  };
}

/**
 * What is changed in OpenChemLib's MMFF94, by the exact text of its code. Its version is fixed in package.json; another one, in
 * which the names differ, does not build before this is looked at again.
 */
const CHANGES: { text: string; becomes: string }[] = [
  // It takes the first nitrogen of N–N=C for an amine's, and hydrazones came out with a pyramid there, turned out of the plane they
  // lie in. MMFF94 has a type for it where the carbon bears no other N, O or S, and OpenChemLib counts the =N– itself as one: the
  // loop over the carbon's neighbours leaves out the wrong atom.
  { text: "H8=t.j[P1][z0],H8!=e&&(t.D[H8]==7?++i:", becomes: "H8=t.j[P1][z0],H8!=lt&&(t.D[H8]==7?++i:" },
  // The rest angle of three atoms and the rest length of two, by their indices: the engine sets those that MMFF94 has wrong
  // (setRests in src/lite/engine/ocl.ts).
  { text: "function VF(t,e,A,n,P){var r;", becomes: "function VF(t,e,A,n,P){var r=RESTS.angles.get(A+','+n+','+P);if(r)return r;" },
  { text: "function d2(t,e,A,n){var P,", becomes: "function d2(t,e,A,n){var own=RESTS.bonds.get(A+','+n);if(own)return own;var P," },
  // And how strongly such a bond is held, which MMFF94's rule has go with the sixth power of its length.
  { text: "s>=0?H0(t.b[s][3]):(", becomes: "s>=0?H0(t.b[s][3])*stiffer(H0(t.b[s][4]),A,n):(" },
  // Rounding can put the cosine of a straight angle beyond -1, where it has no arccosine and the molecule no energy.
  { text: "function ab(t,e){return w.Math.acos(", becomes: "function ab(t,e){return arccos(" },
];
const ADDED = `
var RESTS={bonds:new Map,angles:new Map};
export function setRests(bonds,angles){RESTS={bonds,angles}}
function stiffer(length,A,n){var own=RESTS.bonds.get(A+','+n);return own?Math.pow(length/own,6):1}
function arccos(cosine){return Math.acos(Math.max(-1,Math.min(1,cosine)))}
`;
function openChemLib(): Plugin {
  return {
    name: "moleculeforge-openchemlib",
    transform(code, id) {
      if (!/[\\/]openchemlib[\\/]dist[\\/]openchemlib\.js/.test(id)) return null;
      const changed = CHANGES.reduce((now, { text, becomes }) => {
        if (now.split(text).length !== 2) this.error(`OpenChemLib has changed: "${text}" is no longer in it once (vite.config.ts)`);
        return now.replace(text, becomes);
      }, code);
      return { code: changed + ADDED, map: null };
    },
  };
}

// The UI is always served from the bundle: no CDN, no remote assets (spec P3/X3).
export default defineConfig(({ mode, command }) => {
  const lite = mode === "lite";
  return {
    // Lite is served from a sub-path (GitHub Pages) or the Android asset loader: relative URLs.
    base: lite && command === "build" ? "./" : "/",
    plugins: [
      react(),
      openChemLib(),
      contentSecurityPolicy(lite ? "lite" : "desktop", !lite && (mode !== "production" || process.env.VITE_ENABLE_BRIDGE === "1")),
      ...(lite ? [liteAssets()] : []),
    ],
    resolve: {
      alias: [
        // Desktop builds (and unit tests) get a stub, so the WebAssembly engine never enters them.
        ...(lite ? [] : [{ find: /^@\/lite\/transport$/, replacement: here("./src/lite/transport.desktop.ts") }]),
        { find: "@shared-data", replacement: here("../shared/data") },
        { find: "@shared", replacement: here("../shared/src") },
        { find: "@", replacement: here("./src") },
      ],
    },
    clearScreen: false,
    // Scan only the app's own entry for dependencies (not dist-lite/ or test reports in this folder), and the Lite engine's
    // worker. The scan does not follow workers by itself: RDKit was found when the engine started, and the page reloaded.
    // OpenChemLib finds resources.json next to its own module (new URL(..., import.meta.url)); a
    // pre-bundled copy would look in .vite/deps, where the file is not, so the dev server serves it as is.
    optimizeDeps: { entries: ["index.html", ...(lite ? ["src/lite/worker.ts"] : [])], exclude: ["openchemlib"] },
    server: { host: "127.0.0.1", port: lite ? 5174 : 5173, strictPort: true },
    worker: { format: "es", plugins: () => [openChemLib()] }, // the engine's worker is a build of its own
    build: {
      target: "es2022",
      outDir: lite ? "dist-lite" : "dist",
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
      rollupOptions: {
        output: {
          manualChunks: {
            three: ["three"],
            react: ["react", "react-dom"],
            i18n: ["i18next", "react-i18next", "i18next-icu", "intl-messageformat"],
          },
        },
      },
    },
    test: {
      // Test files live in ../tests/unit/ui (repository layout); resolve their bare imports from here.
      alias: { three: here("./node_modules/three"), zod: here("./node_modules/zod") },
      // Transform (rather than externalise) the ICU stack so Node's CommonJS interop matches the app bundle, and OpenChemLib
      // so that it is corrected as in the build.
      server: { deps: { inline: ["i18next-icu", "intl-messageformat", "openchemlib"] } },
      environment: "jsdom",
      setupFiles: ["./vitest.setup.ts"],
      include: ["src/**/*.test.{ts,tsx}", "../tests/unit/ui/**/*.test.{ts,tsx}", "../tests/unit/lite/**/*.test.ts", "../tests/baseline/**/*.test.ts", "../tests/game-ui/**/*.test.{ts,tsx}"],
      css: false,
    },
  };
}) as never;
