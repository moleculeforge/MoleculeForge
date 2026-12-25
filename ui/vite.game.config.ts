import { mergeConfig, type UserConfigFnObject } from "vite";
import base from "./vite.config";

/**
 * The development server with a MoleculeForge game server behind it, exactly as `server/` serves the
 * built app: the page announces the API in a meta tag, and /api and /verify go to the server.
 * `pnpm dev:game` uses it, and so does the game's end-to-end suite (playwright.game.config.ts).
 * The offline editions never see this tag, and never look for a server.
 */
const api = process.env.MF_GAME_API ?? "http://127.0.0.1:8787";

export default ((env) =>
  mergeConfig((base as UserConfigFnObject)(env), {
    cacheDir: "node_modules/.vite-game",
    plugins: [{ name: "mf-announce-game-api", transformIndexHtml: () => [{ tag: "meta", attrs: { name: "mf-game-api", content: "/api" }, injectTo: "head" as const }] }],
    server: {
      port: Number(process.env.MF_GAME_PORT ?? 5175),
      proxy: { "/api": { target: api, xfwd: false }, "/verify": { target: api } },
    },
  })) satisfies UserConfigFnObject;
