import { appendFile, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { SongSchema, type LogEntry, type Song, type SongHistory } from "@aibleton/protocol";
import type { Logger } from "../log.ts";
import { assertValidDocumentId } from "./ids.ts";
import { readJournal } from "./journal.ts";

/** How many steps back a song keeps. Whole snapshots, ~57 KB each, so the depth is the budget. */
export const SONG_HISTORY_DEPTH = 20;

/** One step on a stack: when it was taken, what it was called, and the whole song to restore. */
export interface SongHistoryStep {
  at: number;
  label: string;
  song: Song;
}

/** Both stacks, oldest first: the last entry of each is the next one off. */
export interface SongHistoryStacks {
  undo: SongHistoryStep[];
  redo: SongHistoryStep[];
}

const StepSchema = z.object({ at: z.number(), label: z.string().min(1), song: SongSchema });

/**
 * One line of `<songsDir>/history/<id>.jsonl`. `pushed` records a step and
 * clears the redo stack; `undone`/`redone` move one step across, carrying the
 * song that was current so the other direction has something to restore;
 * `compacted` is the whole fold in one line, written when the file has grown
 * past what it describes.
 */
export const SongHistoryEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pushed"), label: z.string().min(1), before: SongSchema }),
  z.object({ type: z.literal("undone"), current: SongSchema }),
  z.object({ type: z.literal("redone"), current: SongSchema }),
  z.object({ type: z.literal("cleared") }),
  z.object({ type: z.literal("compacted"), undo: z.array(StepSchema), redo: z.array(StepSchema) }),
]);
export type SongHistoryEvent = z.infer<typeof SongHistoryEventSchema>;

export function emptyStacks(): SongHistoryStacks {
  return { undo: [], redo: [] };
}

/** The pure fold of one line into the stacks. Never mutates its input. */
export function applySongHistoryEvent(stacks: SongHistoryStacks, entry: LogEntry<SongHistoryEvent>, depth = SONG_HISTORY_DEPTH): SongHistoryStacks {
  const { event, at } = entry;
  switch (event.type) {
    case "pushed":
      return { undo: [...stacks.undo, { at, label: event.label, song: event.before }].slice(-depth), redo: [] };
    case "undone": {
      const top = stacks.undo.at(-1);
      if (!top) return stacks;
      return { undo: stacks.undo.slice(0, -1), redo: [...stacks.redo, { at, label: top.label, song: event.current }].slice(-depth) };
    }
    case "redone": {
      const top = stacks.redo.at(-1);
      if (!top) return stacks;
      return { undo: [...stacks.undo, { at, label: top.label, song: event.current }].slice(-depth), redo: stacks.redo.slice(0, -1) };
    }
    case "cleared":
      return emptyStacks();
    case "compacted":
      return { undo: event.undo.slice(-depth), redo: event.redo.slice(-depth) };
    default: {
      const never: never = event;
      return never;
    }
  }
}

interface Open {
  stacks: SongHistoryStacks;
  /** The `seq` the next line takes. */
  seq: number;
  /** Lines appended since the file was opened or last compacted. */
  sinceOpen: number;
}

export interface SongHistoryStoreOptions {
  /** Directory holding one `<id>.jsonl` per song. Created lazily. */
  dir: string;
  depth?: number;
  log: Logger;
}

/**
 * A song's undo stack, one bounded JSONL file per song. The fold is the truth
 * in memory; the file is how it survives a restart. Appends are awaited, but a
 * failed write is logged and the stacks move anyway — undo must keep working
 * on a full disk the same way the session journal keeps narrating on one.
 * Compacted to one `compacted` line on open when the file is deeper than the
 * fold, and on append once it has grown past four depths of lines.
 */
export class SongHistoryStore {
  private readonly dir: string;
  private readonly depth: number;
  private readonly log: Logger;
  private readonly open = new Map<string, Open>();
  /** One chain per song, so a load racing a push cannot fold the same line twice. */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(opts: SongHistoryStoreOptions) {
    this.dir = opts.dir;
    this.depth = opts.depth ?? SONG_HISTORY_DEPTH;
    this.log = opts.log;
  }

  /** Both stacks, read from disk the first time and kept in memory after. */
  load(id: string): Promise<SongHistoryStacks> {
    return this.serialized(id, async () => (await this.opened(id)).stacks);
  }

  /** The app's picture of the stacks: labels and times, no songs. */
  summary(id: string, stacks: SongHistoryStacks): SongHistory {
    return {
      songId: id,
      undo: stacks.undo.map(({ at, label }) => ({ at, label })),
      redo: stacks.redo.map(({ at, label }) => ({ at, label })),
    };
  }

  async history(id: string): Promise<SongHistory> {
    return this.summary(id, await this.load(id));
  }

  /** Record a step: `before` is what undo will restore. Clears redo. */
  push(id: string, label: string, before: Song, at: number): Promise<void> {
    return this.serialized(id, async () => {
      await this.append(id, { type: "pushed", label, before }, at);
    });
  }

  /** Take the top step off undo and put `current` on redo. The step's `song` is what to restore; null when empty. */
  undo(id: string, current: Song, at: number): Promise<SongHistoryStep | null> {
    return this.serialized(id, async () => {
      const top = (await this.opened(id)).stacks.undo.at(-1) ?? null;
      if (top) await this.append(id, { type: "undone", current }, at);
      return top;
    });
  }

  /** The mirror of `undo`. */
  redo(id: string, current: Song, at: number): Promise<SongHistoryStep | null> {
    return this.serialized(id, async () => {
      const top = (await this.opened(id)).stacks.redo.at(-1) ?? null;
      if (top) await this.append(id, { type: "redone", current }, at);
      return top;
    });
  }

  /** Forget a song's history entirely: what a deleted song leaves behind. */
  drop(id: string): Promise<void> {
    return this.serialized(id, async () => {
      this.open.delete(id);
      try {
        await unlink(this.pathFor(id));
      } catch (err) {
        if (!isNotFound(err)) this.log.warn(`could not remove the history of song ${id}`, err);
      }
    });
  }

  private async opened(id: string): Promise<Open> {
    const cached = this.open.get(id);
    if (cached) return cached;
    const read = await readJournal(this.pathFor(id), SongHistoryEventSchema);
    if (read.skipped > 0 || read.truncated) {
      this.log.warn(`history of song ${id}: ${read.skipped} unreadable line(s) skipped${read.truncated ? ", torn last line dropped" : ""}`);
    }
    let stacks = emptyStacks();
    for (const entry of read.entries) stacks = applySongHistoryEvent(stacks, entry, this.depth);
    const open: Open = { stacks, seq: read.lastSeq + 1, sinceOpen: 0 };
    this.open.set(id, open);
    // Deeper than the fold: steps that fell off the bottom, or undo/redo pairs that cancelled out.
    if (read.entries.length > stacks.undo.length + stacks.redo.length) await this.compact(id, open);
    return open;
  }

  private async append(id: string, event: SongHistoryEvent, at: number): Promise<void> {
    const open = await this.opened(id);
    const entry: LogEntry<SongHistoryEvent> = { seq: open.seq, at, event };
    open.stacks = applySongHistoryEvent(open.stacks, entry, this.depth);
    open.seq += 1;
    open.sinceOpen += 1;
    if (open.sinceOpen > 4 * this.depth) {
      await this.compact(id, open);
      return;
    }
    try {
      await mkdir(this.dir, { recursive: true });
      await appendFile(this.pathFor(id), `${JSON.stringify(entry)}\n`, "utf8");
    } catch (err) {
      this.log.warn(`could not write the history of song ${id}; undo keeps working until mate restarts`, err);
    }
  }

  /** Rewrite the file as one line holding the whole fold. tmp + rename, so a crash leaves the old file, never half of a new one. */
  private async compact(id: string, open: Open): Promise<void> {
    const entry: LogEntry<SongHistoryEvent> = {
      seq: open.seq,
      at: Math.max(0, ...open.stacks.undo.map((s) => s.at), ...open.stacks.redo.map((s) => s.at)),
      event: { type: "compacted", undo: open.stacks.undo, redo: open.stacks.redo },
    };
    open.seq += 1;
    open.sinceOpen = 0;
    const path = this.pathFor(id);
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(`${path}.tmp`, `${JSON.stringify(entry)}\n`, "utf8");
      await rename(`${path}.tmp`, path);
    } catch (err) {
      this.log.warn(`could not compact the history of song ${id}`, err);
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

  private pathFor(id: string): string {
    return join(this.dir, `${id}.jsonl`);
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}
