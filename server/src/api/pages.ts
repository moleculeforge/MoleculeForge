/** The web app's files, with the tag that tells it a game server is present, and the certificate page. */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { pipeline } from "node:stream";
import type { CertificateFacts } from "../../../shared/src/certificate.ts";
import { type Language, text } from "../texts.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
};
const NOT_BUILT = "<!doctype html><meta charset=utf-8><title>MoleculeForge</title><p>The web app has not been built yet. Run <code>pnpm --dir ui build:lite</code> and reload.</p>";

export function servePage(response: ServerResponse, webRoot: string, path: string): void {
  if (path === "/" || path === "/index.html") {
    const index = join(webRoot, "index.html");
    const built = existsSync(index);
    response.statusCode = built ? 200 : 503;
    response.setHeader("Content-Type", TYPES[".html"]!);
    response.setHeader("Cache-Control", "no-cache");
    response.end(built ? readFileSync(index, "utf8").replace("</head>", '<meta name="mf-game-api" content="/api"></head>') : NOT_BUILT);
    return;
  }
  const file = normalize(join(webRoot, path));
  if (!file.startsWith(webRoot + sep) || /[/\\]\./.test(path) || !existsSync(file) || !statSync(file).isFile()) {
    response.statusCode = 404;
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    response.end("404");
    return;
  }
  response.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
  // File names in assets/ contain a hash of their contents.
  response.setHeader("Cache-Control", path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
  response.setHeader("Content-Length", statSync(file).size);
  // Unlike pipe(), this closes the file when the visitor leaves halfway, and a file that cannot be read ends the answer, not the server.
  pipeline(createReadStream(file), response, (error) => {
    if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(`${file}:`, error.message);
  });
}

const escape = (value: string | number) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What a scanned QR code opens: the proof in both languages, without any script. */
export function certificatePage(response: ServerResponse, facts: CertificateFacts | null): void {
  const block = (lang: Language) => {
    const t = (key: string) => escape(text(lang, "verify", key));
    const date = facts && new Date(facts.issuedAtIso).toLocaleDateString(lang === "TH" ? "th-TH" : "en-GB", { dateStyle: "long", timeZone: "Asia/Bangkok" });
    const rows = facts
      ? [["handle", facts.chemistHandle], ["season", facts.seasonCode], ["rank", `#${facts.finalRank}`], ["score", facts.totalScore], ["accuracy", `${facts.calcAccuracyPct}%`], ["issued", date!], ["number", facts.certId]] as const
      : [];
    return `<section lang="${lang.toLowerCase()}"><h1>${facts ? "✓" : "✕"} ${t(facts ? "valid" : "invalid")}</h1><p>${t(facts ? "validText" : "invalidText")}</p>
<dl>${rows.map(([key, value]) => `<div><dt>${t(key)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl></section>`;
  };
  response.statusCode = facts ? 200 : 404;
  response.setHeader("Content-Type", TYPES[".html"]!);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  response.end(`<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(text("EN", "verify", "title"))}</title><style>
body{margin:0;min-height:100vh;display:grid;place-content:center;gap:16px;padding:24px;background:#090D1A;color:#F8FAFC;font:16px/1.6 system-ui,"Sarabun","Noto Sans Thai",sans-serif}
section{max-width:560px;padding:24px;border-radius:16px;background:#121B31;border:1px solid ${facts ? "#F59E0B" : "#475569"}}
h1{margin:0 0 4px;font-size:1.25rem;color:${facts ? "#6EE7B7" : "#FBBF24"}}p{margin:0 0 16px;color:#CBD5E1}dl{margin:0;display:grid;gap:8px}
div{display:flex;justify-content:space-between;gap:24px}dt{color:#94A3B8}dd{margin:0;text-align:right;overflow-wrap:anywhere}</style></head><body><main>${block("TH")}${block("EN")}</main></body></html>`.replace("<main>", '<main style="display:grid;gap:16px">'));
}
