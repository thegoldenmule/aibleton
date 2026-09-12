import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  SongEventSchema,
  SongSchema,
  applySongEvent,
  emptySongLog,
  historyOf,
  isOpeningSongEvent,
  isPlanSongEvent,
  sameDocument,
  type Song,
  type SongEvent,
  type SongHistory,
  type SongLogEntry,
  type SongLogState,
} from "@aibleton/protocol";
import { silentLogger, type Logger } from "../log.ts";
import { newId } from "./commands.ts";
import { assertValidDocumentId, isValidDocumentId } from "./ids.ts";
import { readJournal } from "./journal.ts";

/** True when `id` is safe to use as a song filename. */
export function isValidSongId(id: string): boolean {
  return isValidDocumentId(id);
}

export interface SongStoreOptions {
  /** Directory holding one `<id>.jsonl` (the truth) and one `<id>.json` (the projection) per song. Created lazily. */
  dir: string;
  /** The only clock the store has; adoption stamps the record's own `createdAt` instead. */
  now: () => number;
  log?: Logger;
}

interface Open {
  state: SongLogState;
  /** The `seq` the next line takes: past the largest already on disk, readable or not. */
  nextSeq: number;
}

/**
 * The song aggregate: one append-only `<id>.jsonl` per song is the truth, and
 * `<id>.json` beside it is a projection rebuilt from the fold. The store is
 * its own thing rather than a `LibraryStore` — the log is per id, the events
 * are fine-grained and the fold is not a list upsert — but it follows the same
 * disciplines: fold before write, an **awaited** append that throws (a failed
 * write is a 500, never a 200 with nothing written), the projection written
 * after and its failure swallowed, adopt/reconcile on the first open of each
 * id, and **only an explicitly recorded delete removes a file**.
 */
export class SongStore {
  private readonly dir: string;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly open = new Map<string, Open>();
  /** One chain per song, so a read racing an append cannot fold the same line twice. */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(opts: SongStoreOptions) {
    this.dir = opts.dir;
    this.now = opts.now;
    this.logger = opts.log ?? silentLogger;
  }

  /** The directory it writes to. */
  get directory(): string {
    return this.dir;
  }

  /** The projection, or `null` when there is no such song (or it was deleted). @throws on a bad id. */
  get(id: string): Promise<Song | null> {
    return this.serialized(id, async () => (await this.opened(id)).state.song);
  }

  /**
   * Every song, newest first. The ids are the basenames of `*.jsonl` and
   * `*.json` files (a legacy record with no log is adopted on the way);
   * subdirectories such as an old `history/` are ignored.
   */
  async list(): Promise<Song[]> {
    await mkdir(this.dir, { recursive: true });
    const ids = new Set<string>();
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const id = entry.name.endsWith(".jsonl") ? entry.name.slice(0, -".jsonl".length) : entry.name.endsWith(".json") ? entry.name.slice(0, -".json".length) : null;
      if (id !== null && isValidDocumentId(id)) ids.add(id);
    }
    const songs: Song[] = [];
    for (const id of ids) {
      const song = await this.get(id);
      if (song) songs.push(song);
    }
    return songs.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /**
   * Append events to a song's log and answer the projection. A new log's first
   * line must be an opening whose song carries this id. Events the fold answers
   * with the same reference are **dropped**, not written — a replay pays for a
   * no-op line and learns nothing — and nothing kept means nothing written. The
   * projection is parsed once before the write, so an event that would leave an
   * invalid song throws with the log untouched. One awaited `appendFile` for
   * all kept lines. `at` defaults to now; adoption passes the record's `createdAt`.
   * @throws on a bad id, a missing or mismatched opening, a deleted song, an invalid projection or a failed write.
   */
  append(id: string, events: readonly SongEvent[], at?: number): Promise<Song> {
    return this.serialized(id, async () => {
      const open = await this.opened(id);
      const song = await this.write(id, open, events, at ?? this.now());
      if (song === null) throw new Error(`song ${id} was deleted`);
      return song;
    });
  }

  /** The whole fold for a song, for the service's undo pointer. Absent ids answer the empty state. */
  state(id: string): Promise<SongLogState> {
    return this.serialized(id, async () => (await this.opened(id)).state);
  }

  /** The two stacks as the app shows them. `{ songId, [], [] }` for an unknown id. */
  history(id: string): Promise<SongHistory> {
    return this.serialized(id, async () => historyOf((await this.opened(id)).state, id));
  }

  /** Every readable line of the song's log, oldest first, straight off the disk. */
  log(id: string): Promise<SongLogEntry[]> {
    return this.serialized(id, async () => (await readJournal(this.logPath(id), SongEventSchema)).entries);
  }

  /**
   * Remove a song; `false` when there was none. `song.deleted` is written
   * first, so a crash between the line and the unlinks finishes the delete on
   * the next open rather than resurrecting the song from its record file.
   */
  delete(id: string): Promise<boolean> {
    return this.serialized(id, async () => {
      const open = await this.opened(id);
      if (open.state.song === null) return false;
      await this.write(id, open, [{ type: "song.deleted" }], this.now());
      await this.removeFiles(id);
      this.open.delete(id);
      return true;
    });
  }

  /** Fold, parse, append, project — in that order — on a song whose chain the caller holds. Null only after a `song.deleted`. */
  private async write(id: string, open: Open, events: readonly SongEvent[], at: number): Promise<Song | null> {
    let { state } = open;
    if (state.deleted) throw new Error(`song ${id} was deleted`);
    if (state.song === null) {
      const first = events[0];
      if (!first || !isOpeningSongEvent(first)) throw new Error(`song ${id} has no log yet; the first event must open it`);
      if (first.song.id !== id) throw new Error(`song ${JSON.stringify(first.song.id)} cannot open the log of ${JSON.stringify(id)}`);
    }

    const kept: SongLogEntry[] = [];
    let seq = open.nextSeq;
    for (const event of events) {
      const entry: SongLogEntry = { seq, at, event };
      const next = applySongEvent(state, entry);
      if (next === state) continue;
      kept.push(entry);
      state = next;
      seq += 1;
    }
    if (kept.length === 0) return open.state.song;

    // A deleting write leaves no song to project; anything else must still be a valid one.
    const song = state.song === null ? null : SongSchema.parse(state.song);
    await mkdir(this.dir, { recursive: true });
    await appendFile(this.logPath(id), kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""), "utf8");
    open.state = state;
    open.nextSeq = seq;
    if (song !== null) await this.project(id, song);
    return song;
  }

  /** Write the record file. Logged and swallowed: the log already has the truth and the next open rewrites it. */
  private async project(id: string, song: Song): Promise<void> {
    try {
      await Bun.write(this.recordPath(id), `${JSON.stringify(song, null, 2)}\n`);
    } catch (err) {
      this.logger.error(`song ${id}: written to the log but its record file could not be saved`, err);
    }
  }

  /**
   * Replay the log on the first touch of an id, then reconcile the record file
   * against it. The comparison **is** the already-adopted test, so it runs on
   * every open and there is no marker file. Log readable and live: rewrite a
   * record that differs or is missing. Log ending in `song.deleted`: remove the
   * record, then the log. No log: a record that parses is **adopted** as
   * `song.adopted` at its own `createdAt`; one that does not is logged and left
   * alone — adopt nothing, delete nothing. Neither: absent.
   */
  private async opened(id: string): Promise<Open> {
    const cached = this.open.get(id);
    if (cached) return cached;
    const path = this.logPath(id);
    const hasLog = await Bun.file(path).exists();
    const read = await readJournal(path, SongEventSchema);
    if (read.skipped > 0) this.logger.warn(`song ${id}: skipped ${read.skipped} unreadable log line(s)`);
    if (read.truncated) {
      // Terminate the torn line before anything appends past it, or the next line would glue onto the wreckage.
      this.logger.warn(`song ${id}: the log ends mid-line; the last event was lost`);
      await appendFile(path, "\n", "utf8");
    }

    let state = emptySongLog();
    let dropped = 0;
    for (const entry of read.entries) {
      const next = applySongEvent(state, entry);
      if (next === state && isPlanSongEvent(entry.event)) dropped += 1;
      state = next;
    }
    if (dropped > 0) this.logger.warn(`song ${id}: ${dropped} plan event(s) in the log changed nothing on replay`);

    const open: Open = { state, nextSeq: read.lastSeq + 1 };
    this.open.set(id, open);

    if (state.deleted) {
      // The delete was recorded but the files outlived it: finish it now.
      await this.removeFiles(id);
      this.open.delete(id);
      const absent: Open = { state: emptySongLog(), nextSeq: 1 };
      this.open.set(id, absent);
      return absent;
    }
    if (state.song !== null) {
      const record = await this.readRecord(id);
      if (record.status !== "ok" || !sameDocument(record.song, state.song)) {
        await this.project(id, state.song);
        this.logger.info(`song ${id}: rewrote the record file from the log`);
      }
      return open;
    }
    if (hasLog) return open;

    const record = await this.readRecord(id);
    if (record.status === "missing") return open;
    if (record.status !== "ok") {
      this.logger.error(`song ${id}: record file could not be read and was not adopted; nothing was deleted`);
      return open;
    }
    try {
      await this.write(id, open, [{ type: "song.adopted", song: record.song, step: newId("step") }], record.song.createdAt);
      this.logger.info(`song ${id}: adopted the record file into a new log`);
    } catch (err) {
      this.logger.error(`song ${id} could not be adopted`, err);
    }
    return open;
  }

  private async readRecord(id: string): Promise<{ status: "ok"; song: Song } | { status: "missing" } | { status: "unreadable" }> {
    const file = Bun.file(this.recordPath(id));
    if (!(await file.exists())) return { status: "missing" };
    let raw: unknown;
    try {
      raw = await file.json();
    } catch {
      return { status: "unreadable" };
    }
    const parsed = SongSchema.safeParse(raw);
    return parsed.success ? { status: "ok", song: parsed.data } : { status: "unreadable" };
  }

  /** Record first, then the log: a crash in between leaves a log that still says deleted. */
  private async removeFiles(id: string): Promise<void> {
    for (const path of [this.recordPath(id), this.logPath(id)]) {
      try {
        await unlink(path);
      } catch (err) {
        if (!isNotFound(err)) this.logger.warn(`song ${id}: could not remove ${path}`, err);
      }
    }
  }

  /** `async` so a bad id rejects rather than throws; the chain is still registered synchronously. */
  private async serialized<T>(id: string, fn: () => Promise<T>): Promise<T> {
    assertValidDocumentId(id, "song");
    const before = this.chains.get(id) ?? Promise.resolve();
    const run = before.then(fn, fn);
    const settled = run.then(
      () => {},
      () => {},
    );
    this.chains.set(id, settled);
    void settled.then(() => {
      if (this.chains.get(id) === settled) this.chains.delete(id);
    });
    return run;
  }

  private logPath(id: string): string {
    return join(this.dir, `${id}.jsonl`);
  }

  private recordPath(id: string): string {
    return join(this.dir, `${id}.json`);
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}
