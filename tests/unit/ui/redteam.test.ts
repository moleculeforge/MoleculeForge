/**
 * Red-team regressions for the UI: the saved locale cannot name a prototype key (Q-10), a new
 * web-trial version is offered as soon as it is downloaded (Q-11), and a library delete can be
 * undone (Q-12). Each attack or failure case is paired with the normal behaviour it must keep.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/api", () => ({
  api: {
    libraryLoad: vi.fn(),
    libraryDelete: vi.fn(),
    librarySave: vi.fn(),
    libraryFavorite: vi.fn(),
  },
}));

import { api } from "@/ipc/api";
import { deleteWithUndo } from "@/features/library/deleteWithUndo";
import { initialLanguage } from "@/lib/i18n";
import { watchForUpdates } from "@/lib/sw-update";

afterEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("saved locale (Q-10)", () => {
  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "xx"])("ignores %s", (value) => {
    window.localStorage.setItem("moleculeforge.locale", value);
    expect(["en", "th"]).toContain(initialLanguage());
    expect(initialLanguage()).not.toBe(value);
  });

  it("keeps a supported choice", () => {
    window.localStorage.setItem("moleculeforge.locale", "th");
    expect(initialLanguage()).toBe("th");
  });
});

class FakeWorker extends EventTarget {
  state = "installing";
  messages: unknown[] = [];
  postMessage(message: unknown) {
    this.messages.push(message);
  }
}

function fakes(controller: object | null) {
  const registration = Object.assign(new EventTarget(), { waiting: null as FakeWorker | null, installing: null as FakeWorker | null });
  const container = Object.assign(new EventTarget(), { controller });
  return { registration, container };
}

describe("web-trial updates (Q-11)", () => {
  it("offers a downloaded update and activates it only when accepted", () => {
    const { registration, container } = fakes({});
    const offers: (() => void)[] = [];
    const reload = vi.fn();
    watchForUpdates(registration as unknown as ServiceWorkerRegistration, (apply) => offers.push(apply), container as unknown as ServiceWorkerContainer, reload);
    const worker = new FakeWorker();
    registration.installing = worker;
    registration.dispatchEvent(new Event("updatefound"));
    worker.state = "installed";
    worker.dispatchEvent(new Event("statechange"));
    expect(offers).toHaveLength(1);
    expect(worker.messages).toEqual([]);
    offers[0]!();
    expect(worker.messages).toEqual([{ type: "skip-waiting" }]);
    container.dispatchEvent(new Event("controllerchange"));
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offers an update that was already waiting, but nothing on the first install", () => {
    const waiting = fakes({});
    waiting.registration.waiting = new FakeWorker();
    const offer = vi.fn();
    watchForUpdates(waiting.registration as unknown as ServiceWorkerRegistration, offer, waiting.container as unknown as ServiceWorkerContainer, vi.fn());
    expect(offer).toHaveBeenCalledTimes(1);

    const first = fakes(null);
    first.registration.waiting = new FakeWorker();
    const none = vi.fn();
    watchForUpdates(first.registration as unknown as ServiceWorkerRegistration, none, first.container as unknown as ServiceWorkerContainer, vi.fn());
    expect(none).not.toHaveBeenCalled();
  });
});

describe("library delete (Q-12)", () => {
  it("deletes, then restores the same entry with its layout, tags and favourite flag", async () => {
    const molecule = { id: "user-abc", name: "My ester" };
    const record = { id: "user-abc", name: "My ester", molecule, layout2d: [[0, 0]], wedges: [], tags: ["lab-3"], favorite: true };
    vi.mocked(api.libraryLoad).mockResolvedValue(record as never);
    vi.mocked(api.libraryDelete).mockResolvedValue({ deleted: true, id: "user-abc" });
    vi.mocked(api.librarySave).mockResolvedValue({ saved: true, id: "user-abc" } as never);
    vi.mocked(api.libraryFavorite).mockResolvedValue({ id: "user-abc", favorite: true } as never);
    const refresh = vi.fn();
    const notice = await deleteWithUndo("user-abc", refresh);
    expect(api.libraryLoad).toHaveBeenCalledBefore(vi.mocked(api.libraryDelete));
    expect(notice.name).toBe("My ester");
    expect(refresh).toHaveBeenCalledTimes(1);
    await notice.undo();
    expect(api.librarySave).toHaveBeenCalledWith(molecule, [[0, 0]], true, ["lab-3"], []);
    expect(api.libraryFavorite).toHaveBeenCalledWith("user-abc", true);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("does not delete anything when the entry cannot be read first", async () => {
    vi.mocked(api.libraryLoad).mockRejectedValue(new Error("not found"));
    await expect(deleteWithUndo("user-missing", vi.fn())).rejects.toThrow("not found");
    expect(api.libraryDelete).not.toHaveBeenCalled();
  });
});
