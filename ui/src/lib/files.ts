/**
 * File open/save. In the desktop shell, native dialogs run in Rust and only paths the user
 * picked can be read or written (see app-shell/src-tauri/src/files.rs). In the browser
 * (MoleculeForge Lite, development, e2e) a file input and a download link are used instead, and
 * the Android app saves through its own bridge (the system "save as" picker).
 */
import i18next from "i18next";
import { IS_LITE } from "./edition";

export interface FileFilter {
  name: string;
  extensions: string[];
}

/** The largest file that can be opened, in MB (the desktop shell's MAX_OPEN_BYTES, app-shell/src-tauri/src/files.rs). */
export const MAX_OPEN_MB = 64;

/** An error's own text (a DOMException is not an Error everywhere). */
const messageOf = (err: unknown): string =>
  typeof (err as { message?: unknown } | null)?.message === "string" ? (err as { message: string }).message : String(err);

const isTauri = () => typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);

/** A file-name stem from a molecule name: letters (with their combining marks, e.g. Thai vowels),
 * digits, "_" and "-" are kept; every other run of characters becomes "_". */
export function fileStem(name: string): string {
  return (name || "molecule").replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "_");
}

/**
 * The text a file holds, by the desktop shell's rules (text_of in app-shell/src-tauri/src/files.rs): UTF-8, or UTF-16 with
 * its byte-order mark. Each byte of an older character set becomes "\ufffd"; null for data that is no text.
 */
export function textOf(bytes: Uint8Array): string | null {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    return new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return bytes.includes(0) ? null : new TextDecoder().decode(bytes);
  }
}

/**
 * The text of a file the person picks, or null if they cancel. A file that cannot be opened rejects with the error
 * the desktop shell sends ({ code, ...parameters }, shown by errorText): larger than MAX_OPEN_MB, no text, or unreadable.
 */
export async function openTextFile(filters: FileFilter[]): Promise<{ name: string; text: string } | null> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<{ name: string; text: string } | null>("open_text_file", { filters });
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(",");
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      if (file.size > MAX_OPEN_MB * 1024 * 1024) {
        reject({ code: "FILE_TOO_LARGE", size: Math.ceil(file.size / (1024 * 1024)), limit: MAX_OPEN_MB });
        return;
      }
      file.arrayBuffer().then(
        (data) => {
          const text = textOf(new Uint8Array(data));
          if (text === null) reject({ code: "FILE_NOT_TEXT" });
          else resolve({ name: file.name, text });
        },
        (err: unknown) => reject({ code: "FILE_UNREADABLE", detail: messageOf(err) }),
      );
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** The model chooser needs the desktop shell: it remembers the pick so only that file can be loaded. */
export const canChooseModel = (): boolean => isTauri();

export async function chooseModelFile(): Promise<{ name: string; path: string; sizeBytes: number } | null> {
  if (!isTauri()) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<{ name: string; path: string; sizeBytes: number } | null>("choose_model", { filterName: i18next.t("assistant.model.fileType") });
}

declare global {
  interface Window {
    /** The Android app's message channel (android/.../MainActivity.kt, WebViewCompat.addWebMessageListener),
     * injected only into the app's own origin. It saves through the system "Save as" picker. */
    MoleculeForgeAndroid?: {
      postMessage(message: string): void;
      addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
    };
  }
}

const pendingSaves = new Map<string, (saved: boolean) => void>();
let androidListening = false;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function saveOnAndroid(bridge: NonNullable<Window["MoleculeForgeAndroid"]>, name: string, bytes: Uint8Array): Promise<boolean> {
  if (!androidListening) {
    androidListening = true;
    bridge.addEventListener("message", (event) => {
      try {
        const reply = JSON.parse(String(event.data)) as { type?: string; requestId?: string; saved?: boolean };
        if (reply.type !== "saved" || !reply.requestId) return;
        pendingSaves.get(reply.requestId)?.(reply.saved === true);
        pendingSaves.delete(reply.requestId);
      } catch {
        /* not a reply to a save */
      }
    });
  }
  const requestId = `save-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve) => {
    pendingSaves.set(requestId, resolve);
    bridge.postMessage(JSON.stringify({ type: "save", requestId, name, base64: bytesToBase64(bytes) }));
  });
}

export async function saveFile(defaultName: string, data: string | Uint8Array, filters: FileFilter[]): Promise<boolean> {
  if (window.MoleculeForgeAndroid) {
    return saveOnAndroid(window.MoleculeForgeAndroid, defaultName, typeof data === "string" ? new TextEncoder().encode(data) : data);
  }
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const bytes = typeof data === "string" ? Array.from(new TextEncoder().encode(data)) : Array.from(data);
    return invoke<boolean>("save_file", { defaultName, bytes, filters });
  }
  const blob = new Blob([typeof data === "string" ? data : new Uint8Array(data)], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = defaultName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  return true;
}

/** Files the app can open, named in the reader's language. MoleculeForge Lite reads SDF, MOL and SMILES; InChI,
 * XYZ (bond perception) and PDB need the desktop app's RDKit build. */
export function moleculeFilters(): FileFilter[] {
  const extensions = IS_LITE ? ["sdf", "mol", "smi", "smiles"] : ["sdf", "mol", "smi", "smiles", "inchi", "xyz", "pdb"];
  return [{ name: i18next.t("io.moleculeFiles"), extensions }];
}

export function formatFromName(name: string): "sdf" | "mol" | "smiles" | "inchi" | "xyz" | "pdb" | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "sdf" || ext === "mol" || ext === "xyz" || ext === "pdb" || ext === "inchi") return ext;
  if (ext === "smi" || ext === "smiles") return "smiles";
  return null;
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
