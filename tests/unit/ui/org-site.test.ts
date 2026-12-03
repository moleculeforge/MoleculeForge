import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The short address (org-site/, published from the repository moleculeforge/moleculeforge.github.io):
 * the page forwards to the web trial, shows the trial's name, description and icon when the link
 * is shared, and runs no scripts, because that site shares its origin and browser storage with the
 * trial (security review F-11).
 */
const repo = resolve(__dirname, "../../..");
const read = (path: string) => readFileSync(resolve(repo, path), "utf8");
const TRIAL = "https://moleculeforge.github.io/MoleculeForge/";
const html = read("org-site/index.html");
const doc = new DOMParser().parseFromString(html, "text/html");
const content = (selector: string) => doc.querySelector(selector)?.getAttribute("content");

describe("short address", () => {
  it("is the same page at the root and at the lower-case path, and nothing else is published", () => {
    expect(read("org-site/moleculeforge/index.html")).toBe(html);
    const dir = resolve(repo, "org-site");
    const files = (readdirSync(dir, { recursive: true }) as string[])
      .filter((name) => statSync(resolve(dir, name)).isFile())
      .map((name) => name.split(sep).join("/"))
      .sort();
    // .nojekyll: GitHub Pages publishes the files as they are (no Jekyll theme or layout added).
    expect(files).toEqual([".nojekyll", "README.md", "index.html", "moleculeforge/index.html"]);
  });

  it("forwards to the trial", () => {
    expect(content('meta[http-equiv="refresh"]')).toBe("0; url=/MoleculeForge/");
    expect(doc.querySelector("a")?.getAttribute("href")).toBe("/MoleculeForge/");
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(TRIAL);
  });

  it("previews like the trial when the link is shared", () => {
    expect(content('meta[property="og:url"]')).toBe(TRIAL);
    expect(content('meta[property="og:image"]')).toBe(`${TRIAL}icons/icon-512.png`);
    // The same text as the trial's own page (ui/vite.config.ts), and files that the trial's build contains.
    const description = content('meta[property="og:description"]')!;
    expect(content('meta[name="description"]')).toBe(description);
    expect(read("ui/vite.config.ts")).toContain(`description: "${description}"`);
    expect(existsSync(resolve(repo, "ui/public-lite/icons/icon-512.png"))).toBe(true);
    expect(doc.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("/MoleculeForge/icon.svg");
    expect(existsSync(resolve(repo, "ui/public/icon.svg"))).toBe(true);
  });

  it("runs no scripts", () => {
    expect(doc.querySelectorAll("script, iframe, object, embed, form, base")).toHaveLength(0);
    const handlers = [...doc.querySelectorAll("*")].flatMap((el) => el.getAttributeNames().filter((name) => name.startsWith("on")));
    expect(handlers).toEqual([]);
    expect(html).not.toMatch(/javascript:/i);
    expect(content('meta[http-equiv="Content-Security-Policy"]')).toMatch(/^default-src 'none';/);
  });
});
