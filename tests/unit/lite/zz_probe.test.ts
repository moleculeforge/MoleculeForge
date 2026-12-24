// @vitest-environment node
import { writeFileSync } from "node:fs";
import { beforeAll, it } from "vitest";
import { parse, setMolfileCoords } from "@/lite/engine/convert";
import { parseWithLog, rdkit, readJson, withMol } from "@/lite/engine/rdkit";
import { loadEngine, open } from "./helpers";
beforeAll(loadEngine);
it("probe", { timeout: 600_000 }, () => {
  const out: string[] = [];
  const say = (...x: unknown[]) => { out.push(x.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" ")); writeFileSync("/tmp/claude-0/s/560531968342/scratchpad/p62.out", out.join("\n") + "\n"); };
  const tags = (json: string) => {
    const was = rdkit().use_legacy_stereo_perception(false);
    try { return withMol(rdkit().get_mol(json, '{"removeHs":false}')!, (m) => (JSON.parse(m.get_stereo_tags()) as { CIP_atoms: [number, string][] }).CIP_atoms.map(([i]) => i)); }
    finally { rdkit().use_legacy_stereo_perception(was); }
  };
  // 2: labels through JSON and through three dimensions
  for (const s of ["C[Se@](=O)c1ccccc1", "CC[As@](C)(=O)c1ccccc1", "CC[P@](C)(=O)c1ccccc1", "CC[S@](C)=O", "CN1C[C@@H]1C", "C[N@]1C[C@@H]1C", "CC[P@](C)c1ccccc1", "CC[As@](C)c1ccccc1", "CC[Se+](C)[O-]", "CC[Se@@+](C)[O-]", "C[Se@](=O)(=N)c1ccccc1", "[H][Pt@SP1](Cl)(P(C)(C)C)P(C)(C)C"]) {
    const m = rdkit().get_mol(s);
    if (!m) { say(s, "not read"); continue; }
    withMol(m, (mol) => {
      const json = mol.get_json();
      const again = withMol(rdkit().get_mol(json, '{"removeHs":false}')!, (x) => x.get_smiles());
      say(s, "| read", mol.get_smiles(), "| by JSON", again, "| candidates", tags(json), "| labels", readJson(mol).atoms.map((a, i) => (a.chirality ? `${i}${a.chirality}` : "")).filter(Boolean), "| json atom", s.startsWith("[H]") ? json.slice(0, 600) : "");
    });
    try { const o = open(s); say("     in space:", o.meta.smiles, o.meta.stereo); } catch (e) { say("     in space:", String(e)); }
  }
  // 1: large ones
  const amylose = (n: number) => { let s = "O[C@@H]1[C@@H](CO)O[C@H](O)[C@H](O)[C@H]1O"; for (let k = 1; k < n; k++) s = s.replace(/^O\[/, "O([C@@H]1[C@@H](CO)O[C@H](O)[C@H](O)[C@H]1O)["); return s; };
  const chain = (n: number) => { const one = "O[C@H]1[C@H](O)[C@@H](O)[C@H](%)O[C@@H]1CO"; let s = "C"; for (let k = 0; k < n; k++) s = one.replace("%", s); return s; };
  void amylose;
  const peptide = (n: number) => "N[C@@H](C)C(=O)".repeat(n) + "O";
  const decalins = (n: number) => Array(n).fill("C1CC[C@H]2CCCC[C@H]2C1").join(".");
  for (const [name, s] of [["alanine 50", peptide(50)], ["alanine 200", peptide(200)], ["alanine 500", peptide(500)], ["cellulose 10", chain(10)], ["cellulose 30", chain(30)], ["decalin x 100", decalins(100)], ["decalin x 1000", decalins(1000)], ["water x 5000", Array(5000).fill("O").join(".")]] as const) {
    try {
      const t0 = performance.now();
      const mol = rdkit().get_mol(s);
      if (!mol) { say(name, "not read"); continue; }
      const t1 = performance.now();
      const json = mol.get_json();
      const t2 = performance.now();
      const n = mol.get_num_atoms();
      mol.delete();
      const found = tags(json);
      const t3 = performance.now();
      const bare = JSON.parse(json) as { molecules: { atoms: Record<string, unknown>[] }[] };
      for (const a of bare.molecules[0]!.atoms) delete a["stereo"];
      const text = JSON.stringify(bare);
      const t4 = performance.now();
      const without = tags(text);
      const t5 = performance.now();
      say(name, n, "atoms; read", Math.round(t1 - t0), "json", Math.round(t2 - t1), "| candidates", found.length, Math.round(t3 - t2), "ms | without labels", without.length, Math.round(t5 - t4), "ms");
    } catch (e) { say(name, String(e)); throw e; }
  }
  void parse; void setMolfileCoords; void parseWithLog;
});
