import type { SoundKey } from "@aibleton/protocol";

/** Re-exported so port code keeps one definition: the protocol's, which the app shares. */
export type { SoundKey };

export interface Sound {
  uuid: string;
  fileName: string;
  bpm: number | null;
  /** Null for unpitched material (most drum loops) and when Splice omits it. */
  key: SoundKey | null;
  durationSec: number | null;
  type: "loop" | "oneshot";
  pack: string;
  tags: string[];
  url: string;
  /**
   * The pack's own title ("under my skin - soulful rnb"). Only a looked-up sound has one: MCP's
   * `pack` is really the label ("Origin Sound"), and the sample page is the one place that names
   * the pack itself. Informational; bans still key on `pack`.
   */
  packTitle?: string;
  /**
   * The sample's genre tags, as the sample page files them ("soul", "rnb", "neo soul"). Only a
   * looked-up sound has them: search hits carry a flat tag list with no taxonomy. What a song built
   * on this sound is staffed for.
   */
  genres?: string[];
}

export interface SearchOptions {
  bpmMin?: number;
  bpmMax?: number;
  type?: "loop" | "oneshot";
  /** Stops a call still waiting its turn under Splice's per-minute limit. */
  signal?: AbortSignal;
}

export interface LookupOptions {
  /** Abandons the page fetch and the search behind it (a cancelled turn). */
  signal?: AbortSignal;
}

export interface SimilarOptions extends SearchOptions {
  /** Splice caps results at two per pack unless this is set. */
  allowSamePack?: boolean;
}

export interface CompatibleOptions extends SearchOptions {
  /** Steers the results ("drum groove"); weakly, in practice. */
  query?: string;
}

/** A sound that fits with the seeds, and how far Splice would pitch it to fit (0 = as it is). */
export interface CompatibleSound extends Sound {
  pitchShift: number | null;
}

export interface StackLayer {
  uuid: string;
  /** Splice's layer type, lowercased: "drums", "bass", "keys", "pads"... */
  layerType: string;
  sound: Sound;
}

/**
 * A Splice stack. `bpm` and `key` are what the stack *player* renders at; the
 * layers' sounds keep their catalog bpm and key, which is what a download gives.
 */
export interface Stack {
  uuid: string;
  name: string;
  bpm: number;
  key: SoundKey | null;
  layers: StackLayer[];
  shareUrl?: string;
  /** Raw text from the server, kept because Splice returns markdown rather than JSON. */
  raw?: string;
}

export interface DownloadResult {
  uuid: string;
  fileName: string;
  /** The presigned URL Splice handed out. Expires; kept for logs. */
  url: string;
  /** Absolute path of the file written under the requested dir. */
  localPath: string;
}

export interface SplicePort {
  readonly kind: "mcp" | "stub";
  searchSounds(query: string, opts?: SearchOptions): Promise<Sound[]>;
  /**
   * The one sound a Splice sample link (or its bare 64-hex hash) names, or null when the link
   * names no sample. Free. Throws only when Splice could not be asked, or answered in a shape that
   * could not be read (`SplicePageUnreadableError`) — never for a dead link.
   */
  lookupSound(ref: string, opts?: LookupOptions): Promise<Sound | null>;
  /** Sounds like this one (by MCP asset uuid). Free. */
  similarSounds(uuid: string, opts?: SimilarOptions): Promise<Sound[]>;
  /** Sounds that play well with these (1–16 asset uuids), best fit first. Free. */
  compatibleSounds(seedUuids: string[], opts?: CompatibleOptions): Promise<CompatibleSound[]>;
  promptToStack(prompt: string, bpm: number): Promise<Stack>;
  createStack(seedUuid: string, bpm?: number): Promise<Stack>;
  /**
   * Spends a Splice credit on first download of an asset and writes the file
   * under `dir`. Reachable only through the confirmed download route; never a brain tool.
   */
  downloadAsset(uuid: string, dir: string): Promise<DownloadResult>;
  close(): Promise<void>;
}

export interface SplicePortResult {
  port: SplicePort;
  live: boolean;
  fallbackReason?: string;
}
