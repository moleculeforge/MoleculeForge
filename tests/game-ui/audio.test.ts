/** T13, the engine's side: changing the soundscape, and a volume each for music and effects. What it sounds like is measured in tests/e2e-game/audio.spec.ts. */
import { describe, expect, it } from "vitest";
import { AMBIENTS, CROSSFADE } from "@/game/audio/ambient";
import { PentatonicAudioEngine } from "@/game/audio/synth";
import { type FakeNode, fakeContext, withAudioContext } from "./fakeAudio";

/** The engine with its sound unlocked, on a clock the test sets. */
async function playing() {
  const fake = fakeContext();
  const engine = new PentatonicAudioEngine(() => fake.context as unknown as AudioContext);
  await engine.unlock();
  // The way out: soundscapes end in the music's volume, notes in the effects', and both in one bus.
  const gains = fake.nodes.filter((n) => n.kind === "gain");
  const bus = gains.find((n) => n.goesTo.some((to) => to.kind === "limiter"))!;
  const effects = gains.find((n) => n.goesTo.some((to) => to.kind === "filter"))!;
  const music = gains.find((n) => n !== bus && n.goesTo.includes(bus) && !n.goesTo.some((to) => to.kind !== "gain") && n.gain!.setTargetAtTime.mock.calls.length > 0)!;
  /** The soundscapes so far, oldest first: each has one gain of its own in front of the music's volume. */
  const scenes = (): FakeNode[] => fake.nodes.filter((n) => n.kind === "gain" && n.goesTo.includes(music));
  return { ...fake, engine, music, effects, scenes };
}

describe("T13 soundscapes", () => {
  it("fades one out while the next fades in, over the same stretch of time", () =>
    withAudioContext(true, async () => {
      const { engine, clock, scenes, nodes } = await playing();
      engine.playAmbient("QUANTUM_NEBULA_DRONE");
      const pads = nodes.filter((n) => n.kind === "oscillator" && n.stop!.mock.calls.length === 0 && nodes.indexOf(n) > nodes.indexOf(scenes()[0]!));
      expect(pads.length).toBeGreaterThan(4);
      clock.currentTime = 20;
      engine.playAmbient("BOTANICAL_MORNING");
      const [old, next] = scenes();
      expect(old!.gain!.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 20 + CROSSFADE);
      expect(next!.gain!.setValueAtTime).toHaveBeenCalledWith(0, 20);
      expect(next!.gain!.linearRampToValueAtTime).toHaveBeenCalledWith(1, 20 + CROSSFADE);
      // What played in the old one ends once nobody can hear it, not before.
      for (const pad of pads) expect(pad.stop!.mock.calls[0]![0]).toBeGreaterThan(20 + CROSSFADE);
      await engine.close();
    }));

  it("goes on playing when the same one is chosen again, and ends when none is", () =>
    withAudioContext(true, async () => {
      const { engine, scenes, clock } = await playing();
      engine.playAmbient("QUANTUM_NEBULA_DRONE");
      engine.playAmbient("QUANTUM_NEBULA_DRONE");
      expect(scenes()).toHaveLength(1);
      clock.currentTime = 5;
      engine.playAmbient(null);
      expect(scenes()).toHaveLength(1);
      expect(scenes()[0]!.gain!.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 5 + CROSSFADE);
      await engine.close();
    }));

  it("remembers the one that was chosen before the first tap", () =>
    withAudioContext(true, async () => {
      const { context, made } = fakeContext();
      const engine = new PentatonicAudioEngine(() => context as unknown as AudioContext);
      engine.playAmbient("LOFI_RAINY_LAB");
      expect(made.recording ?? 0).toBe(0);
      await engine.unlock();
      expect(made.recording, "the rain is a recording that loops").toBe(1);
      await engine.close();
    }));

  it("can start every soundscape the settings offer", () =>
    withAudioContext(true, async () => {
      const { engine, scenes } = await playing();
      for (const id of AMBIENTS) engine.playAmbient(id);
      expect(scenes()).toHaveLength(AMBIENTS.length);
      expect(AMBIENTS.slice(0, 3)).toEqual(["LOFI_RAINY_LAB", "QUANTUM_NEBULA_DRONE", "BOTANICAL_MORNING"]);
      await engine.close();
    }));
});

describe("T13 the mixer", () => {
  it("has a volume for the music and one for the effects, and each leaves the other alone", () =>
    withAudioContext(true, async () => {
      const { engine, music, effects } = await playing();
      const last = (node: FakeNode) => node.gain!.setTargetAtTime.mock.lastCall![0] as number;
      engine.setLevels({ effects: 0, music: 0.7 });
      expect([last(effects), last(music)]).toEqual([0, 0.7]);
      engine.setLevels({ effects: 0.4, music: 0 });
      expect([last(effects), last(music)]).toEqual([0.4, 0]);
      expect(music.goesTo).not.toContain(effects);
      expect(effects.goesTo).not.toContain(music);
      await engine.close();
    }));
});
