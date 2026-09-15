export interface MeterEvent {
  peak: number; // raw input peak, dB
  env: number; // band envelope, dB
  gate: boolean;
  step: number;
}

export interface HitEvent {
  velocity: number;
  note: number;
  step: number;
}

export interface PresetRef {
  id: string;
  name: string;
  factory: boolean;
}

export interface StateEvent {
  samplePath: string;
  sampleName: string;
  sampleError: string;
  offsets: string;
  preset: PresetRef;
  modified: boolean;
  learning: boolean;
}

export interface PresetInfo extends PresetRef {
  description: string;
}

export interface PresetsEvent {
  items: PresetInfo[];
}

export interface HostInfo {
  version: string;
  midiOut: boolean;
  format: string;
}

export const emptyState: StateEvent = {
  samplePath: "",
  sampleName: "",
  sampleError: "",
  offsets: "0 0 7 12",
  preset: { id: "", name: "", factory: false },
  modified: false,
  learning: false,
};
