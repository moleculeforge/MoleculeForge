import { type InputHTMLAttributes, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatPlain, readDecimalReadings } from "@/lib/i18n";
import { composing } from "@/lib/keys";
import { cx, inputClass } from "./primitives";

/** The numbers a field takes: from `min` to `max`, and only whole ones when `integer` is set. */
export interface NumberLimit {
  min: number;
  max: number;
  integer?: boolean;
}

/** Whether `limit` allows `value`. */
export const within = (limit: NumberLimit, value: number) =>
  Number.isFinite(value) && value >= limit.min && value <= limit.max && (!limit.integer || Number.isInteger(value));

/**
 * The number `text` holds in language `lng`, if it is one `limit` allows; otherwise null. A decimal comma counts as a
 * point. Text that may also be a whole number with a thousands separator ("1,000" in English) is that number where
 * only it fits, the decimal where only that fits, and nothing where both do.
 */
export function readAllowed(limit: NumberLimit, text: string, lng: string): number | null {
  const fits = readDecimalReadings(text, lng).filter((value) => within(limit, value));
  // -0 (typed "-0") is shown and passed on as 0.
  return fits.length === 1 ? fits[0]! + 0 : null;
}

const decimalsOf = (n: number) => (String(n).includes("e") ? 10 : (String(n).split(".")[1] ?? "").length);

/** `base` moved by one `step` up or down, kept within `limit`, without the binary noise of 0.1 + 0.2. */
export function stepped(base: number, direction: 1 | -1, step: number, limit: NumberLimit): number {
  let next = Number((base + direction * step).toFixed(Math.min(10, Math.max(decimalsOf(step), decimalsOf(base)))));
  if (limit.integer) next = Math.round(next);
  return Math.min(limit.max, Math.max(limit.min, next)) + 0;
}

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max" | "step"> & {
  value: number;
  onChange: (value: number) => void;
  limit: NumberLimit;
  /** What ArrowUp and ArrowDown add or take away. */
  step?: number;
  testId?: string;
};

/**
 * A number field that passes on only numbers `limit` allows, written with the interface language's decimal mark and
 * read with either mark, as the builder's value field is (a thousands separator only where the decimal cannot be meant). It is a text field with the spin button role, not the
 * browser's number field: that one reads and writes numbers in the system's format, so on an English system it
 * dropped a typed decimal comma ("1,5" became 15, which a pressure or a scan distance accepts) while the rest of a
 * German interface wrote commas; and bound to the number itself it showed 0 when emptied, or put its old number back
 * at the first key that made the text invalid (selecting 1 and typing 0.98 gave 1.98). The field edits its own text,
 * so an emptied field, a "-" or a "0," on the way to a number stays as typed. While the text is not an allowed number
 * the field is marked invalid and the number before it stays in use; leaving the field shows that number again.
 * ArrowUp and ArrowDown step it by `step`. Phones show a number pad, except where the number may be negative: their
 * decimal pads have no minus sign.
 */
export function NumberField({ value, onChange, limit, step = 1, testId, className, onBlur, onKeyDown, ...rest }: Props) {
  const { i18n } = useTranslation();
  const lng = i18n.language;
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(() => formatPlain(value, lng));
  // A number set from elsewhere (another control, a reset, a loaded calculation), or another language, replaces the
  // text; the number this field has just passed on does not, so "1," or "0.50" stays as it was typed.
  useEffect(() => {
    setText((current) => (document.activeElement === input.current && readDecimalReadings(current, lng).includes(value) ? current : formatPlain(value, lng)));
  }, [value, lng]);
  const current = readAllowed(limit, text, lng);
  return (
    <input
      {...rest}
      ref={input}
      type="text"
      role="spinbutton"
      inputMode={limit.min < 0 ? "text" : "decimal"}
      autoComplete="off"
      spellCheck={false}
      aria-valuemin={limit.min}
      aria-valuemax={limit.max}
      aria-valuenow={current ?? undefined}
      aria-invalid={current === null}
      value={text}
      data-testid={testId}
      className={cx(inputClass, className)}
      onChange={(e) => {
        setText(e.target.value);
        const next = readAllowed(limit, e.target.value, lng);
        if (next !== null) onChange(next);
      }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented || composing(e) || e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        const next = stepped(current ?? value, e.key === "ArrowUp" ? 1 : -1, step, limit);
        setText(formatPlain(next, lng));
        onChange(next);
      }}
      onBlur={(e) => {
        setText(formatPlain(value, lng));
        onBlur?.(e);
      }}
    />
  );
}
