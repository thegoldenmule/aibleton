import { join } from "node:path";
import { ALL_CAPABILITIES } from "@aibleton/protocol";
import type { AbletonCapabilities, DawState } from "@aibleton/protocol";
import type { AbletonPort, CallContext } from "../../src/ports/ableton/types.ts";
import type { CompatibleOptions, CompatibleSound, DownloadResult, LookupOptions, SearchOptions, SimilarOptions, Sound, SplicePort, Stack } from "../../src/ports/splice/types.ts";

export function makeSession(overrides: Partial<DawState["transport"]> = {}, capturedAt = 0): DawState {
  return {
    transport: { tempo: 120, signatureNumerator: 4, signatureDenominator: 4, isPlaying: false, currentSongTime: 0, songLength: 0, ...overrides },
    tracks: [
      { index: 0, name: "Drums", kind: "midi", mute: false, solo: false, arm: false, volume: 0.85, clipSlots: [{ index: 0, clip: null }], arrangementClips: [] },
    ],
    capturedAt,
  };
}

export type RecordedCall = { method: string; args: unknown[]; ctx?: CallContext };

/** Recording fake for AbletonPort. Keeps a mutable session so tests can observe setTempo etc. */
export class FakeAbleton implements AbletonPort {
  readonly kind = "stub" as const;
  readonly calls: RecordedCall[] = [];
  session: DawState = makeSession();
  failSnapshot: Error | null = null;
  failNext: Error | null = null;
  /** What `capabilities()` answers; a test can turn the fork's tools off. */
  caps: AbletonCapabilities = { ...ALL_CAPABILITIES };
  /** Methods that always throw. `failNext` can only fail the very next call, whichever it is. */
  readonly failOn = new Set<string>();

  private rec(method: string, args: unknown[], ctx?: CallContext) {
    this.calls.push(ctx ? { method, args, ctx } : { method, args });
    if (this.failOn.has(method)) throw new Error(`${method} failed`);
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
  }
  async getSnapshot(): Promise<DawState> {
    if (this.failSnapshot) throw this.failSnapshot;
    this.calls.push({ method: "getSnapshot", args: [] });
    return structuredClone(this.session);
  }
  async capabilities(ctx?: CallContext): Promise<AbletonCapabilities> {
    this.rec("capabilities", [], ctx);
    return { ...this.caps };
  }
  async deleteTrack(track: number, ctx?: CallContext) {
    this.rec("deleteTrack", [track], ctx);
  }
  async deleteArrangementClip(track: number, atBeat: number, name?: string, ctx?: CallContext) {
    this.rec("deleteArrangementClip", name === undefined ? [track, atBeat] : [track, atBeat, name], ctx);
    return { deleted: 1 };
  }
  async trimArrangementClip(track: number, atBeat: number, endBeat: number, ctx?: CallContext) {
    this.rec("trimArrangementClip", [track, atBeat, endBeat], ctx);
    return { endBeat };
  }
  async createScene(index = -1, ctx?: CallContext): Promise<number> {
    this.rec("createScene", [index], ctx);
    return index < 0 ? (this.session.tracks[0]?.clipSlots.length ?? 0) : index;
  }
  async createAudioTrack(name: string, ctx?: CallContext): Promise<number> {
    this.rec("createAudioTrack", [name], ctx);
    return this.session.tracks.length;
  }
  async setTrackName(track: number, name: string, ctx?: CallContext) {
    this.rec("setTrackName", [track, name], ctx);
  }
  async createAudioClip(track: number, slot: number, path: string, ctx?: CallContext) {
    this.rec("createAudioClip", [track, slot, path], ctx);
    return { lengthBeats: 16 };
  }
  async setClipName(track: number, slot: number, name: string, ctx?: CallContext) {
    this.rec("setClipName", [track, slot, name], ctx);
  }
  async deleteClip(track: number, slot: number, ctx?: CallContext) {
    this.rec("deleteClip", [track, slot], ctx);
  }
  async duplicateToArrangement(track: number, slot: number, atBeat: number, ctx?: CallContext) {
    this.rec("duplicateToArrangement", [track, slot, atBeat], ctx);
  }
  async createLocator(name: string, atBeat: number, ctx?: CallContext) {
    this.rec("createLocator", [name, atBeat], ctx);
  }
  async setTempo(bpm: number, ctx?: CallContext) {
    this.rec("setTempo", [bpm], ctx);
    this.session = { ...this.session, transport: { ...this.session.transport, tempo: bpm } };
  }
  async fireClip(track: number, slot: number, ctx?: CallContext) {
    this.rec("fireClip", [track, slot], ctx);
  }
  async startPlayback(ctx?: CallContext) {
    this.rec("startPlayback", [], ctx);
  }
  async stopPlayback(ctx?: CallContext) {
    this.rec("stopPlayback", [], ctx);
  }
  async close() {}
  callsOf(method: string): RecordedCall[] {
    return this.calls.filter((c) => c.method === method);
  }
}

export class FakeSplice implements SplicePort {
  readonly kind = "stub" as const;
  readonly calls: RecordedCall[] = [];
  /** Scripts search results; `null` means every search returns nothing. */
  search: ((query: string, opts?: SearchOptions) => Sound[] | Promise<Sound[]>) | null = null;
  /** Downloads of these uuids throw. Writes nothing to disk either way. */
  readonly failDownloads = new Set<string>();
  async searchSounds(query: string, opts?: SearchOptions): Promise<Sound[]> {
    this.calls.push({ method: "searchSounds", args: [query, opts] });
    return this.search ? await this.search(query, opts) : [];
  }
  /** Sounds `lookupSound` answers, keyed by the link or hash it is asked with; anything else is null. */
  readonly linked = new Map<string, Sound>();
  /** Scripts `similarSounds` and `compatibleSounds`; both return nothing by default. */
  similar: ((uuid: string, opts?: SimilarOptions) => Sound[]) | null = null;
  compatible: ((seeds: string[], opts?: CompatibleOptions) => CompatibleSound[]) | null = null;
  async lookupSound(ref: string, _opts?: LookupOptions): Promise<Sound | null> {
    this.calls.push({ method: "lookupSound", args: [ref] });
    return this.linked.get(ref) ?? null;
  }
  async similarSounds(uuid: string, opts?: SimilarOptions): Promise<Sound[]> {
    this.calls.push({ method: "similarSounds", args: [uuid, opts] });
    return this.similar ? this.similar(uuid, opts) : [];
  }
  async compatibleSounds(seedUuids: string[], opts?: CompatibleOptions): Promise<CompatibleSound[]> {
    this.calls.push({ method: "compatibleSounds", args: [seedUuids, opts] });
    return this.compatible ? this.compatible(seedUuids, opts) : [];
  }
  async promptToStack(prompt: string, bpm: number): Promise<Stack> {
    this.calls.push({ method: "promptToStack", args: [prompt, bpm] });
    return { uuid: "00000000-0000-0000-0000-000000000000", name: "fake stack", bpm, key: null, layers: [] };
  }
  async createStack(seedUuid: string, bpm?: number): Promise<Stack> {
    this.calls.push({ method: "createStack", args: [seedUuid, bpm] });
    return { uuid: "00000000-0000-0000-0000-000000000001", name: "fake stack", bpm: bpm ?? 120, key: null, layers: [] };
  }
  async downloadAsset(uuid: string, dir: string): Promise<DownloadResult> {
    this.calls.push({ method: "downloadAsset", args: [uuid, dir] });
    if (this.failDownloads.has(uuid)) throw new Error(`download of ${uuid} failed`);
    return { uuid, fileName: "fake.wav", url: "https://example.invalid/fake.wav", localPath: join(dir, `${uuid}.wav`) };
  }
  async close() {}
}
