// Defaults for a plain browser (no plugin behind the page), so the layout can
// be worked on with `bun run hit:ui`. Mirrors hit/src/state/Parameters.h loosely.
import { ids, type ParamId } from "./ids.ts";

export interface MockSlider {
  start: number;
  end: number;
  skew: number;
  value: number;
  label: string;
}

const logSkew = (lo: number, hi: number) => Math.log(0.5) / Math.log((Math.sqrt(lo * hi) - lo) / (hi - lo));
const zeroSkew = (hi: number, centre: number) => Math.log(0.5) / Math.log(centre / hi);

export const mockSliders: Partial<Record<ParamId, MockSlider>> = {
  [ids.detLowHz]: { start: 20, end: 10000, skew: logSkew(20, 10000), value: 40, label: "Hz" },
  [ids.detHighHz]: { start: 60, end: 20000, skew: logSkew(60, 20000), value: 160, label: "Hz" },
  [ids.detOpen]: { start: -60, end: 0, skew: 1, value: -20, label: "dB" },
  [ids.detClose]: { start: -70, end: 0, skew: 1, value: -32, label: "dB" },
  [ids.detAttack]: { start: 0.1, end: 10, skew: logSkew(0.1, 10), value: 0.5, label: "ms" },
  [ids.detRelease]: { start: 5, end: 500, skew: logSkew(5, 500), value: 40, label: "ms" },
  [ids.detHold]: { start: 0, end: 300, skew: zeroSkew(300, 30), value: 40, label: "ms" },
  [ids.detRetrig]: { start: 5, end: 500, skew: logSkew(5, 500), value: 50, label: "ms" },
  [ids.detRearm]: { start: 0, end: 24, skew: 1, value: 4, label: "dB" },
  [ids.detVelWin]: { start: 0, end: 10, skew: 1, value: 4, label: "ms" },
  [ids.detBleed]: { start: 0, end: 1, skew: 1, value: 0.3, label: "" },
  [ids.detRejectLow]: { start: 20, end: 20000, skew: logSkew(20, 20000), value: 2000, label: "Hz" },
  [ids.detRejectHigh]: { start: 20, end: 20000, skew: logSkew(20, 20000), value: 5000, label: "Hz" },
  [ids.detRejectRatio]: { start: 1, end: 30, skew: 1, value: 8, label: "x" },
  [ids.detLookahead]: { start: 0, end: 10, skew: 1, value: 0, label: "ms" },
  [ids.velMin]: { start: 1, end: 127, skew: 1, value: 30, label: "" },
  [ids.velMax]: { start: 1, end: 127, skew: 1, value: 127, label: "" },
  [ids.stepRoot]: { start: 24, end: 72, skew: 1, value: 36, label: "" },
  [ids.stepIdleReset]: { start: 0, end: 10000, skew: zeroSkew(10000, 1000), value: 2000, label: "ms" },
  [ids.engLevel]: { start: -60, end: 6, skew: 1, value: 0, label: "dB" },
  [ids.engMix]: { start: 0, end: 100, skew: 1, value: 100, label: "%" },
  [ids.engPitch]: { start: -24, end: 24, skew: 1, value: 0, label: "st" },
  [ids.engLpf]: { start: 50, end: 20000, skew: logSkew(50, 20000), value: 800, label: "Hz" },
  [ids.engDrop]: { start: 0, end: 24, skew: 1, value: 12, label: "st" },
  [ids.engA]: { start: 0, end: 2000, skew: zeroSkew(2000, 30), value: 1, label: "ms" },
  [ids.engD]: { start: 1, end: 2000, skew: logSkew(1, 2000), value: 300, label: "ms" },
  [ids.engS]: { start: 0, end: 1, skew: 1, value: 0, label: "" },
  [ids.engR]: { start: 1, end: 2000, skew: logSkew(1, 2000), value: 80, label: "ms" },
  [ids.midiCh]: { start: 1, end: 16, skew: 1, value: 1, label: "" },
  [ids.midiLen]: { start: 10, end: 2000, skew: logSkew(10, 2000), value: 120, label: "ms" },
  [ids.midiFixedNote]: { start: -1, end: 127, skew: 1, value: -1, label: "" },
};

export const mockToggles: Partial<Record<ParamId, boolean>> = {
  [ids.detRejectOn]: false,
  [ids.midiOn]: true,
};

export const mockCombos: Partial<Record<ParamId, { choices: string[]; value: number }>> = {
  [ids.velCurve]: { choices: ["Linear", "Soft", "Hard", "Fixed"], value: 1 },
  [ids.stepMode]: { choices: ["Up", "Down", "Random", "As written"], value: 0 },
  [ids.engMode]: { choices: ["Sample", "Synth", "MIDI only"], value: 1 },
  [ids.engWave]: { choices: ["Sine", "Triangle", "Saw"], value: 0 },
  [ids.midiNoteOff]: { choices: ["Fixed length", "Until next hit", "On gate close"], value: 0 },
};
