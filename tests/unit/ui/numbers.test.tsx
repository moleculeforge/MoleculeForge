/**
 * Audit loop 46: numbers typed and numbers written, in every language. Problem and fix messages, the repair report
 * (both engines) and the assistant's list of unchecked numbers wrote a decimal point in the seven languages that write
 * a decimal comma (Spanish, French, German, Brazilian Portuguese, Russian, Vietnamese, Indonesian), next to labels in
 * those languages. The number fields were the browser's own, which reads numbers in the system's format: on an English
 * system it dropped a typed comma ("1,5" became 15, which a pressure or a scan distance accepts), and bound to the
 * number itself it showed 0 when emptied and put its old number back at the first key that made the text invalid, so
 * selecting 1 and typing 0.98 gave 1.98, and an emptied dynamics field ran with 0 and failed with "Invalid params" in
 * English. The builder's value field refused a minus sign (−) and the full-width digits Japanese and Chinese input
 * methods type.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { NumberField, type NumberLimit, readAllowed, stepped } from "@/design-system/number-field";
import { fixText, issueText } from "@/features/canvas/actions";
import { reportStrings } from "@/features/canvas/RepairDialog";
import type { FixLog, RepairReport } from "@/ipc/schema";
import { decimalMark, formatDecimal, formatNumberList, formatPlain, initI18n, LOCALES, readDecimal, readDecimalReadings } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SRC = join(__dirname, "../../../ui/src");
const COMMA = new Set(["es", "fr", "de", "pt-BR", "ru", "vi", "id"]);

let i18next: Awaited<ReturnType<typeof initI18n>>;
beforeAll(async () => {
  i18next = await initI18n();
});

describe("numbers in problem and fix messages", () => {
  it.each(LOCALES.map((l) => l.code))("%s writes the decimals with its own mark", async (lng) => {
    await i18next.changeLanguage(lng);
    const move = { fix: { op: "moveAtom", params: { atom: 3, length: 1.09 }, description: "x" }, reason: "BOND_TOO_LONG", reasonParams: {}, before: {}, after: {} } as FixLog;
    const written: [string, number[]][] = [
      [issueText("ATOMS_OVERLAP", { a: 1, b: 2, distance: 0.123 }, "x"), [0.123]],
      [issueText("CLASH", { a: 1, b: 3, distance: 1.543, limit: 2.25 }, "x"), [1.543, 2.25]],
      [issueText("BOND_TOO_LONG", { a: 1, b: 2, length: 2.5, expected: 1.54 }, "x"), [2.5, 1.54]],
      [issueText("BOND_TOO_SHORT", { a: 1, b: 2, length: 0.9, expected: 1.54 }, "x"), [0.9, 1.54]],
      [fixText(move), [1.09]],
    ];
    for (const [message, numbers] of written) {
      expect(message).not.toBe("x");
      for (const n of numbers) expect(message).toContain(new Intl.NumberFormat(lng).format(n));
      if (COMMA.has(lng)) expect(message).not.toMatch(/\d\.\d/);
      else expect(message).not.toMatch(/\d,\d/);
    }
  });

  it("German, as a reader sees it", async () => {
    await i18next.changeLanguage("de");
    expect(issueText("BOND_TOO_LONG", { a: 1, b: 2, length: 2.5, expected: 1.54 }, "x")).toBe("Die Bindung 1–2 ist 2,5 Å lang; erwartet sind etwa 1,54 Å.");
    await i18next.changeLanguage("en");
    expect(issueText("BOND_TOO_LONG", { a: 1, b: 2, length: 2.5, expected: 1.54 }, "x")).toBe("Bond 1–2 is 2.5 Å; expected about 1.54 Å.");
  });
});

describe("the decimal mark a repair report is written with", () => {
  const report = { status: "repaired", molecule: {}, issuesFound: [], fixesApplied: [], finalIssues: [], methods: [] } as unknown as RepairReport;
  it.each(LOCALES.map((l) => l.code))("%s", async (lng) => {
    await i18next.changeLanguage(lng);
    expect(reportStrings(report)["decimal"]).toBe(COMMA.has(lng) ? "," : ".");
  });
});

describe("reading and writing numbers", () => {
  it.each([
    ["1.5", 1.5], ["1,5", 1.5], [" 2 ", 2], [".5", 0.5], [",5", 0.5], ["5.", 5], ["+3", 3], ["-12,5", -12.5],
    ["−120", -120], ["‑3", -3], ["‐3", -3], ["１．５", 1.5], ["－１，５", -1.5], ["１２０", 120],
  ])("reads %j as %d", (text, value) => {
    expect(readDecimal(text)).toBe(value);
  });

  it.each(["", " ", "-", ",", "1,000.5", "1.000,5", "1 000", "1e3", "0x10", "1..2", "1,,2", "Infinity", "abc", "1.5 Å", "٣"])("refuses %j", (text) => {
    expect(readDecimal(text)).toBeNaN();
  });

  it("writes numbers to be edited with the language's mark, ungrouped, and reads them back", () => {
    expect([formatPlain(298.15, "de"), formatPlain(1_000_000, "de"), formatPlain(0.1 + 0.2, "en"), formatPlain(-0, "fr"), formatPlain(-12.5, "ru")]).toEqual([
      "298,15", "1000000", "0.3", "0", "-12,5",
    ]);
    for (const { code } of LOCALES) {
      for (const value of [298.15, -12.5, 0.001, 1_000_000, 0.98, -360]) expect(readDecimal(formatPlain(value, code))).toBe(value);
    }
    expect([formatDecimal(1.5, "de", 3), formatDecimal(-120, "fr", 1), formatDecimal(1.5, "ja", 3)]).toEqual(["1,500", "-120,0", "1.500"]);
  });

  it("knows each language's decimal mark, and separates a list of decimals with semicolons where it is a comma", () => {
    for (const { code } of LOCALES) expect(decimalMark(code)).toBe(COMMA.has(code) ? "," : ".");
    expect(decimalMark("not a language tag!")).toBe(".");
    expect(formatNumberList(["0,12", "0,34"], "de")).toBe("0,12; 0,34");
    expect(formatNumberList(["0.12", "0.34"], "en")).toBe("0.12, 0.34");
  });

  it.each([
    ["1,000", "en", [1, 1000]], ["1.000", "de", [1, 1000]], ["1.000", "pt-BR", [1, 1000]], ["-1,000", "ja", [-1, -1000]], ["１，０００", "zh-Hans", [1, 1000]],
    ["12,345", "en", [12.345, 12345]], ["1,000", "de", [1]], ["1.000", "en", [1]], ["1.000", "fr", [1]], ["1,000", "ru", [1]], ["0,001", "en", [0.001]],
    ["1,5", "en", [1.5]], ["1,0000", "en", [1]], ["1234,567", "en", [1234.567]], ["1,000.5", "en", []], ["", "en", []],
  ] as const)("reads %j in %s as %j", (text, lng, readings) => {
    expect(readDecimalReadings(text, lng)).toEqual(readings);
  });

  it("takes a thousands separator only where the decimal cannot be meant, and refuses text that may be either", () => {
    const pressure = { min: 0.001, max: 10_000 };
    expect([readAllowed(pressure, "1,000", "en"), readAllowed(pressure, "1.000", "de"), readAllowed(pressure, "1,000", "de"), readAllowed(pressure, "1.000", "en")]).toEqual([null, null, 1, 1]);
    expect(readAllowed({ min: 256, max: 2_000_000, integer: true }, "4,096", "en")).toBe(4096);
    expect(readAllowed({ min: 10, max: 2000 }, "1,500", "en")).toBe(1500);
    expect(readAllowed({ min: 0.01, max: 360 }, "1,500", "en")).toBe(1.5);
    expect(readAllowed({ min: 10, max: 2000 }, "1.500", "de")).toBe(1500);
  });

  it("allows only what a field's limit allows, and steps without binary noise", () => {
    const scale = { min: 0.5, max: 1.5 };
    const steps = { min: 1000, max: 1_000_000, integer: true };
    expect([readAllowed(scale, "0,98", "en"), readAllowed(scale, "0.98", "de"), readAllowed(scale, "0", "en"), readAllowed(scale, "", "en"), readAllowed(scale, "098", "en")]).toEqual([0.98, 0.98, null, null, null]);
    expect([readAllowed(steps, "1500", "en"), readAllowed(steps, "1500.5", "en"), readAllowed(steps, "1,5", "de"), readAllowed(steps, "10.000", "en")]).toEqual([1500, null, null, null]);
    expect(Object.is(readAllowed({ min: -20, max: 20, integer: true }, "-0", "en"), 0)).toBe(true);
    expect([stepped(0.98, 1, 0.001, scale), stepped(0.1, 1, 0.2, { min: 0, max: 1 }), stepped(298.15, 1, 0.01, { min: 1, max: 10_000 })]).toEqual([0.981, 0.3, 298.16]);
    expect([stepped(1.5, 1, 0.001, scale), stepped(-20, -1, 1, { min: -20, max: 20, integer: true }), stepped(4096, 1, 256, { min: 256, max: 2_000_000, integer: true })]).toEqual([1.5, -20, 4352]);
  });
});

describe("number fields", () => {
  let root: Root | null = null;
  afterEach(async () => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    await i18next.changeLanguage("en");
  });

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

  function mount(initial: number, limit: NumberLimit, step?: number) {
    const passed: number[] = [];
    let fromOutside: (value: number) => void = () => undefined;
    function Form() {
      const [value, setValueState] = useState(initial);
      fromOutside = setValueState;
      return (
        <NumberField
          id="n"
          value={value}
          limit={limit}
          step={step}
          onChange={(v) => {
            passed.push(v);
            setValueState(v);
          }}
        />
      );
    }
    const container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    act(() => root!.render(<Form />));
    const input = container.querySelector("input")!;
    act(() => input.focus());
    return {
      input,
      passed,
      type: (text: string) =>
        act(() => {
          setValue.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }),
      press: (key: string) => act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))),
      leave: () => act(() => input.blur()),
      setFromOutside: (value: number) => act(() => fromOutside(value)),
    };
  }

  it("takes 0.98 typed over 1 key by key, without putting 1 back", () => {
    const field = mount(1, { min: 0.5, max: 1.5 }, 0.001);
    for (const [typed, invalid] of [["0", true], ["0.", true], ["0.9", false], ["0.98", false]] as const) {
      field.type(typed);
      expect(field.input.value).toBe(typed);
      expect(field.input.getAttribute("aria-invalid")).toBe(String(invalid));
    }
    expect(field.passed).toEqual([0.9, 0.98]);
  });

  it("writes German numbers with a comma and reads a comma or a point", async () => {
    await i18next.changeLanguage("de");
    const field = mount(1.5, { min: 0.5, max: 1.5 }, 0.001);
    expect(field.input.value).toBe("1,5");
    field.type("0,98");
    field.type("0.97");
    expect(field.passed).toEqual([0.98, 0.97]);
    field.leave();
    expect(field.input.value).toBe("0,97");
  });

  it("marks an emptied field invalid, keeps its number and shows it again when left", () => {
    const field = mount(300, { min: 10, max: 2000 });
    field.type("");
    expect([field.input.value, field.input.getAttribute("aria-invalid"), field.passed]).toEqual(["", "true", []]);
    field.leave();
    expect([field.input.value, field.input.getAttribute("aria-invalid")]).toEqual(["300", "false"]);
  });

  it("keeps the text as typed while it means the number passed on", () => {
    const field = mount(1.2, { min: 0.5, max: 1.5 });
    field.type("1.50");
    field.type("1,");
    expect([field.input.value, field.passed]).toEqual(["1,", [1.5, 1]]);
    field.type("1,3");
    field.leave();
    expect(field.input.value).toBe("1.3");
  });

  it("shows a number set from elsewhere", () => {
    const field = mount(1, { min: 0.5, max: 1.5 });
    field.type("1.2");
    field.setFromOutside(0.95);
    expect(field.input.value).toBe("0.95");
  });

  it("refuses 1,000 in English where both 1 and 1000 fit, and takes it where only 1000 does", () => {
    const pressure = mount(1, { min: 0.001, max: 10_000 }, 0.1);
    pressure.type("1,000");
    expect([pressure.input.getAttribute("aria-invalid"), pressure.passed]).toEqual(["true", []]);
    pressure.type("1000");
    expect(pressure.passed).toEqual([1000]);
    act(() => root?.unmount());
    const memory = mount(2048, { min: 256, max: 2_000_000, integer: true }, 256);
    memory.type("4,096");
    expect([memory.input.getAttribute("aria-invalid"), memory.passed]).toEqual(["false", [4096]]);
  });

  it("takes only whole numbers where the limit says so", () => {
    const field = mount(5000, { min: 1000, max: 1_000_000, integer: true }, 1000);
    field.type("1500.5");
    expect(field.input.getAttribute("aria-invalid")).toBe("true");
    field.type("1500");
    expect(field.passed).toEqual([1500]);
  });

  it("steps with ArrowUp and ArrowDown, within the limit", () => {
    const field = mount(1.498, { min: 0.5, max: 1.5 }, 0.001);
    field.press("ArrowUp");
    expect([field.input.value, field.passed]).toEqual(["1.499", [1.499]]);
    field.press("ArrowUp");
    field.press("ArrowUp");
    expect([field.input.value, field.passed.at(-1)]).toEqual(["1.5", 1.5]);
    field.press("ArrowDown");
    expect(field.input.value).toBe("1.499");
  });

  it("is a spin button with its range; phones get a number pad unless the number may be negative", () => {
    const scale = mount(1, { min: 0.5, max: 1.5 });
    expect([scale.input.type, scale.input.getAttribute("role"), scale.input.inputMode]).toEqual(["text", "spinbutton", "decimal"]);
    expect(["aria-valuemin", "aria-valuemax", "aria-valuenow"].map((a) => scale.input.getAttribute(a))).toEqual(["0.5", "1.5", "1"]);
    scale.type("");
    expect(scale.input.hasAttribute("aria-valuenow")).toBe(false);
    act(() => root?.unmount());
    const charge = mount(0, { min: -20, max: 20, integer: true });
    expect(charge.input.inputMode).toBe("text");
  });
});

describe("the source", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
    });

  it("has no browser number field: numbers are typed in NumberField or the builder's value field", () => {
    const offenders = files(SRC).filter((f) => /type=["{]+number|type:\s*"number"/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("lists the assistant's unchecked numbers with the language's separator", () => {
    const panel = readFileSync(join(SRC, "features/assistant/AssistantPanel.tsx"), "utf8");
    expect(panel).toMatch(/t\("assistant\.unsupported", \{ values: formatNumberList\(turn\.meta\.unsupported, i18n\.language\) \}\)/);
    expect(panel).not.toMatch(/unsupported\.join\(/);
  });
});
