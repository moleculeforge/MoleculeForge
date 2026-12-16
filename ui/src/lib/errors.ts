/** Readable messages for failed calls. */
import i18next from "i18next";
import { RpcError } from "@/ipc/client";

const LITE_FEATURES = new Set(["md", "dock", "assistant", "quantum", "mmff", "formats", "pdf", "symmetry"]);

/** An error code, as the engines and the desktop shell send it in the error's data (compute/mfcompute/qc/errors.py,
 *  the other raise sites and app-shell/src-tauri/src; ui/scripts/check-i18n.mjs checks each has a translation). */
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const PARAM = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
/** Option names i18next reads from t()'s second argument, which an engine's data must not set. */
const I18NEXT_OPTIONS = new Set([
  "context", "count", "defaultValue", "fallbackLng", "interpolation", "joinArrays", "keySeparator", "lng", "lngs",
  "ns", "nsSeparator", "ordinal", "postProcess", "replace", "returnDetails", "returnObjects", "skipInterpolation",
]);
/** File formats as people write them; anything else is shown in capitals (sdf → SDF). */
const FORMAT_NAMES: Record<string, string> = { smiles: "SMILES", inchi: "InChI", json: "JSON", molfile: "Molfile" };

export function formatName(format: string): string {
  return FORMAT_NAMES[format.toLowerCase()] ?? format.toUpperCase();
}

/** The parameters an error's data carries for its message: strings and finite numbers only. */
function messageParams(data: Record<string, unknown>): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === "code" || !PARAM.test(key) || I18NEXT_OPTIONS.has(key)) continue;
    if (typeof value === "string") params[key] = key === "format" ? formatName(value) : value;
    else if (typeof value === "number" && Number.isFinite(value)) params[key] = value;
  }
  return params;
}

/** The most of an error's English text shown after the message in the reader's language. */
const DETAIL_LIMIT = 300;

/** An error's data: an RpcError's, or the object the desktop shell rejects a command with ({ code, ...parameters },
 *  app-shell/src-tauri/src/files.rs). */
function dataOf(err: unknown): Record<string, unknown> {
  const data = err instanceof RpcError ? err.data : err;
  return data !== null && typeof data === "object" && !Array.isArray(data) && !(data instanceof Error) ? (data as Record<string, unknown>) : {};
}

/** An error's own text, in English as the engine, the shell or the browser wrote it (shortened past DETAIL_LIMIT). */
function detailOf(err: unknown, data: Record<string, unknown>): string {
  let text = "";
  if (err instanceof Error) text = err.message;
  else if (typeof err === "string") text = err;
  else if (typeof data.detail === "string") text = data.detail;
  else if (typeof data.code === "string") text = data.code;
  else {
    try {
      text = JSON.stringify(err) ?? String(err);
    } catch {
      text = String(err);
    }
  }
  text = text.trim();
  return text.length > DETAIL_LIMIT ? `${text.slice(0, DETAIL_LIMIT - 1)}…` : text;
}

/**
 * An error that has no message of its own in the reader's language: what failed, in their language (the compute
 * engine, or anything else), with the error's own English text after it in brackets, so it can still be looked up
 * or reported.
 */
function fallbackText(err: unknown, data: Record<string, unknown>): string {
  const message = i18next.t(err instanceof RpcError ? "error.engine" : "error.unexpected");
  const detail = detailOf(err, data);
  return detail ? i18next.t("error.detail", { message, detail }) : message;
}

/**
 * The message to show for an error, in the reader's language. Engines and the desktop shell send a code for each
 * error a person can meet (``error.code.<CODE>``, with the code's parameters beside it in the error's data);
 * MoleculeForge Lite answers requests that need the desktop engines with code DESKTOP_ONLY and the feature concerned.
 * Any other error, and one whose message cannot be formatted, is named in the reader's language with its own English
 * text after it (fallbackText).
 */
export function errorText(err: unknown): string {
  const data = dataOf(err);
  if (err instanceof RpcError && data.code === "DESKTOP_ONLY") {
    const feature = typeof data.feature === "string" && LITE_FEATURES.has(data.feature) ? data.feature : "generic";
    return i18next.t(`lite.error.${feature}`, { format: formatName(typeof data.format === "string" ? data.format : "") });
  }
  const code = typeof data.code === "string" && CODE.test(data.code) ? data.code : null;
  if (code !== null && i18next.exists(`error.code.${code}`)) {
    try {
      return i18next.t(`error.code.${code}`, { ...messageParams(data), defaultValue: fallbackText(err, data) });
    } catch {
      return fallbackText(err, data);
    }
  }
  return fallbackText(err, data);
}
