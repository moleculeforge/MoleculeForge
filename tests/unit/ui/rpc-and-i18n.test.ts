import { describe, expect, it } from "vitest";
import { z } from "zod";
import { RpcClient, RpcError } from "@/ipc/client";
import type { Transport } from "@/ipc/transport";
import { wedgeShape } from "@/lib/depict";

/** In-memory transport: replies via a handler, like the sidecar would. */
class FakeTransport implements Transport {
  readonly kind = "bridge" as const;
  sent: Record<string, unknown>[] = [];
  private handler: ((line: string) => void) | null = null;
  constructor(private respond: (req: Record<string, unknown>) => Record<string, unknown> | null) {}
  async send(line: string): Promise<void> {
    const req = JSON.parse(line) as Record<string, unknown>;
    this.sent.push(req);
    const reply = this.respond(req);
    if (reply) queueMicrotask(() => this.handler?.(JSON.stringify(reply)));
  }
  onMessage(handler: (line: string) => void): () => void {
    this.handler = handler;
    return () => (this.handler = null);
  }
  emit(message: Record<string, unknown>): void {
    this.handler?.(JSON.stringify(message));
  }
}

describe("RpcClient", () => {
  it("returns validated results and attaches a job id to every request", async () => {
    const transport = new FakeTransport((req) => ({ jsonrpc: "2.0", id: req.id, result: { pong: true } }));
    const client = new RpcClient(transport);
    await expect(client.call("system.ping", {}, z.object({ pong: z.literal(true) }))).resolves.toEqual({ pong: true });
    expect((transport.sent[0]!.params as Record<string, unknown>).jobId).toMatch(/^ui-/);
  });

  it("surfaces engine errors as RpcError, never as a validation failure", async () => {
    const transport = new FakeTransport((req) => ({ jsonrpc: "2.0", id: req.id, error: { code: -32602, message: "Invalid params" } }));
    const client = new RpcClient(transport);
    const failure = client.call("library.list", {}, z.object({ total: z.number() }));
    await expect(failure).rejects.toBeInstanceOf(RpcError);
    await expect(failure).rejects.toMatchObject({ code: -32602, message: "Invalid params" });
  });

  it("rejects malformed results with the failing field path", async () => {
    const transport = new FakeTransport((req) => ({ jsonrpc: "2.0", id: req.id, result: { total: "many" } }));
    const client = new RpcClient(transport);
    await expect(client.call("library.list", {}, z.object({ total: z.number() }))).rejects.toThrow(/at total/);
  });

  it("times out and forgets requests that never answer", async () => {
    const client = new RpcClient(new FakeTransport(() => null));
    await expect(client.call("system.ping", {}, z.unknown(), { timeoutMs: 30 })).rejects.toMatchObject({ code: -32001 });
  });

  it("streams progress to the caller and cancels by job id", async () => {
    let transport!: FakeTransport;
    transport = new FakeTransport((req) => {
      if (req.method === "sim.md") {
        const jobId = (req.params as Record<string, unknown>).jobId;
        queueMicrotask(() => transport.emit({ jsonrpc: "2.0", method: "progress", params: { jobId, percent: 50, stage: "md", message: "half" } }));
        setTimeout(() => transport.emit({ jsonrpc: "2.0", id: req.id, result: { ok: true } }), 5);
      }
      return null;
    });
    const client = new RpcClient(transport);
    const seen: number[] = [];
    await client.call("sim.md", {}, z.object({ ok: z.boolean() }), { onProgress: (p) => seen.push(p.percent) });
    expect(seen).toEqual([50]);
    await client.cancel("job-1");
    expect(transport.sent.at(-1)).toMatchObject({ method: "job.cancel", params: { jobId: "job-1" } });
  });

  it("becomes ready from a ping even if the ready notification was missed", async () => {
    const transport = new FakeTransport((req) => ({ jsonrpc: "2.0", id: req.id, result: { pong: true, version: "1" } }));
    const client = new RpcClient(transport);
    await client.waitUntilReady(() => client.call("system.ping", {}, z.unknown()), 2000);
  });
});

describe("stereo wedge geometry", () => {
  const seg = { bond: 0, x1: 0, y1: 0, x2: 1.5, y2: 0, dashed: false };
  it("starts narrow at the stereocentre and widens away from it", () => {
    const wedge = wedgeShape(seg, [1.5, 0], "wedge");
    expect(wedge.points!.startsWith("1.5,0 ")).toBe(true);
  });
  it("draws hash rungs that grow along the bond", () => {
    const hash = wedgeShape(seg, [0, 0], "hash");
    const widths = hash.rungs!.map(([x1, y1, x2, y2]) => Math.hypot(x2 - x1, y2 - y1));
    expect(widths.length).toBeGreaterThanOrEqual(4);
    expect([...widths].sort((a, b) => a - b)).toEqual(widths);
  });
});

describe("i18n", () => {
  it("formats plurals per locale and mirrors layout for right-to-left languages", async () => {
    const { initI18n, applyDirection } = await import("@/lib/i18n");
    const i18n = await initI18n();
    await i18n.changeLanguage("en");
    expect(i18n.t("library.count", { count: 1 })).toBe("1 molecule");
    expect(i18n.t("library.count", { count: 3 })).toBe("3 molecules");
    await i18n.changeLanguage("th");
    expect(i18n.t("library.count", { count: 3 })).toBe("3 โมเลกุล");
    expect(i18n.t("validation.valid")).toBe("เชื่อมต่อพันธะถูกต้อง");
    applyDirection("ar");
    expect(document.documentElement.dir).toBe("rtl");
    applyDirection("th");
    expect(document.documentElement.dir).toBe("ltr");
  });
});

describe("language matching", () => {
  it("maps browser language tags to the supported locales", async () => {
    const { matchLocale } = await import("@/lib/i18n");
    const cases: [string, string | null][] = [
      ["en-GB", "en"], ["de-AT", "de"], ["de", "de"], ["es-419", "es"], ["fr-CA", "fr"], ["it", null],
      ["pt-PT", "pt-BR"], ["pt", "pt-BR"], ["pt-br", "pt-BR"], ["pt_BR", "pt-BR"],
      ["zh-CN", "zh-Hans"], ["zh-Hans-SG", "zh-Hans"], ["zh", "zh-Hans"], ["zh-TW", null], ["zh-Hant", null], ["zh-HK", null],
      ["in-ID", "id"], ["id", "id"], ["ja-JP", "ja"], ["ko-KR", "ko"], ["ru-RU", "ru"], ["vi-VN", "vi"], ["th-TH", "th"],
      ["xx", null], ["", null], ["constructor", null], ["__proto__", null],
    ];
    for (const [tag, want] of cases) expect([tag, matchLocale(tag)]).toEqual([tag, want]);
  });

  it("takes the first browser language it supports, unless one was chosen in the app", async () => {
    const { initialLanguage } = await import("@/lib/i18n");
    const prefer = (languages: string[], language: string) => {
      Object.defineProperty(navigator, "languages", { value: languages, configurable: true });
      Object.defineProperty(navigator, "language", { value: language, configurable: true });
    };
    try {
      window.localStorage.clear();
      prefer(["xx", "zh-TW", "fr-CA", "de"], "xx");
      expect(initialLanguage()).toBe("fr");
      prefer(["it-IT"], "ko-KR");
      expect(initialLanguage()).toBe("ko");
      prefer(["it-IT"], "it-IT");
      expect(initialLanguage()).toBe("en");
      prefer(["de"], "de");
      window.localStorage.setItem("moleculeforge.locale", "ja");
      expect(initialLanguage()).toBe("ja");
      window.localStorage.setItem("moleculeforge.locale", "constructor");
      expect(initialLanguage()).toBe("de");
    } finally {
      window.localStorage.clear();
      // The own properties shadowed jsdom's getters; removing them restores the defaults.
      delete (navigator as unknown as Record<string, unknown>).languages;
      delete (navigator as unknown as Record<string, unknown>).language;
    }
  });

  it("loads every language's three catalogues on demand", async () => {
    const { initI18n, LOCALES } = await import("@/lib/i18n");
    const i18n = await initI18n();
    const english = i18n.getFixedT("en")("validation.valid");
    for (const { code } of LOCALES) {
      await i18n.changeLanguage(code);
      for (const ns of ["common", "elements", "issues"]) expect([code, ns, i18n.hasResourceBundle(code, ns)]).toEqual([code, ns, true]);
      if (code !== "en") expect([code, i18n.t("validation.valid")]).not.toEqual([code, english]);
    }
    await i18n.changeLanguage("en");
  });
});

describe("plurals and numbers inside sentences", () => {
  it("agrees nouns with counts in English and the other languages that inflect them", async () => {
    const { initI18n } = await import("@/lib/i18n");
    const i18n = await initI18n();
    const en = i18n.getFixedT("en");
    expect(en("status.ready", { device: "CPU", cores: 1 })).toBe("Ready · CPU · 1 core");
    expect(en("status.ready", { device: "CPU", cores: 8 })).toBe("Ready · CPU · 8 cores");
    expect(en("simulate.cpu", { cores: 1, threads: 1 })).toBe("1 core · 1 thread in use");
    expect(en("simulate.threads", { threads: 12 })).toBe("12 threads in use");
    expect(en("lite.hardware", { cores: 1 })).toBe("Runs on this device with WebAssembly · 1 CPU thread");
    expect(en("issues:code.VALENCE_EXCEEDED", { element: "He", atom: 1, valence: 1, charge: 0, allowed: 0 })).toBe(
      "He atom 1 has 1 bond; the maximum with charge 0 is 0.",
    );
    expect(en("issues:code.VALENCE_EXCEEDED", { element: "H", atom: 2, valence: 2, charge: 0, allowed: 1 })).toBe(
      "H atom 2 has 2 bonds; the maximum with charge 0 is 1.",
    );
    for (const [lng, one, many] of [
      ["de", "1 CPU-Thread", "4 CPU-Threads"],
      ["es", "1 hilo de CPU", "4 hilos de CPU"],
      ["fr", "1 thread processeur", "4 threads processeur"],
      ["pt-BR", "1 thread de CPU", "4 threads de CPU"],
    ] as const) {
      await i18n.changeLanguage(lng);
      const t = i18n.getFixedT(lng);
      expect(t("lite.hardware", { cores: 1 })).toContain(one);
      expect(t("lite.hardware", { cores: 4 })).toContain(many);
    }
    await i18n.changeLanguage("ru");
    const ru = (radicals: number) => i18n.getFixedT("ru")("issues:code.RADICAL", { element: "C", atom: 1, radicals });
    expect(ru(1)).toBe("У атома 1 (C) 1 неспаренный электрон.");
    expect(ru(2)).toBe("У атома 1 (C) 2 неспаренных электрона.");
    expect(ru(5)).toBe("У атома 1 (C) 5 неспаренных электронов.");
    await i18n.changeLanguage("en");
  });

  it("writes element names in lower case inside sentences, except in German", async () => {
    const { nameInSentence } = await import("@/lib/i18n");
    expect(nameInSentence("Carbon", "en")).toBe("carbon");
    expect(nameInSentence("Azote", "fr")).toBe("azote");
    expect(nameInSentence("Nitơ", "vi")).toBe("nitơ");
    expect(nameInSentence("Углерод", "ru")).toBe("углерод");
    expect(nameInSentence("Kohlenstoff", "de")).toBe("Kohlenstoff");
    expect(nameInSentence("炭素", "ja")).toBe("炭素");
    expect(nameInSentence("คาร์บอน", "th")).toBe("คาร์บอน");
    expect(nameInSentence("Carbon", "not a tag!")).toBe("carbon");
  });

  it("joins sentences without a space after Chinese and Japanese full stops", async () => {
    const { joinSentences } = await import("@/lib/i18n");
    expect(joinSentences("Attach by atom 1.", "Pick another atom.")).toBe("Attach by atom 1. Pick another atom.");
    expect(joinSentences("原子1で結合します。", "別の原子を選べます。")).toBe("原子1で結合します。別の原子を選べます。");
    expect(joinSentences("通过原子 1 连接。", "可选其他原子。")).toBe("通过原子 1 连接。可选其他原子。");
    expect(joinSentences("ต่อผ่านอะตอมที่ 1", "เลือกอะตอมอื่นได้")).toBe("ต่อผ่านอะตอมที่ 1 เลือกอะตอมอื่นได้");
    expect(joinSentences("", "Only one.")).toBe("Only one.");
  });

  it("separates listed decimals with semicolons where the decimal mark is a comma", async () => {
    const { formatNumber, formatNumberList } = await import("@/lib/i18n");
    const list = (lng: string) => formatNumberList([0.12, 3.4].map((v) => formatNumber(v, lng, 2, true)), lng);
    expect(list("en")).toBe("0.12, 3.40");
    expect(list("ja")).toBe("0.12, 3.40");
    expect(list("de")).toBe("0,12; 3,40");
    expect(list("fr")).toBe("0,12; 3,40");
    expect(list("ru")).toBe("0,12; 3,40");
    expect(list("vi")).toBe("0,12; 3,40");
  });
});
