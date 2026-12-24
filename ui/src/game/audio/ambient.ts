/** Procedural soundscapes: three for everyone and two earned with the monthly pass. */
import { pinkNoise } from "./noise";

export const AMBIENTS = ["LOFI_RAINY_LAB", "QUANTUM_NEBULA_DRONE", "BOTANICAL_MORNING", "MUSIC_COSMIC_SYNTHWAVE", "MUSIC_MIDNIGHT_PIANO_RAIN"] as const;
export type AmbientId = (typeof AMBIENTS)[number];
export interface AmbientPlayer {
  /** Fade out and release every node. */
  stop(): void;
}
/** Seconds a change of soundscape takes. */
export const CROSSFADE = 1.6;

const midi = (note: number): number => 440 * 2 ** ((note - 69) / 12);

interface Desk {
  readonly context: BaseAudioContext;
  readonly out: GainNode;
  /** Nodes that run until the soundscape ends. */
  readonly running: AudioScheduledSourceNode[];
}

function tone(desk: Desk, at: number, frequency: number, length: number, level: number, options: { shape?: OscillatorType; detune?: number; attack?: number; pan?: number; into?: AudioNode } = {}): void {
  const { context } = desk;
  const oscillator = context.createOscillator();
  oscillator.type = options.shape ?? "sine";
  oscillator.frequency.value = frequency;
  oscillator.detune.value = options.detune ?? 0;
  const gain = context.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + (options.attack ?? 0.008));
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  const pan = context.createStereoPanner();
  pan.pan.value = options.pan ?? 0;
  oscillator.connect(gain);
  gain.connect(pan);
  pan.connect(options.into ?? desk.out);
  oscillator.start(at);
  oscillator.stop(at + length + 0.05);
}

/** Rain on a window: looped pink noise through a band-pass at 650 Hz. */
function rain(desk: Desk, level: number): void {
  const { context } = desk;
  const seconds = 6;
  const buffer = context.createBuffer(1, context.sampleRate * seconds, context.sampleRate);
  const noise = pinkNoise(buffer.length);
  // Blend the end into the beginning so the loop has no seam.
  const seam = Math.round(context.sampleRate * 0.4);
  for (let i = 0; i < seam; i++) noise[i] = noise[i]! * (i / seam) + noise[noise.length - seam + i]! * (1 - i / seam);
  buffer.copyToChannel(noise, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.loopEnd = seconds - 0.4;
  const band = context.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = 650;
  band.Q.value = 0.6;
  const gain = context.createGain();
  gain.gain.value = level;
  source.connect(band);
  band.connect(gain);
  gain.connect(desk.out);
  source.start();
  desk.running.push(source);
}

/** Electric piano: a sine and a triangle four cents apart. */
function rhodes(desk: Desk, at: number, notes: readonly number[], length: number): void {
  notes.forEach((n, i) => {
    const when = at + i * 0.018;
    tone(desk, when, midi(n), length, 0.075, { detune: -2, attack: 0.02 });
    tone(desk, when, midi(n), length * 0.7, 0.032, { shape: "triangle", detune: 2, attack: 0.012 });
  });
}

interface Score {
  /** Seconds between two calls of `beat`. */
  readonly every: number;
  readonly beat: (desk: Desk, at: number, index: number) => void;
}

const LOFI: Score = {
  every: 60 / 68,
  beat: (desk, at, i) => {
    // Cmaj9, Am9, Fmaj7, G13: one bar each.
    const chords = [[48, 64, 67, 71, 74], [45, 60, 64, 67, 71], [41, 57, 60, 64, 72], [43, 59, 65, 69, 76]];
    const bar = chords[Math.floor(i / 4) % 4]!;
    if (i % 4 === 0) rhodes(desk, at, bar, 3.3);
    if (i % 4 === 2) rhodes(desk, at + 0.3, bar.slice(2), 1.4);
    if (i % 8 === 7) tone(desk, at + 0.44, midi(bar[3]! + 12), 0.9, 0.03, { pan: 0.3 });
  },
};
const KALIMBA: Score = {
  every: 0.42,
  beat: (desk, at, i) => {
    const scale = [60, 62, 64, 67, 69, 72, 74, 76];
    if ([3, 7, 10, 15].includes(i % 16)) return;
    const n = scale[(i * 5 + Math.floor(i / 8) * 3) % scale.length]!;
    const pan = Math.sin(i * 0.37) * 0.55;
    tone(desk, at, midi(n), 1.5, 0.1, { pan });
    tone(desk, at, midi(n) * 5.42, 0.14, 0.018, { pan });
    if (i % 16 === 0) tone(desk, at, midi(n - 24), 3, 0.07, { attack: 0.05 });
  },
};
const SYNTHWAVE: Score = {
  every: 60 / 84 / 2,
  beat: (desk, at, i) => {
    const roots = [45, 41, 48, 43];
    const root = roots[Math.floor(i / 16) % 4]!;
    tone(desk, at, midi(root - 12 + (i % 2 ? 12 : 0)), 0.32, 0.07, { shape: "triangle" });
    if (i % 4 === 2) tone(desk, at, midi(root + 24 + [0, 7, 12, 3][Math.floor(i / 4) % 4]!), 0.8, 0.035, { shape: "sine", pan: i % 8 === 2 ? 0.45 : -0.45 });
    if (i % 16 === 0) for (const k of [0, 7, 12, 16]) tone(desk, at, midi(root + 12 + k - (k === 16 && (root === 45) ? 1 : 0)), 5.4, 0.026, { shape: "triangle", attack: 0.8, detune: k });
  },
};
const PIANO: Score = {
  every: 1.15,
  beat: (desk, at, i) => {
    const phrase = [72, 0, 69, 67, 0, 64, 0, 62, 64, 0, 67, 0, 60, 0, 0, 57];
    const n = phrase[i % phrase.length]!;
    if (n) for (const [k, level] of [[1, 0.09], [2, 0.03], [3, 0.012], [4.02, 0.006]] as const) tone(desk, at + (i % 3) * 0.02, midi(n) * k, 3.2 / Math.sqrt(k), level, { pan: (n - 66) / 24 });
    if (i % 8 === 0) for (const low of [i % 16 ? 41 : 45, i % 16 ? 48 : 52]) tone(desk, at, midi(low), 6, 0.05, { attack: 0.03 });
  },
};

/** A warm pad on C3, G3, D4 and E4 whose brightness breathes at 0.08 Hz. */
function nebula(desk: Desk): void {
  const { context } = desk;
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 620;
  filter.Q.value = 0.8;
  filter.connect(desk.out);
  const lfo = context.createOscillator();
  lfo.frequency.value = 0.08;
  const depth = context.createGain();
  depth.gain.value = 320;
  lfo.connect(depth);
  depth.connect(filter.frequency);
  lfo.start();
  desk.running.push(lfo);
  for (const [n, level] of [[48, 0.12], [55, 0.085], [62, 0.06], [64, 0.05]] as const) {
    for (const detune of [-5, 5]) {
      const oscillator = context.createOscillator();
      oscillator.type = n === 48 ? "triangle" : "sawtooth";
      oscillator.frequency.value = midi(n);
      oscillator.detune.value = detune;
      const gain = context.createGain();
      gain.gain.value = level * (n === 48 ? 0.8 : 0.32);
      oscillator.connect(gain);
      gain.connect(filter);
      oscillator.start();
      desk.running.push(oscillator);
    }
  }
}

const SCORES: Partial<Record<AmbientId, Score>> = { LOFI_RAINY_LAB: LOFI, BOTANICAL_MORNING: KALIMBA, MUSIC_COSMIC_SYNTHWAVE: SYNTHWAVE, MUSIC_MIDNIGHT_PIANO_RAIN: PIANO };

/** Write the notes of a stretch of time; `from` and `to` count beats. */
export function schedule(context: BaseAudioContext, out: GainNode, id: AmbientId, startAt: number, from: number, to: number): void {
  const score = SCORES[id];
  if (!score) return;
  for (let i = from; i < to; i++) score.beat({ context, out, running: [] }, startAt + i * score.every, i);
}

export function startAmbient(context: BaseAudioContext, destination: AudioNode, id: AmbientId): AmbientPlayer {
  const out = context.createGain();
  const now = context.currentTime;
  out.gain.setValueAtTime(0, now);
  out.gain.linearRampToValueAtTime(1, now + CROSSFADE);
  out.connect(destination);
  const desk: Desk = { context, out, running: [] };
  if (id === "LOFI_RAINY_LAB") rain(desk, 0.5);
  if (id === "MUSIC_MIDNIGHT_PIANO_RAIN") rain(desk, 0.65);
  if (id === "QUANTUM_NEBULA_DRONE") nebula(desk);
  const score = SCORES[id];
  const start = now + 0.15;
  let next = 0;
  const lookAhead = () => {
    if (!score) return;
    // Beats missed while the tab slept are dropped, not played all at once.
    next = Math.max(next, Math.ceil((context.currentTime - start) / score.every));
    const until = Math.ceil((context.currentTime + 1.2 - start) / score.every);
    schedule(context, out, id, start, next, until);
    next = Math.max(next, until);
  };
  lookAhead();
  const timer = score ? setInterval(lookAhead, 400) : undefined;
  let stopped = false;
  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      const at = context.currentTime;
      out.gain.cancelScheduledValues(at);
      out.gain.setValueAtTime(out.gain.value, at);
      out.gain.linearRampToValueAtTime(0, at + CROSSFADE);
      for (const source of desk.running) source.stop(at + CROSSFADE + 0.1);
      setTimeout(() => out.disconnect(), (CROSSFADE + 0.3) * 1000);
    },
  };
}
