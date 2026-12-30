/** Global application state: navigation, theme, compute status, notifications. */
import { create } from "zustand";
import type { DocId } from "@/features/manual/content";
import type { Capabilities, Element } from "@/ipc/api";
import { readPreference, writePreference } from "@/lib/preferences";

export type View = "build" | "elements" | "library" | "simulate" | "quantum" | "manual" | "play";

/** Where the manual should open (help buttons, F1). ``nonce`` makes asking for the same place again count. */
export interface ManualTarget {
  doc: DocId;
  anchor?: string;
  nonce: number;
}
export type Theme = "light" | "dark";
export type ToastTone = "success" | "info" | "warning" | "danger";

export interface Toast {
  id: string;
  tone: ToastTone;
  title: string;
  body?: string;
  details?: string[];
  action?: { label: string; run: () => void };
}

interface AppState {
  view: View;
  theme: Theme;
  sidecar: "starting" | "ready" | "error";
  /** Why the compute engine is unavailable (an error, shown with errorText in the reader's current language). */
  sidecarError: unknown;
  /** Lite only: how far the in-browser engine has loaded (0-100) while it starts. */
  engineProgress: number | null;
  capabilities: Capabilities | null;
  elements: Element[];
  assistantOpen: boolean;
  paletteOpen: boolean;
  toasts: Toast[];
  onboardingDone: boolean;
  manualTarget: ManualTarget | null;
  setView: (view: View) => void;
  /** Opens the manual at a document and, optionally, a heading anchor in it. */
  openManual: (doc: DocId, anchor?: string) => void;
  setTheme: (theme: Theme) => void;
  setSidecar: (state: AppState["sidecar"], error?: unknown) => void;
  setEngineProgress: (percent: number | null) => void;
  setCapabilities: (caps: Capabilities) => void;
  setElements: (elements: Element[]) => void;
  toggleAssistant: (open?: boolean) => void;
  setPaletteOpen: (open: boolean) => void;
  pushToast: (toast: Omit<Toast, "id">) => string;
  dismissToast: (id: string) => void;
  completeOnboarding: () => void;
}

/** What the first-run guide leaves in the preferences once finished or skipped. It names the guide: 1.0.x's
 *  guide, for the 2D canvas, left "done", so whoever finished that one is shown the 3D builder's guide once. */
export const ONBOARDING_DONE = "done-3d";

const initialTheme = (): Theme => {
  const saved = readPreference("theme");
  if (saved === "light" || saved === "dark") return saved;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

/** A game server says in the page itself that the page comes from it. */
export const fromGameServer = (): boolean => document.querySelector('meta[name="mf-game-api"]') !== null;
/** The workbench comes first, except on a MoleculeForge game server and behind a link into the game. */
const initialView = (): View =>
  typeof document !== "undefined" && (fromGameServer() || window.location.hash.startsWith("#play")) ? "play" : "build";

export const useApp = create<AppState>((set) => ({
  view: initialView(),
  theme: initialTheme(),
  sidecar: "starting",
  sidecarError: null,
  engineProgress: null,
  capabilities: null,
  elements: [],
  assistantOpen: false,
  paletteOpen: false,
  toasts: [],
  onboardingDone: readPreference("onboarding") === ONBOARDING_DONE,
  manualTarget: null,
  setView: (view) => set({ view }),
  openManual: (doc, anchor) => set((s) => ({ view: "manual", manualTarget: { doc, anchor, nonce: (s.manualTarget?.nonce ?? 0) + 1 } })),
  setTheme: (theme) => {
    writePreference("theme", theme);
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },
  setSidecar: (sidecar, error) => set({ sidecar, sidecarError: error ?? null }),
  setEngineProgress: (engineProgress) => set({ engineProgress }),
  setCapabilities: (capabilities) => set({ capabilities }),
  setElements: (elements) => set({ elements }),
  toggleAssistant: (open) => set((s) => ({ assistantOpen: open ?? !s.assistantOpen })),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  pushToast: (toast) => {
    const id = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    // An identical message already on screen is replaced (its timer restarts) instead of stacking.
    set((s) => {
      const others = s.toasts.filter((t) => t.action || t.tone !== toast.tone || t.title !== toast.title || t.body !== toast.body);
      return { toasts: [...others.slice(-3), { ...toast, id }] };
    });
    return id;
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  completeOnboarding: () => {
    writePreference("onboarding", ONBOARDING_DONE);
    set({ onboardingDone: true });
  },
}));
