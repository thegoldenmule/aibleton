import { mkdir } from "node:fs/promises";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { SystemClock, type Clock } from "../../core/clock.ts";
import type { Logger } from "../../log.ts";
import { McpConnection } from "../mcp/client.ts";
import { localPathFor } from "./files.ts";
import { spliceSampleHash, spliceSampleUrl } from "@aibleton/protocol";
import { parseCompatibleResults, parseDownload, parseSearchResults, parseStack } from "./markdown.ts";
import { SplicePageUnreadableError, pageNamesNoSample, parseSamplePage, type SamplePage } from "./page.ts";
import { CallWindow, SpliceRateLimitedError, isRateLimited } from "./throttle.ts";
import type { CompatibleOptions, CompatibleSound, DownloadResult, LookupOptions, SearchOptions, SimilarOptions, Sound, SplicePort, Stack } from "./types.ts";

export interface McpSpliceOptions {
  url: string;
  /** Plain bearer override (`SPLICE_MCP_TOKEN`); wins over `authProvider`. */
  token?: string;
  /** OAuth provider holding the login made by `bun run splice:login`. */
  authProvider?: OAuthClientProvider;
  log: Logger;
  /** Fetches the presigned download URL and the public sample page; injectable for tests. Defaults to the global fetch. */
  fetch?: FetchLike;
  /** Paces calls under Splice's per-minute limit; injectable so tests can move time. Defaults to the system clock. */
  clock?: Clock;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Splice's presigned URLs live 119 s. A fetch that stalls is given this long,
 * enforced by a wall clock as well as the abort signal (a stalled connect has
 * been seen to ignore the signal), then retried once: re-fetching the same URL
 * is free, unlike asking Splice for a new one.
 */
const DOWNLOAD_TIMEOUT_MS = 30_000;
const DOWNLOAD_ATTEMPTS = 2;
/** The public sample page is ~200 KB of server-rendered HTML; anything slower than this is not coming. */
const PAGE_TIMEOUT_MS = 15_000;
/** Looked-up sounds kept per adapter: a sample's metadata does not change, and a turn often asks twice. */
const LOOKUP_CACHE_SIZE = 64;
/**
 * Splice allows 60 tool calls a minute per account. Mate starts at most this many in any minute,
 * leaving a little of it for whatever else is signed in as the drummer.
 */
export const CALLS_PER_MINUTE = 50;
/** Times a call Splice refused for the limit is tried again, each after a full minute's pause. */
export const RATE_LIMIT_RETRIES = 2;

/** Rejects after `ms` and aborts `controller`; the timer is always cleared so nothing outlives the call. */
function withDeadline<T>(p: Promise<T>, ms: number, label: string, controller?: AbortController): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      controller?.abort();
      reject(new Error(`${label} stalled for ${ms}ms`));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Splice port over the remote Splice MCP server (streamable HTTP).
 * Auth is OAuth through `authProvider` (tokens saved by the login command, refreshed by the SDK on
 * 401) or a plain bearer token when one is configured.
 */
export class McpSpliceAdapter implements SplicePort {
  readonly kind = "mcp" as const;
  readonly connection: McpConnection;
  private readonly looked = new Map<string, Sound>();
  private readonly window: CallWindow;

  constructor(private readonly opts: McpSpliceOptions) {
    this.window = new CallWindow(opts.clock ?? new SystemClock(), CALLS_PER_MINUTE, 60_000);
    this.connection = new McpConnection(
      { kind: "http", url: opts.url, bearerToken: opts.token, authProvider: opts.authProvider },
      opts.log,
      "aibleton-mate-splice",
    );
  }

  async connect(timeoutMs?: number): Promise<void> {
    await this.connection.connect(timeoutMs);
  }

  /**
   * Every tool call goes through here: paced under the per-minute limit, and — when Splice still
   * says "Too many requests" (another client shares the account's minute) — paused a full window
   * and tried again, a bounded number of times, before giving up with `SpliceRateLimitedError`.
   */
  private async call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      await this.window.acquire(signal);
      try {
        return await this.connection.callTool(name, args);
      } catch (err) {
        if (!isRateLimited(err)) throw err;
        this.window.saturate();
        if (attempt >= RATE_LIMIT_RETRIES) throw new SpliceRateLimitedError(name);
        this.opts.log.warn(`Splice rate-limited ${name}; pausing a minute before trying again (${attempt + 1}/${RATE_LIMIT_RETRIES})`);
      }
    }
  }

  async searchSounds(query: string, opts: SearchOptions = {}): Promise<Sound[]> {
    const args: Record<string, unknown> = { query, ...rangeArgs(opts) };
    return parseSearchResults(await this.call("describe_a_sound", args, opts.signal));
  }

  /**
   * The sound a sample link names. No MCP tool takes a link or its hash, so this reads the public
   * sample page (no auth) for the asset uuid and file name, then searches `describe_a_sound` for
   * the file name and keeps the hit that is this sample — which is what gives it a duration and
   * MCP's own fields. When the search does not find it, the page alone answers, without a duration.
   * Null when the link names no sample (Splice answers 404, or the page says there is none);
   * `SplicePageUnreadableError` when the page answered but could not be read (a layout change).
   * Only a sound the search confirmed is cached: a page-only answer is a degraded one (no
   * duration, so no bar count), and the next lookup should try the search again.
   */
  async lookupSound(ref: string, opts: LookupOptions = {}): Promise<Sound | null> {
    const hash = spliceSampleHash(ref);
    if (!hash) return null;
    const cached = this.looked.get(hash);
    if (cached) return cached;
    const page = await this.fetchSamplePage(hash, opts.signal);
    if (!page) return null;
    let hits: Sound[] = [];
    try {
      hits = await this.searchSounds(page.fileName.replace(/\.[a-z0-9]+$/i, ""), { type: page.type, ...(opts.signal ? { signal: opts.signal } : {}) });
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      this.opts.log.warn(`searching Splice for ${page.fileName} failed; answering from its page alone: ${err instanceof Error ? err.message : String(err)}`);
    }
    const hit = hits.find((s) => s.uuid === page.catalogUuid || s.url.toLowerCase().includes(hash));
    const sound: Sound = {
      ...(hit ?? soundFromPage(page)),
      ...(page.packTitle ? { packTitle: page.packTitle } : {}),
      ...(page.genres.length ? { genres: page.genres } : {}),
    };
    if (hit) {
      if (this.looked.size >= LOOKUP_CACHE_SIZE) this.looked.delete(this.looked.keys().next().value!);
      this.looked.set(hash, sound);
    }
    return sound;
  }

  async similarSounds(uuid: string, opts: SimilarOptions = {}): Promise<Sound[]> {
    const args: Record<string, unknown> = { asset_uuid: uuid, ...rangeArgs(opts) };
    if (opts.allowSamePack) args.allow_same_pack = true;
    return parseSearchResults(await this.call("find_similar_sounds", args, opts.signal));
  }

  async compatibleSounds(seedUuids: string[], opts: CompatibleOptions = {}): Promise<CompatibleSound[]> {
    const args: Record<string, unknown> = { seed_asset_uuids: seedUuids.slice(0, 16), ...rangeArgs(opts) };
    if (opts.query) args.query = opts.query;
    return parseCompatibleResults(await this.call("find_compatible_sounds", args, opts.signal));
  }

  private async fetchSamplePage(hash: string, signal?: AbortSignal): Promise<SamplePage | null> {
    const doFetch = this.opts.fetch ?? fetch;
    const controller = new AbortController();
    if (signal?.aborted) throw new Error("aborted");
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await withDeadline(doFetch(spliceSampleUrl(hash), { signal: controller.signal, redirect: "follow" }), PAGE_TIMEOUT_MS, "the Splice sample page", controller);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`the Splice sample page answered HTTP ${res.status}`);
      const html = await withDeadline(res.text(), PAGE_TIMEOUT_MS, "the Splice sample page", controller);
      const page = parseSamplePage(html);
      // A page for some other sample is a redirect gone wrong, not this one.
      if (page) return page.hash === hash ? page : null;
      if (pageNamesNoSample(html)) return null;
      // Splice answered, but not in the shape this scrape knows: every link would now read as dead,
      // so say what it really is.
      this.opts.log.warn(`the Splice sample page for ${hash} answered but carried no sample this adapter can read; its layout may have changed (ports/splice/page.ts)`);
      throw new SplicePageUnreadableError();
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async promptToStack(prompt: string, bpm: number): Promise<Stack> {
    const target = Math.round(bpm);
    const text = await this.call("prompt_to_stack", {
      prompt: /\bbpm\b/i.test(prompt) ? prompt : `${prompt} at ${target} bpm`,
      bpm_min: Math.max(40, target - 10),
      bpm_max: Math.min(300, target + 10),
    });
    return parseStack(text, { name: prompt.slice(0, 64), bpm: target });
  }

  async createStack(seedUuid: string, bpm?: number): Promise<Stack> {
    const args: Record<string, unknown> = { asset_uuid: seedUuid };
    if (bpm !== undefined) args.bpm = Math.round(bpm);
    const text = await this.call("create_stack", args);
    return parseStack(text, { name: `Stack from ${seedUuid.slice(0, 8)}`, bpm: bpm ?? 0 });
  }

  /** Spends one Splice credit the first time an asset is downloaded, then writes the file under `dir`. */
  async downloadAsset(uuid: string, dir: string): Promise<DownloadResult> {
    this.opts.log.warn(`downloading Splice asset ${uuid} (may spend a credit)`);
    const text = await this.call("download_asset", { asset_uuid: uuid });
    const { fileName, url } = parseDownload(text, uuid);
    if (!url) throw new Error(`download_asset returned no URL for ${uuid}: ${text.slice(0, 200)}`);
    const localPath = localPathFor(dir, uuid, fileName);
    await mkdir(dir, { recursive: true });
    const doFetch = this.opts.fetch ?? fetch;
    let lastError: unknown;
    for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
      try {
        const controller = new AbortController();
        const res = await withDeadline(doFetch(url, { signal: controller.signal }), DOWNLOAD_TIMEOUT_MS, `fetch of ${fileName}`, controller);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        // Read fully, then write bytes: `Bun.write(path, response)` has been seen to never resolve.
        const bytes = await withDeadline(res.arrayBuffer(), DOWNLOAD_TIMEOUT_MS, `body of ${fileName}`, controller);
        await Bun.write(localPath, bytes);
        return { uuid, fileName, url, localPath };
      } catch (err) {
        lastError = err;
        this.opts.log.warn(`fetching asset ${uuid} failed (attempt ${attempt}/${DOWNLOAD_ATTEMPTS}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new Error(`fetching asset ${uuid} (${fileName}) failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }

  async close(): Promise<void> {
    await this.connection.close();
  }
}

function rangeArgs(opts: SearchOptions): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (opts.bpmMin !== undefined) args.bpm_min = Math.round(opts.bpmMin);
  if (opts.bpmMax !== undefined) args.bpm_max = Math.round(opts.bpmMax);
  if (opts.type) args.type = opts.type;
  return args;
}

/** The page's answer alone, for a sample the search did not find again: everything but a duration. */
function soundFromPage(page: SamplePage): Sound {
  return {
    uuid: page.catalogUuid,
    fileName: page.fileName,
    bpm: page.bpm,
    key: page.key,
    durationSec: null,
    type: page.type,
    pack: page.label,
    tags: page.tags,
    url: spliceSampleUrl(page.hash),
  };
}
