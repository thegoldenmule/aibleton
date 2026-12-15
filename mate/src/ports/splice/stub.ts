import { mkdir } from "node:fs/promises";
import { spliceSampleHash } from "@aibleton/protocol";
import { localPathFor, placeholderWav } from "./files.ts";
import linkedFixtures from "./fixtures/linked.json";
import fixtures from "./fixtures/sounds.json";
import { hashHex } from "./markdown.ts";
import type { CompatibleOptions, CompatibleSound, DownloadResult, LookupOptions, SearchOptions, SimilarOptions, Sound, SplicePort, Stack, StackLayer } from "./types.ts";

const LAYER_TYPES = ["drums", "percussion", "bass", "keys"] as const;
const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Splice port backed by a fixture file. Deterministic, offline, never spends credits. */
export class FixtureSpliceAdapter implements SplicePort {
  readonly kind = "stub" as const;
  readonly calls: { method: keyof SplicePort; args: unknown[] }[] = [];
  private readonly sounds: Sound[];
  /**
   * Sounds only a link reaches: what `lookupSound` answers besides the searchable ones. Kept out of
   * search so adding one never moves another test's ranking; the default is the Origin Sound
   * songstarter whose link started all this, so a stub session resolves it like a live one.
   */
  private readonly linked: Sound[];

  constructor(sounds: Sound[] = fixtures as Sound[], linked: Sound[] = linkedFixtures as Sound[]) {
    this.sounds = sounds;
    this.linked = linked;
  }

  async searchSounds(query: string, opts: SearchOptions = {}): Promise<Sound[]> {
    this.calls.push({ method: "searchSounds", args: [query, opts] });
    const words = query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2);
    const inRange = this.sounds.filter((s) => {
      if (opts.type && s.type !== opts.type) return false;
      if (s.bpm !== null) {
        if (opts.bpmMin !== undefined && s.bpm < opts.bpmMin) return false;
        if (opts.bpmMax !== undefined && s.bpm > opts.bpmMax) return false;
      }
      return true;
    });
    const score = (s: Sound) => {
      const hay = `${s.fileName} ${s.pack} ${s.tags.join(" ")}`.toLowerCase();
      return words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0);
    };
    const ranked = [...inRange].sort((a, b) => score(b) - score(a));
    const matched = ranked.filter((s) => score(s) > 0);
    // Always give the brain something to work with.
    const result = matched.length >= 3 ? matched : ranked.slice(0, Math.max(3, matched.length));
    return result.length ? result : this.sounds.slice(0, 3);
  }

  /** A fixture whose link carries the hash, or whose uuid is the ref; null for anything else. */
  async lookupSound(ref: string, opts: LookupOptions = {}): Promise<Sound | null> {
    this.calls.push({ method: "lookupSound", args: [ref] });
    if (opts.signal?.aborted) throw new Error("aborted");
    const hash = spliceSampleHash(ref);
    const all = [...this.linked, ...this.sounds];
    const found = hash ? all.find((s) => s.url.toLowerCase().includes(hash)) : all.find((s) => s.uuid === ref.trim().toLowerCase());
    return found ?? null;
  }

  /** The other fixtures that share the most tags with the seed, most first; never the seed itself. */
  async similarSounds(uuid: string, opts: SimilarOptions = {}): Promise<Sound[]> {
    this.calls.push({ method: "similarSounds", args: [uuid, opts] });
    const seed = [...this.linked, ...this.sounds].find((s) => s.uuid === uuid);
    if (!seed) return [];
    const tags = new Set(seed.tags);
    const overlap = (s: Sound) => s.tags.filter((t) => tags.has(t)).length;
    return this.inRange(opts)
      .filter((s) => s.uuid !== uuid)
      .map((s, i) => ({ s, i, n: overlap(s) }))
      .sort((a, b) => b.n - a.n || a.i - b.i)
      .slice(0, 10)
      .map(({ s }) => s);
  }

  /**
   * The other fixtures in range, those already in the first seed's key first, each with the
   * semitones (-6..+5) that would bring it there. Unpitched sounds fit as they are.
   */
  async compatibleSounds(seedUuids: string[], opts: CompatibleOptions = {}): Promise<CompatibleSound[]> {
    this.calls.push({ method: "compatibleSounds", args: [seedUuids, opts] });
    const all = [...this.linked, ...this.sounds];
    const seeds = new Set(seedUuids);
    const key = seedUuids.map((u) => all.find((s) => s.uuid === u)?.key).find((k) => k);
    const shift = (s: Sound): number => {
      if (!key || !s.key) return 0;
      const d = (NOTES.indexOf(key.root) - NOTES.indexOf(s.key.root) + 12) % 12;
      return d > 5 ? d - 12 : d;
    };
    return this.inRange(opts)
      .filter((s) => !seeds.has(s.uuid))
      .map((s, i) => ({ sound: { ...s, pitchShift: shift(s) }, i }))
      .sort((a, b) => Math.abs(a.sound.pitchShift) - Math.abs(b.sound.pitchShift) || a.i - b.i)
      .slice(0, 10)
      .map(({ sound }) => sound);
  }

  private inRange(opts: SearchOptions): Sound[] {
    return this.sounds.filter((s) => {
      if (opts.type && s.type !== opts.type) return false;
      if (s.bpm !== null) {
        if (opts.bpmMin !== undefined && s.bpm < opts.bpmMin) return false;
        if (opts.bpmMax !== undefined && s.bpm > opts.bpmMax) return false;
      }
      return true;
    });
  }

  async promptToStack(prompt: string, bpm: number): Promise<Stack> {
    this.calls.push({ method: "promptToStack", args: [prompt, bpm] });
    return this.fakeStack(`prompt:${prompt}:${bpm}`, prompt.slice(0, 64) || "Stub stack", bpm, undefined);
  }

  async createStack(seedUuid: string, bpm?: number): Promise<Stack> {
    this.calls.push({ method: "createStack", args: [seedUuid, bpm] });
    const seed = this.sounds.find((s) => s.uuid === seedUuid) ?? this.sounds[0]!;
    if (seed.type !== "loop") throw new Error("Splice stacks require a loop as the seed, not a one-shot");
    return this.fakeStack(`seed:${seedUuid}:${bpm ?? ""}`, `Stack from ${seed.fileName}`, bpm ?? seed.bpm ?? 120, seed);
  }

  /** Writes a short silent WAV so stub mode yields a real local file. Never spends anything. */
  async downloadAsset(uuid: string, dir: string): Promise<DownloadResult> {
    this.calls.push({ method: "downloadAsset", args: [uuid, dir] });
    const sound = this.sounds.find((s) => s.uuid === uuid);
    const fileName = sound?.fileName ?? `${uuid}.wav`;
    const localPath = localPathFor(dir, uuid, fileName);
    await mkdir(dir, { recursive: true });
    await Bun.write(localPath, placeholderWav());
    return { uuid, fileName, url: `https://stub.splice.local/download/${uuid}/${encodeURIComponent(fileName)}`, localPath };
  }

  async close(): Promise<void> {}

  private fakeStack(key: string, name: string, bpm: number, seed: Sound | undefined): Stack {
    const h = hashHex(key);
    const pool = this.sounds.filter((s) => s.uuid !== seed?.uuid);
    const start = parseInt(h.slice(0, 4), 16) % Math.max(1, pool.length);
    const picks: Sound[] = seed ? [seed] : [];
    for (let i = 0; picks.length < 4 && i < pool.length; i++) picks.push(pool[(start + i) % pool.length]!);
    const layers: StackLayer[] = picks.map((sound, i) => ({
      uuid: fakeUuid(`${h}:layer:${i}`),
      layerType: LAYER_TYPES[i] ?? "others",
      sound,
    }));
    return { uuid: fakeUuid(`${h}:stack`), name, bpm, key: null, layers };
  }
}

function fakeUuid(key: string): string {
  const a = hashHex(key), b = hashHex(key + "b"), c = hashHex(key + "c"), d = hashHex(key + "d");
  return `${a}-${b.slice(0, 4)}-4${b.slice(5, 8)}-a${c.slice(1, 4)}-${c.slice(4)}${d}`.slice(0, 36);
}
