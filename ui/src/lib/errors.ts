/** Readable messages for failed calls. */
import i18next from "i18next";
import { RpcError } from "@/ipc/client";

const LITE_FEATURES = new Set(["md", "dock", "assistant", "quantum", "mmff", "formats", "pdf", "symmetry"]);

/** An error code, as the engines send it in the error's data (compute/mfcompute/qc/errors.py and the
 *  other raise sites; ui/scripts/check-i18n.mjs checks each has a translation). */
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

/**
 * The message to show for an error, in the reader's language when the engine sent a code for it
 * (``error.code.<CODE>``, with the code's parameters beside it in the error's data); otherwise, and
 * whenever the code's message cannot be formatted, the engine's English message. MoleculeForge Lite
 * answers requests that need the desktop engines with code DESKTOP_ONLY and the feature concerned.
 */
export function errorText(err: unknown): string {
  if (err instanceof RpcError) {
    const data = err.data !== null && typeof err.data === "object" && !Array.isArray(err.data) ? (err.data as Record<string, unknown>) : {};
    if (data.code === "DESKTOP_ONLY") {
      const feature = typeof data.feature === "string" && LITE_FEATURES.has(data.feature) ? data.feature : "generic";
      return i18next.t(`lite.error.${feature}`, { format: formatName(typeof data.format === "string" ? data.format : "") });
    }
    const code = typeof data.code === "string" && CODE.test(data.code) ? data.code : null;
    if (code !== null && i18next.exists(`error.code.${code}`)) {
      try {
        return i18next.t(`error.code.${code}`, { ...messageParams(data), defaultValue: err.message });
      } catch {
        return err.message;
      }
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}
