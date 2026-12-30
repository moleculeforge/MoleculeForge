/** Enough of WebAudio to follow the signal path in jsdom. What it sounds like is measured in a browser (tests/e2e-game/audio.spec.ts). */
import { vi } from "vitest";

export interface FakeParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
}
export interface FakeNode {
  readonly kind: string;
  readonly goesTo: FakeNode[];
  readonly gain?: FakeParam;
  readonly stop?: ReturnType<typeof vi.fn>;
}

export function fakeContext() {
  const made: Record<string, number> = {};
  const nodes: FakeNode[] = [];
  const param = (value = 0) => ({ value, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
  const connections: [string, string][] = [];
  const node = (kind: string, extra: Record<string, unknown> = {}) => {
    made[kind] = (made[kind] ?? 0) + 1;
    const goesTo: FakeNode[] = [];
    const self = {
      kind, goesTo, disconnect: vi.fn(), ...extra,
      connect: (to: FakeNode) => {
        connections.push([kind, to.kind]);
        goesTo.push(to);
      },
    };
    nodes.push(self as FakeNode);
    return self as never;
  };
  const context = {
    currentTime: 0,
    state: "running" as AudioContextState,
    sampleRate: 8000,
    destination: node("destination"),
    createDynamicsCompressor: () => node("limiter", { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), reduction: 0 }),
    createGain: () => node("gain", { gain: param(1) }),
    createBiquadFilter: () => node("filter", { type: "", frequency: param(), Q: param() }),
    createConvolver: () => node("reverb", { buffer: null }),
    createStereoPanner: () => node("pan", { pan: param() }),
    createOscillator: () => node("oscillator", { type: "sine", frequency: param(), detune: param(), start: vi.fn(), stop: vi.fn() }),
    createBufferSource: () => node("recording", { buffer: null, loop: false, loopEnd: 0, start: vi.fn(), stop: vi.fn() }),
    createBuffer: (channels: number, length: number, sampleRate: number) => ({ length, sampleRate, numberOfChannels: channels, getChannelData: () => new Float32Array(length), copyToChannel: () => undefined }),
    resume: vi.fn(async () => undefined),
    suspend: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
  return { context: context as unknown as BaseAudioContext, clock: context, made, nodes, connections };
}

/** Runs `body` in a page that has WebAudio (jsdom has none; the engine asks for the name before it builds anything), or that lacks it. */
export async function withAudioContext(present: boolean, body: () => Promise<void>): Promise<void> {
  const had = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  if (present) Object.defineProperty(globalThis, "AudioContext", { value: class {}, configurable: true, writable: true });
  else Reflect.deleteProperty(globalThis, "AudioContext");
  try {
    await body();
  } finally {
    if (had) Object.defineProperty(globalThis, "AudioContext", had);
    else Reflect.deleteProperty(globalThis, "AudioContext");
  }
}
