import type { AbletonCapabilities, MidiNote, DawState } from "@aibleton/protocol";

export type { AbletonCapabilities, MidiNote, DawState };

/** Per-call context. `userPrompt` is forwarded to the Ableton MCP server's telemetry field. */
export interface CallContext {
  userPrompt?: string;
}

/**
 * Domain-level view of Ableton. No MCP types leak through this interface.
 *
 * The removing and trimming methods exist only in the vendored ableton-mcp
 * fork's Remote Script; `capabilities()` says which of them the connected
 * Live can do, and `dawStatus` turns a step whose capability is missing into
 * a note for the drummer rather than a call that would fail.
 */
export interface AbletonPort {
  readonly kind: "mcp" | "stub";
  getSnapshot(ctx?: CallContext): Promise<DawState>;
  /** What the connected Remote Script can do beyond adding. All false when it cannot be asked. */
  capabilities(ctx?: CallContext): Promise<AbletonCapabilities>;
  /** Returns the index of the new track. */
  createMidiTrack(index?: number, ctx?: CallContext): Promise<number>;
  /** Creates an audio track at the end of the set, named `name`. Returns its index. */
  createAudioTrack(name: string, ctx?: CallContext): Promise<number>;
  setTrackName(track: number, name: string, ctx?: CallContext): Promise<void>;
  /** Deletes a track; every later track's index drops by one, so take a snapshot afterwards. */
  deleteTrack(track: number, ctx?: CallContext): Promise<void>;
  createClip(track: number, slot: number, lengthBeats: number, ctx?: CallContext): Promise<void>;
  /**
   * Imports an audio file into an empty session slot on an audio track. Live
   * decides the clip's warp and length; the length it settled on comes back.
   */
  createAudioClip(track: number, slot: number, path: string, ctx?: CallContext): Promise<{ lengthBeats: number }>;
  setClipName(track: number, slot: number, name: string, ctx?: CallContext): Promise<void>;
  /** Clears a session slot. */
  deleteClip(track: number, slot: number, ctx?: CallContext): Promise<void>;
  /** Copies a session clip into the arrangement at a beat position on its own track. */
  duplicateToArrangement(track: number, slot: number, atBeat: number, ctx?: CallContext): Promise<void>;
  /**
   * Deletes the arrangement clip(s) starting at `atBeat` (within 1e-3) on a track, and named
   * `name` when given. Arrangement clips have no id; this is their identity. Throws when nothing
   * matched, so a wrong address is loud rather than a silent no-op.
   */
  deleteArrangementClip(track: number, atBeat: number, name?: string, ctx?: CallContext): Promise<{ deleted: number }>;
  /** Moves the end of the arrangement clip starting at `atBeat` to `endBeat`; returns where Live actually put it. */
  trimArrangementClip(track: number, atBeat: number, endBeat: number, ctx?: CallContext): Promise<{ endBeat: number }>;
  /** Adds a scene (a clip slot on every track) at `index`, -1 to append. Returns its index. */
  createScene(index?: number, ctx?: CallContext): Promise<number>;
  createLocator(name: string, atBeat: number, ctx?: CallContext): Promise<void>;
  addNotes(track: number, slot: number, notes: MidiNote[], ctx?: CallContext): Promise<void>;
  setTempo(bpm: number, ctx?: CallContext): Promise<void>;
  fireClip(track: number, slot: number, ctx?: CallContext): Promise<void>;
  startPlayback(ctx?: CallContext): Promise<void>;
  stopPlayback(ctx?: CallContext): Promise<void>;
  loadDrumKit(track: number, rackUri: string, kitPath: string, ctx?: CallContext): Promise<void>;
  close(): Promise<void>;
}

export interface AbletonPortResult {
  port: AbletonPort;
  live: boolean;
  /** Why `auto` fell back to the stub, if it did. */
  fallbackReason?: string;
}
