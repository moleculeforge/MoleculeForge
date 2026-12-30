/**
 * T13, heard: the three soundscapes rendered by the browser's own WebAudio, faster than real time, and measured.
 * Each must be what the specification describes, none may clip, one must fade out while the next fades in, and
 * music and effects must have a volume each.
 */
import { expect, type Page, test } from "@playwright/test";
import { cold } from "./support";

type Soundscape = "LOFI_RAINY_LAB" | "QUANTUM_NEBULA_DRONE" | "BOTANICAL_MORNING";
interface Engine {
  unlock: () => Promise<boolean>;
  setLevels: (levels: { effects: number; music: number }) => void;
  playAmbient: (id: Soundscape | null) => void;
  play: (cue: { kind: string }) => void;
}
interface Listening {
  /** Everything the engine plays in `seconds`; `at` runs a step of the test at its time. */
  record: (seconds: number, begin: (engine: Engine) => void, at?: [number, (engine: Engine) => void][]) => Promise<AudioBuffer>;
  peak: (sound: AudioBuffer) => number;
  /** Root mean square of a stretch, one channel or both. */
  loudness: (sound: AudioBuffer, from: number, to: number, channel?: number) => number;
  /** Mean power spectrum of a stretch: [frequency of a bin, power of every bin]. */
  spectrum: (sound: AudioBuffer, from: number, to: number) => { step: number; power: Float64Array };
}
declare global {
  interface Window {
    __listen: () => Promise<Listening>;
  }
}

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__listen = async () => {
      const path = "/src/game/audio/synth.ts";
      const { PentatonicAudioEngine } = (await import(/* @vite-ignore */ path)) as { PentatonicAudioEngine: new (create: () => AudioContext) => Engine };
      const rate = 44_100;
      const record: Listening["record"] = async (seconds, begin, at = []) => {
        const context = new OfflineAudioContext({ numberOfChannels: 2, length: rate * seconds, sampleRate: rate });
        // An offline context waits until it is rendered; the engine is told that it runs, as a live one does after a tap.
        Object.defineProperty(context, "state", { get: () => "running" });
        // The look-ahead that writes the next beats runs on a timer. Offline, time is the sound's own, so the timer is kept and called at it.
        const timers = new Map<number, () => void>();
        const [set, clear] = [window.setInterval, window.clearInterval];
        window.setInterval = ((tick: () => void) => {
          timers.set(timers.size + 1, tick);
          return timers.size;
        }) as unknown as typeof window.setInterval;
        window.clearInterval = ((id: number) => void timers.delete(id)) as typeof window.clearInterval;
        // The room's echo and the rain are made of random noise. The same noise every time makes two recordings comparable.
        const chance = Math.random;
        let seed = 20_261_224;
        Math.random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
        try {
          const engine = new PentatonicAudioEngine(() => context as unknown as AudioContext);
          await engine.unlock();
          begin(engine);
          const steps = new Map<number, (() => void)[]>();
          for (let t = 0.4; t < seconds - 0.1; t += 0.4) steps.set(Number(t.toFixed(3)), [() => timers.forEach((tick) => tick())]);
          for (const [time, step] of at) steps.set(time, [...(steps.get(time) ?? []), () => step(engine)]);
          for (const [time, work] of steps) {
            void context.suspend(time).then(() => {
              for (const step of work) step();
              void OfflineAudioContext.prototype.resume.call(context);
            });
          }
          return await context.startRendering();
        } finally {
          [window.setInterval, window.clearInterval] = [set, clear];
          Math.random = chance;
        }
      };
      const channels = (sound: AudioBuffer) => Array.from({ length: sound.numberOfChannels }, (_v, c) => sound.getChannelData(c));
      const loudness: Listening["loudness"] = (sound, from, to, channel) => {
        let [sum, n] = [0, 0];
        for (const [c, data] of channels(sound).entries()) {
          if (channel !== undefined && c !== channel) continue;
          for (let i = Math.floor(from * rate); i < Math.min(data.length, Math.floor(to * rate)); i++, n++) sum += data[i]! ** 2;
        }
        return Math.sqrt(sum / Math.max(1, n));
      };
      const SIZE = 16_384;
      const spectrum: Listening["spectrum"] = (sound, from, to) => {
        const power = new Float64Array(SIZE / 2);
        let windows = 0;
        for (const data of channels(sound)) {
          for (let start = Math.floor(from * rate); start + SIZE <= Math.min(data.length, Math.floor(to * rate)); start += SIZE / 2, windows++) {
            const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
            for (let i = 0, j = 0; i < SIZE; i++) {
              re[j] = data[start + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
              let bit = SIZE >> 1;
              for (; j & bit; bit >>= 1) j ^= bit;
              j ^= bit;
            }
            for (let span = 2; span <= SIZE; span <<= 1) {
              const angle = (-2 * Math.PI) / span;
              for (let block = 0; block < SIZE; block += span) {
                for (let k = 0; k < span / 2; k++) {
                  const [c, s] = [Math.cos(angle * k), Math.sin(angle * k)];
                  const [p, q] = [block + k, block + k + span / 2];
                  const [x, y] = [re[q]! * c - im[q]! * s, re[q]! * s + im[q]! * c];
                  [re[q], im[q]] = [re[p]! - x, im[p]! - y];
                  [re[p], im[p]] = [re[p]! + x, im[p]! + y];
                }
              }
            }
            for (let i = 0; i < SIZE / 2; i++) power[i]! += re[i]! ** 2 + im[i]! ** 2;
          }
        }
        return { step: rate / SIZE, power: power.map((p) => p / Math.max(1, windows)) };
      };
      return { record, loudness, spectrum, peak: (sound) => Math.max(...channels(sound).map((data) => data.reduce((most, v) => Math.max(most, Math.abs(v)), 0))) };
    };
  });
  await cold(page);
}

const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Decibels by which each note stands out from the noise around it, by name and octave ("C3"). */
function notes({ step, power }: { step: number; power: number[] }, low: number, high: number): Map<string, number> {
  const out = new Map<string, number>();
  for (let midi = low; midi <= high; midi++) {
    const bin = (440 * 2 ** ((midi - 69) / 12)) / step;
    const [from, to] = [Math.round(bin * 2 ** (-1 / 48)), Math.round(bin * 2 ** (1 / 48))];
    const own = Math.max(...power.slice(from, to + 1));
    const around = power.slice(Math.round(bin * 0.8), Math.round(bin * 1.25)).sort((a, b) => a - b);
    out.set(`${NOTE[midi % 12]}${Math.floor(midi / 12) - 1}`, 10 * Math.log10(own / around[Math.floor(around.length / 2)]!));
  }
  return out;
}
/** The noise under the notes: the median of a band, which a few loud notes do not move. In decibels. */
function floor({ step, power }: { step: number; power: number[] }, from: number, to: number): number {
  const band = power.slice(Math.round(from / step), Math.round(to / step)).sort((a, b) => a - b);
  return 10 * Math.log10(band[Math.floor(band.length / 2)]!);
}

test("the rainy lab is rain through a 650 Hz window over four slow chords", async ({ page }) => {
  await open(page);
  const bar = (4 * 60) / 68;
  const heard = await page.evaluate(async (seconds) => {
    const { record, peak, spectrum } = await window.__listen();
    const sound = await record(16, (engine) => {
      engine.setLevels({ effects: 1, music: 1 });
      engine.playAmbient("LOFI_RAINY_LAB");
    });
    const read = (from: number, to: number) => {
      const { step, power } = spectrum(sound, from, to);
      return { step, power: [...power] };
    };
    return { peak: peak(sound), whole: read(2, 16), bars: [0, 1, 2, 3].map((k) => read(0.15 + k * seconds + 0.1, 0.15 + (k + 1) * seconds - 0.1)) };
  }, bar);
  expect(heard.peak).toBeGreaterThan(0.02);
  expect(heard.peak, "no clipping").toBeLessThanOrEqual(1);

  // Pink noise falls 3 dB an octave. Give that back, and what is left is the window's own colour: brightest near 650 Hz.
  const centres = [80, 160, 320, 650, 1300, 2600, 5200];
  const colour = centres.map((f) => floor(heard.whole, f / 1.12, f * 1.12) + 10 * Math.log10(f));
  expect(centres[colour.indexOf(Math.max(...colour))]).toBe(650);
  expect(colour[3]! - colour[0]!, "the low rumble is held back").toBeGreaterThan(6);
  expect(colour[3]! - colour[6]!, "and so is the hiss").toBeGreaterThan(6);

  // Cmaj9, Am9, Fmaj7, G13, a bar each at 68 beats a minute: at any other tempo the chords would leave these stretches.
  const chords = [["C", "E", "G", "B", "D"], ["A", "C", "E", "G", "B"], ["F", "A", "C", "E"], ["G", "B", "F", "A", "E"]];
  for (const [k, chord] of chords.entries()) {
    const loudest = new Map<string, number>();
    for (const [note, db] of notes(heard.bars[k]!, 40, 77)) loudest.set(note.replace(/\d/, ""), Math.max(db, loudest.get(note.replace(/\d/, "")) ?? -99));
    const ranked = [...loudest].sort((a, b) => b[1] - a[1]).slice(0, chord.length).map(([note]) => note);
    expect(new Set(ranked), `bar ${k + 1}`).toEqual(new Set(chord));
  }
});

test("the nebula is a pad on C3, G3, D4 and E4 that brightens and darkens every twelve and a half seconds", async ({ page }) => {
  await open(page);
  const heard = await page.evaluate(async () => {
    const { record, peak, spectrum } = await window.__listen();
    const sound = await record(15, (engine) => {
      engine.setLevels({ effects: 1, music: 1 });
      engine.playAmbient("QUANTUM_NEBULA_DRONE");
    });
    const whole = spectrum(sound, 2, 15);
    const brightness = Array.from({ length: 12 }, (_v, i) => {
      const { step, power } = spectrum(sound, i + 2, i + 3);
      const above = (from: number, to: number) => power.slice(Math.round(from / step), Math.round(to / step)).reduce((sum, p) => sum + p, 0);
      return above(700, 4000) / above(100, 700);
    });
    return { peak: peak(sound), whole: { step: whole.step, power: [...whole.power] }, brightness };
  });
  expect(heard.peak).toBeGreaterThan(0.02);
  expect(heard.peak, "no clipping").toBeLessThanOrEqual(1);
  const strongest = [...notes(heard.whole, 45, 66)].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([note]) => note);
  expect(new Set(strongest)).toEqual(new Set(["C3", "G3", "D4", "E4"]));
  // A sine of 0.08 Hz is at its top after 3.1 s and at its bottom after 9.4 s. The windows start at 2 s and last one.
  const { brightness } = heard;
  const [brightest, darkest] = [brightness.indexOf(Math.max(...brightness)) + 2.5, brightness.indexOf(Math.min(...brightness)) + 2.5];
  expect(Math.abs(brightest - 3.125)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(darkest - 9.375)).toBeLessThanOrEqual(1.5);
  expect(Math.max(...brightness) / Math.min(...brightness)).toBeGreaterThan(3);
});

test("the botanical morning plucks a pentatonic scale and wanders gently from side to side", async ({ page }) => {
  await open(page);
  const heard = await page.evaluate(async () => {
    const { record, peak, loudness, spectrum } = await window.__listen();
    const sound = await record(14, (engine) => {
      engine.setLevels({ effects: 1, music: 1 });
      engine.playAmbient("BOTANICAL_MORNING");
    });
    const { step, power } = spectrum(sound, 1, 14);
    // −1 is all left, 1 all right.
    const balance = Array.from({ length: 24 }, (_v, i) => {
      const [left, right] = [loudness(sound, 1 + i / 2, 2 + i / 2, 0), loudness(sound, 1 + i / 2, 2 + i / 2, 1)];
      return (right - left) / (right + left);
    });
    return { peak: peak(sound), whole: { step, power: [...power] }, balance };
  });
  expect(heard.peak).toBeGreaterThan(0.02);
  expect(heard.peak, "no clipping").toBeLessThanOrEqual(1);
  const strongest = [...notes(heard.whole, 58, 77)].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([note]) => note.replace(/\d/, ""));
  for (const note of strongest) expect(["C", "D", "E", "G", "A"]).toContain(note);
  expect(Math.max(...heard.balance), "it goes to the right").toBeGreaterThan(0.08);
  expect(Math.min(...heard.balance), "and to the left").toBeLessThan(-0.08);
  expect(Math.max(...heard.balance.map(Math.abs)), "but never all the way").toBeLessThan(0.7);
});

test("one soundscape fades out while the next fades in, without a jump or a hole", async ({ page }) => {
  await open(page);
  const heard = await page.evaluate(async () => {
    const { record, loudness, spectrum } = await window.__listen();
    const sound = await record(10, (engine) => {
      engine.setLevels({ effects: 1, music: 1 });
      engine.playAmbient("QUANTUM_NEBULA_DRONE");
    }, [[4, (engine) => engine.playAmbient("LOFI_RAINY_LAB")]]);
    const alone = await record(10, (engine) => {
      engine.setLevels({ effects: 1, music: 1 });
      engine.playAmbient("QUANTUM_NEBULA_DRONE");
    }, [[4, (engine) => engine.playAmbient(null)]]);
    const steps = (of: AudioBuffer) => Array.from({ length: 100 }, (_v, i) => loudness(of, i / 10, (i + 1) / 10));
    const pad = (from: number, to: number) => {
      const { step, power } = spectrum(sound, from, to);
      const near = Math.round(196 / step);
      return Math.max(...power.slice(near - 1, near + 2));
    };
    return { both: steps(sound), alone: steps(alone), before: pad(2, 4), after: pad(6.5, 10) };
  });
  const mean = (list: number[]) => list.reduce((sum, v) => sum + v, 0) / list.length;
  // The way out, heard on its own: steady, half as loud half-way through the 1.6 s, and silent afterwards.
  const steady = mean(heard.alone.slice(20, 40));
  expect(steady).toBeGreaterThan(0.005);
  expect(mean(heard.alone.slice(47, 49)) / steady).toBeGreaterThan(0.3);
  expect(mean(heard.alone.slice(47, 49)) / steady).toBeLessThan(0.7);
  expect(Math.max(...heard.alone.slice(60)) / steady).toBeLessThan(0.01);
  // The way in: from nothing, not at full strength.
  expect(heard.alone[0]! / steady).toBeLessThan(0.25);
  // Together there is no moment without sound.
  expect(Math.min(...heard.both.slice(20)) / steady).toBeGreaterThan(0.1);
  expect(heard.after / heard.before, "the pad is gone").toBeLessThan(0.05);
});

test("music and effects have a volume each", async ({ page }) => {
  await open(page);
  const heard = await page.evaluate(async () => {
    const { record, loudness } = await window.__listen();
    const both = (levels: { effects: number; music: number }, music: boolean, effects: boolean) =>
      record(3, (engine) => {
        engine.setLevels(levels);
        if (music) engine.playAmbient("QUANTUM_NEBULA_DRONE");
        if (effects) engine.play({ kind: "ceremony" });
      }).then((sound) => loudness(sound, 1, 3));
    return {
      musicAlone: await both({ effects: 0, music: 1 }, true, false),
      musicWithEffectsOff: await both({ effects: 0, music: 1 }, true, true),
      effectsAlone: await both({ effects: 1, music: 0 }, false, true),
      effectsWithMusicOff: await both({ effects: 1, music: 0 }, true, true),
      silence: await both({ effects: 0, music: 0 }, true, true),
    };
  });
  expect(heard.musicAlone).toBeGreaterThan(0.005);
  expect(heard.effectsAlone).toBeGreaterThan(0.005);
  expect(heard.musicWithEffectsOff / heard.musicAlone, "the effects' volume leaves the music alone").toBeCloseTo(1, 3);
  expect(heard.effectsWithMusicOff / heard.effectsAlone, "and the music's leaves the effects alone").toBeCloseTo(1, 3);
  expect(heard.silence).toBeLessThan(0.0005);
});
