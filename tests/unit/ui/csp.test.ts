/**
 * Audit loop 51: what the Content-Security-Policy allows, and the one library that ran into it. The desktop app's CSP
 * (tauri.conf.json) and the page's (index.html) forbid eval, but zod's first check probed with new Function: refused
 * in the app, a CSP violation in its console, and a fallback the unit tests (which run with no CSP) never took. zod is
 * now set never to generate code, and every module takes it from @/lib/zod, which sets that before any use.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "zod";
import { describe, expect, it } from "vitest";
import "@/lib/zod";

const root = join(__dirname, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("zod", () => {
  it("never generates code, so it never asks for eval", () => {
    expect(config().jitless).toBe(true);
  });

  it("is imported only through @/lib/zod, which sets that before any schema is used", () => {
    const src = join(root, "ui/src");
    const direct = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => f !== "lib/zod.ts" && /from\s+["']zod(\/[^"']*)?["']/.test(readFileSync(join(src, f), "utf8")));
    expect(direct).toEqual([]);
  });
});

describe("the desktop app's Content-Security-Policy", () => {
  const csp: Record<string, string> = JSON.parse(read("app-shell/src-tauri/tauri.conf.json")).app.security.csp;

  it("runs only the bundle's own scripts, with no eval, and talks only to the shell", () => {
    expect(csp["script-src"]).toBe("'self'");
    expect(csp["connect-src"]).toBe("ipc: http://ipc.localhost");
    for (const [directive, sources] of Object.entries(csp)) expect([directive, sources]).not.toEqual([directive, expect.stringMatching(/unsafe-eval|\*|https?:(?!\/\/ipc\.localhost)/)]);
  });

  it("allows no plugins, frames, base URL or form submissions, and inline code only for styles", () => {
    expect([csp["object-src"], csp["frame-src"], csp["base-uri"], csp["form-action"]]).toEqual(["'none'", "'none'", "'none'", "'none'"]);
    expect(Object.entries(csp).filter(([, sources]) => sources.includes("'unsafe-inline'")).map(([d]) => d)).toEqual(["style-src"]);
  });

  it("is the page's policy too, which forbids eval in every edition (the web trial adds only WebAssembly)", () => {
    const html = read("ui/index.html");
    expect(html).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src %MF_SCRIPT_SRC%");
    const vite = read("ui/vite.config.ts");
    expect(vite).toContain(`const script = edition === "lite" ? "'self' 'wasm-unsafe-eval'" : "'self'";`);
    expect(`${html}\n${vite}`).not.toMatch(/'unsafe-eval'/);
  });
});
