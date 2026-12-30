/**
 * What 2.0.0 makes of the preferences that 1.0.x left in the browser's or the app's storage (BUILD_LOG.md,
 * loop 40). Each store reads its preferences when it is created, so each check loads the modules afresh.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const ONBOARDING = "moleculeforge.onboarding";

async function fresh() {
  vi.resetModules();
  const [app, validation, i18n] = await Promise.all([import("@/state/app"), import("@/state/validation"), import("@/lib/i18n")]);
  return { app: app.useApp, validation: validation.useValidation, initialLanguage: i18n.initialLanguage };
}

afterEach(() => window.localStorage.clear());

describe("the first-run guide after an upgrade", () => {
  it("is shown once to whoever finished 1.0.x's guide, which taught the 2D canvas", async () => {
    window.localStorage.setItem(ONBOARDING, "done"); // what 1.0.x stored
    let { app } = await fresh();
    expect(app.getState().onboardingDone).toBe(false);
    app.getState().completeOnboarding();
    expect(window.localStorage.getItem(ONBOARDING)).toBe("done-3d");
    ({ app } = await fresh());
    expect(app.getState().onboardingDone).toBe(true);
  });

  it("is shown on a first run, and not again once finished or skipped", async () => {
    let { app } = await fresh();
    expect(app.getState().onboardingDone).toBe(false);
    app.getState().completeOnboarding();
    ({ app } = await fresh());
    expect(app.getState().onboardingDone).toBe(true);
  });
});

describe("1.0.x's other preferences", () => {
  it("keep their meaning: theme, language, live checks and carbon labels", async () => {
    // The values 1.0.x wrote (ui/src/state/app.ts, validation.ts and lib/i18n.ts at v1.0.0).
    window.localStorage.setItem("moleculeforge.theme", "dark");
    window.localStorage.setItem("moleculeforge.locale", "th");
    window.localStorage.setItem("moleculeforge.livePhysics", "off");
    window.localStorage.setItem("moleculeforge.showCarbon", "on");
    const { app, validation, initialLanguage } = await fresh();
    expect(app.getState().theme).toBe("dark");
    expect(initialLanguage()).toBe("th");
    expect(validation.getState().livePhysics).toBe(false);
    expect(validation.getState().showCarbon).toBe(true);
  });

  it("default as before when 1.0.x stored nothing", async () => {
    window.localStorage.setItem("moleculeforge.theme", "light");
    const { validation } = await fresh();
    expect(validation.getState().livePhysics).toBe(true);
    expect(validation.getState().showCarbon).toBe(false);
  });
});
