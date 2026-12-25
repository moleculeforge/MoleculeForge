/** T16/T22: three pieces of the game's screens that have gone wrong before, as a browser sees them. */
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthDialog } from "@/game/auth/AuthDialog";
import DecorateScreen from "@/game/screens/DecorateScreen";
import { SimulatorHostViewport } from "@/game/bridge/viewportHost";
import { Drawer } from "@/game/studio/Drawer";
import type { Live } from "@/game/studio/live";
import { openAuth, useGame } from "@/game/state/game";
import { ServiceError } from "@/game/service";
import { initI18n } from "@/lib/i18n";
import { loadStrings } from "@/game/strings";
import { TooltipProvider } from "@/design-system/primitives";

/** The 3D viewer needs a graphics card; here it only has to say how it was asked to lay itself out. */
vi.mock("@/features/canvas/Viewer3D", () => ({
  Viewer3D: ({ className, testId }: { className?: string; testId?: string }) => <div data-testid={testId} className={className} />,
}));
/** The lab's room is 3D as well; here only the molecules it was given matter. */
vi.mock("@/game/lab/LabStage", () => ({
  LabStage: ({ layout }: { layout: { items: readonly { molecule?: string }[] } }) => (
    <div data-testid="lab-stage" data-molecules={layout.items.flatMap((i) => i.molecule ?? []).join(" ")} />
  ),
}));

let i18next: Awaited<ReturnType<typeof initI18n>>;
beforeAll(async () => {
  i18next = await initI18n();
  await loadStrings();
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const render = (node: ReactNode) => {
  container = document.createElement("div");
  document.body.append(container);
  act(() => {
    root = createRoot(container!);
    root.render(<TooltipProvider>{node}</TooltipProvider>);
  });
};
// The dialog opens in a portal, so look through the whole page, not only our own corner of it.
const testId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const type = (id: string, value: string) => {
  const field = testId(id) as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const click = (id: string) => act(() => void (testId(id) as HTMLElement).click());
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};

beforeEach(() => {
  useGame.setState({ auth: null, profile: null, service: null, health: null, codex: null, visiting: null });
});
afterEach(async () => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  useGame.setState({ auth: null, profile: null, service: null, health: null });
  await i18next.changeLanguage("en");
});

describe("the sign-in dialog", () => {
  const service = (over: Record<string, unknown>) => ({ online: true, oauthUrl: () => "/oauth", ...over });

  it("says what went wrong beside the field it is about", async () => {
    useGame.setState({ service: service({ signIn: () => Promise.reject(new ServiceError("CREDENTIALS", 401)) }) as never, health: { ok: true, email: true, oauth: [] } as never });
    render(<AuthDialog />);
    act(() => openAuth("signIn"));
    type("auth-identifier", "pal@example.org");
    type("auth-password", "a-long-enough-password");
    click("auth-submit");
    await settle();
    expect(testId("auth-problem")!.textContent).toMatch(/\w/);
    expect(useGame.getState().auth).toBe("signIn");
  });

  it("goes on to the code, and back to the name when somebody took it meanwhile", async () => {
    const calls: string[] = [];
    useGame.setState({
      service: service({
        signUp: () => {
          calls.push("signUp");
          return Promise.resolve({ pending: true });
        },
        verifyCode: () => Promise.reject(new ServiceError("HANDLE_TAKEN", 409)),
      }) as never,
      health: { ok: true, email: true, oauth: [] } as never,
    });
    render(<AuthDialog />);
    act(() => openAuth("signUp"));
    type("auth-handle", "Pipette_Pal");
    type("auth-email", "pal@example.org");
    type("auth-password", "a-long-enough-password");
    click("auth-submit");
    await settle();
    expect(calls).toEqual(["signUp"]);
    expect(useGame.getState().auth).toBe("code");
    type("auth-code", "123456");
    click("auth-submit");
    await settle();
    expect(useGame.getState().auth).toBe("signUp");
    expect(testId("auth-handle-problem")?.textContent).toMatch(/\w/);
  });

  it("asks for nothing by mail when the server cannot send any", async () => {
    useGame.setState({ service: service({}) as never, health: { ok: true, email: false, oauth: [] } as never });
    render(<AuthDialog />);
    act(() => openAuth("signUp"));
    expect(testId("no-mail")).not.toBeNull();
    expect(testId("auth-submit")).toBeNull();
  });
});

describe("the drawer during a calculation", () => {
  const live: Live = {
    formula: "C6H6", mass: 78.114, base: 240, charge: 0, unsaturation: 4, rings: 1, aromatic: 1,
    dipole: 0, measured: null, ionic: false, polar: false, groups: [], centres: [], doubles: [],
  };

  it("shows every measurement while nothing is being asked", () => {
    render(<Drawer live={live} />);
    const text = container!.textContent!;
    expect(text).toContain("78.114");
    expect(text).toContain("4");
  });

  it("holds back exactly the rows the question asks about", () => {
    render(<Drawer live={live} asked={new Set(["rings", "unsaturation"])} />);
    const text = container!.textContent!;
    expect(text).toContain("78.114");
    expect(text).not.toMatch(/1 ring/i);
    expect(text.match(/You're working this out/g)).toHaveLength(2);
  });

  it("offers to mirror a centre or turn a double bond only while the drawing can still change", () => {
    const chiral = { ...live, centres: [{ atom: 2, label: "S" }], doubles: [{ bond: 4, label: "E" }] };
    render(<Drawer live={chiral} />);
    expect(["flip-centre-2", "flip-double-4"].map((id) => testId(id)?.textContent)).toEqual(["Mirror", "Turn over"]);
    act(() => root!.render(<TooltipProvider><Drawer live={chiral} drawing={false} /></TooltipProvider>));
    expect(["flip-centre-2", "flip-double-4"].map(testId)).toEqual([null, null]);
    expect(container!.textContent).toMatch(/Atom 3.*S/);
  });

  it("says a molecule is made of ions instead of printing a dipole", () => {
    render(<Drawer live={{ ...live, ionic: true, polar: true }} />);
    expect(container!.textContent).toContain("made of ions");
  });
});

describe("the decorating screen", () => {
  const codex = (keys: readonly string[]) => ({
    cards: keys.map((key) => ({ key, hash: key, formula: "H2O", best: 100, timesBuilt: 1, discoveredAt: "2026-12-01" })),
    albums: [], quests: [], storyMolecules: [], tips: {}, owned: [], stardust: 0, mysteryDays: [],
  });

  it("waits for the Codex instead of showing a lab without its molecules", async () => {
    // A terrarium holds a molecule the player has built, so a lab drawn before the Codex arrives is empty.
    useGame.setState({ service: { online: false } as never, codex: null, visiting: null, lab: { items: [{ item: "TERRARIUM", molecule: "caffeine", x: 0, z: 0, turn: 0 }], outfit: null } as never });
    render(<DecorateScreen />);
    expect(testId("decorate")).toBeNull();
    expect(testId("lab-stage")).toBeNull();
    expect(document.querySelector('[role="status"]')).not.toBeNull();

    act(() => useGame.setState({ codex: codex(["caffeine"]) as never }));
    await settle();
    expect(testId("decorate")).not.toBeNull();
    expect(testId("lab-stage")!.getAttribute("data-molecules")).toContain("caffeine");
  });
});

describe("the simulator's canvas inside the game", () => {
  it("fills its host, whatever the viewer's own layout says", () => {
    render(<SimulatorHostViewport className="h-96" />);
    const canvas = testId("studio-3d")!;
    // "!absolute" beats the viewer's own "relative": without it the canvas collapsed and taps missed.
    expect(canvas.className).toContain("!absolute");
    expect(canvas.className).toContain("inset-0");
    expect(testId("host-viewport")!.className).toContain("relative");
  });

  it("hands the overlay the size it measured", () => {
    const sizes: { width: number; height: number }[] = [];
    render(<SimulatorHostViewport overlay={(box) => {
      sizes.push({ width: box.width, height: box.height });
      return <div data-testid="overlay" />;
    }} />);
    expect(testId("overlay")).not.toBeNull();
    expect(sizes.at(-1)).toEqual({ width: 0, height: 0 });
  });
});
