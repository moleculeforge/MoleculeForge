/**
 * PentatonicAudioEngine: every sound of the game, synthesised while it plays. Twelve oscillator
 * voices run through a low-pass filter and a convolution reverb into one limiter, so no melody the
 * player taps out can be wrong and no burst of taps can clip.
 */
import { type AmbientId, type AmbientPlayer, startAmbient } from "./ambient";
import { pinkNoise } from "./noise";

export const VOICES = 12;
export const LIMITER = { threshold: -12, knee: 18, ratio: 8, attack: 0.003, release: 0.15 } as const;
/** Headroom before the limiter. Chosen so that every voice at once with music underneath stays below full scale. */
const BUS_GAIN = 0.5;

/** Exponentially decaying pink noise: the reflections of a small, soft room. */
export function roomImpulse(context: BaseAudioContext, seconds = 1.3): AudioBuffer {
  const length = Math.round(context.sampleRate * seconds);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let c = 0; c < 2; c++) {
    const noise = pinkNoise(length);
    for (let i = 0; i < length; i++) noise[i] = noise[i]! * Math.exp((-6.9 * i) / length);
    buffer.copyToChannel(noise, c);
  }
  return buffer;
}

interface Voice {
  readonly oscillator: OscillatorNode;
  readonly gain: GainNode;
  readonly pan: StereoPannerNode;
  busyUntil: number;
}
export interface SynthGraph {
  readonly voices: readonly Voice[];
  readonly effects: GainNode;
  readonly music: GainNode;
  readonly limiter: DynamicsCompressorNode;
}

/** Build the signal path in any audio context (the tests use an offline one). */
export function buildGraph(context: BaseAudioContext): SynthGraph {
  const limiter = context.createDynamicsCompressor();
  for (const [name, value] of Object.entries(LIMITER)) limiter[name as keyof typeof LIMITER].value = value;
  limiter.connect(context.destination);
  const bus = context.createGain();
  bus.gain.value = BUS_GAIN;
  bus.connect(limiter);

  const effects = context.createGain();
  const lowpass = context.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.value = 2200;
  lowpass.Q.value = 0.7;
  const reverb = context.createConvolver();
  reverb.buffer = roomImpulse(context);
  const wet = context.createGain();
  wet.gain.value = 0.35;
  effects.connect(lowpass);
  lowpass.connect(bus);
  lowpass.connect(reverb);
  reverb.connect(wet);
  wet.connect(bus);
  const music = context.createGain();
  music.connect(bus);

  const voices = Array.from({ length: VOICES }, (): Voice => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const pan = context.createStereoPanner();
    gain.gain.value = 0;
    oscillator.connect(gain);
    gain.connect(pan);
    pan.connect(effects);
    oscillator.start();
    return { oscillator, gain, pan, busyUntil: 0 };
  });
  return { voices, effects, music, limiter };
}

/** C major pentatonic, C4 upwards; any two of its notes sound good together. */
const STEPS = [0, 2, 4, 7, 9];
export const pentatonic = (degree: number): number => {
  const octave = Math.floor(degree / 5);
  return 261.625565 * 2 ** (octave + STEPS[((degree % 5) + 5) % 5]! / 12);
};

export interface Note {
  readonly degree: number;
  /** Seconds from now. */
  readonly after?: number;
  readonly length?: number;
  readonly level?: number;
  readonly shape?: OscillatorType;
  /** Slide to this degree while the note sounds. */
  readonly to?: number;
  readonly pan?: number;
}

/** Schedule one note on the voice that has been free the longest. */
export function playNote(context: BaseAudioContext, voices: readonly Voice[], note: Note): void {
  const at = context.currentTime + (note.after ?? 0);
  const length = note.length ?? 0.5;
  const level = Math.min(0.32, note.level ?? 0.2);
  const voice = [...voices].sort((a, b) => a.busyUntil - b.busyUntil)[0]!;
  voice.busyUntil = at + length;
  const { oscillator, gain, pan } = voice;
  gain.gain.cancelScheduledValues(at);
  gain.gain.setTargetAtTime(0, at, 0.002); // a stolen voice fades out instead of clicking
  oscillator.type = note.shape ?? "sine";
  oscillator.frequency.setValueAtTime(pentatonic(note.degree), at + 0.008);
  if (note.to !== undefined) oscillator.frequency.exponentialRampToValueAtTime(pentatonic(note.to), at + 0.008 + length * 0.7);
  pan.pan.setValueAtTime(note.pan ?? 0, at + 0.008);
  gain.gain.setTargetAtTime(level, at + 0.008, 0.004);
  gain.gain.setTargetAtTime(0, at + 0.03, length / 5);
}

export type Cue =
  | { kind: "atom"; z: number }
  | { kind: "bond"; order: number }
  | { kind: "erase" | "pick" | "settle" | "hint" | "think" | "open" | "flip" | "sticker" }
  | { kind: "correct" }
  | { kind: "victory"; band: number }
  | { kind: "ceremony" };

/** What each event sounds like. Heavier atoms are lower, harder molecules end in a longer flourish. */
export function notesFor(cue: Cue): Note[] {
  switch (cue.kind) {
    case "atom": {
      const degree = 12 - Math.min(11, Math.round(Math.log2(cue.z + 1) * 1.9));
      return [{ degree, length: 0.45, level: 0.22 }, { degree: degree + 5, length: 0.2, level: 0.06, shape: "triangle" }];
    }
    case "bond": return Array.from({ length: Math.min(3, Math.ceil(cue.order)) + 1 }, (_v, i) => ({ degree: 3 + i * 2, after: i * 0.055, length: 0.4, level: 0.15, pan: i * 0.25 - 0.25 }));
    case "erase": return [{ degree: 4, to: -1, length: 0.3, level: 0.14 }];
    case "pick": return [{ degree: 9, length: 0.14, level: 0.09, shape: "triangle" }];
    case "settle": return [{ degree: 0, length: 0.9, level: 0.12 }, { degree: 5, after: 0.09, length: 0.8, level: 0.09 }];
    case "hint": return [{ degree: 7, length: 0.5, level: 0.13 }, { degree: 10, after: 0.13, length: 0.7, level: 0.12 }];
    case "think": return [{ degree: 1, length: 0.45, level: 0.13 }, { degree: 0, after: 0.14, length: 0.6, level: 0.12 }];
    case "open": return [{ degree: 2, to: 5, length: 0.35, level: 0.1 }];
    case "flip": return [5, 7, 8, 10].map((degree, i) => ({ degree, after: i * 0.05, length: 0.45, level: 0.12, pan: i * 0.3 - 0.45 }));
    case "sticker": return [{ degree: 6, length: 0.16, level: 0.16, shape: "triangle" }, { degree: 11, after: 0.08, length: 0.6, level: 0.13 }];
    case "correct": return [0, 2, 4].map((k, i) => ({ degree: 5 + k, after: i * 0.08, length: 0.6, level: 0.16 }));
    case "victory": return Array.from({ length: 5 + Math.floor(cue.band / 2) }, (_v, i) => ({ degree: [0, 2, 4, 5, 7, 9, 10, 12, 14, 15][i]!, after: i * 0.1, length: 0.9, level: 0.17, pan: Math.sin(i * 1.3) * 0.4 }));
    case "ceremony": return [0, 2, 4, 5, 7, 5, 7, 9, 10].map((degree, i) => ({ degree, after: i * 0.16, length: 1.2, level: 0.18, shape: i % 3 ? "sine" : "triangle" }));
  }
}

export interface Levels {
  /** 0–1 each; the two are independent. */
  readonly effects: number;
  readonly music: number;
}

export class PentatonicAudioEngine {
  private context: AudioContext | null = null;
  private graph: SynthGraph | null = null;
  private ambient: { id: AmbientId; player: AmbientPlayer } | null = null;
  private wanted: AmbientId | null = null;
  private levels: Levels = { effects: 0.8, music: 0.5 };
  private readonly create: () => AudioContext;
  private waiting: (() => void) | null = null;

  constructor(create: () => AudioContext = () => new AudioContext({ latencyHint: "interactive" })) {
    this.create = create;
  }

  get state(): AudioContextState | "none" {
    return this.context?.state ?? "none";
  }

  /** Browsers stay silent until the visitor does something: wait for the first tap or key, then start. */
  armUnlock(target: Pick<Window, "addEventListener" | "removeEventListener"> = window): () => void {
    this.waiting?.();
    const events = ["pointerdown", "touchend", "keydown"] as const;
    const go = () => void this.unlock().then((running) => running && this.waiting?.());
    for (const e of events) target.addEventListener(e, go, { capture: true, passive: true });
    this.waiting = () => {
      for (const e of events) target.removeEventListener(e, go, { capture: true });
      this.waiting = null;
    };
    return () => this.waiting?.();
  }

  /** Must run inside a user gesture. True once sound can be heard. */
  async unlock(): Promise<boolean> {
    if (typeof AudioContext === "undefined") return false;
    if (!this.context) {
      this.context = this.create();
      this.graph = buildGraph(this.context);
      this.setLevels(this.levels);
    }
    if (this.context.state !== "running") await this.context.resume();
    if (this.wanted && !this.ambient) this.playAmbient(this.wanted);
    return this.state === "running";
  }

  setLevels(levels: Levels): void {
    this.levels = levels;
    if (!this.context || !this.graph) return;
    const now = this.context.currentTime;
    this.graph.effects.gain.setTargetAtTime(levels.effects, now, 0.03);
    this.graph.music.gain.setTargetAtTime(levels.music, now, 0.08);
  }

  play(cue: Cue): void {
    if (!this.context || !this.graph || this.context.state !== "running" || this.levels.effects === 0) return;
    for (const note of notesFor(cue)) playNote(this.context, this.graph.voices, note);
  }

  /** Fade over to another soundscape, or to silence. Remembered until sound is unlocked. */
  playAmbient(id: AmbientId | null): void {
    this.wanted = id;
    if (!this.context || !this.graph || this.ambient?.id === id) return;
    this.ambient?.player.stop();
    this.ambient = id ? { id, player: startAmbient(this.context, this.graph.music, id) } : null;
  }

  /** The tab went to the background: pause everything without losing its place. */
  async suspend(): Promise<void> {
    if (this.context?.state === "running") await this.context.suspend();
  }
  async resume(): Promise<void> {
    if (this.context?.state === "suspended") await this.context.resume();
  }

  async close(): Promise<void> {
    this.waiting?.();
    this.ambient?.player.stop();
    this.ambient = null;
    this.wanted = null;
    const context = this.context;
    this.context = null;
    this.graph = null;
    if (context && context.state !== "closed") await context.close();
  }
}
