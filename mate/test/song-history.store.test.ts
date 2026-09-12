import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Song } from "@aibleton/protocol";
import { SongHistoryStore, applySongHistoryEvent, emptyStacks } from "../src/core/song-history.ts";
import type { Logger } from "../src/log.ts";
import { setPlacement } from "../src/songwriting/edit.ts";
import { fixtureSong } from "./helpers/song.ts";

let dir: string;
let warnings: string[];
const log: Logger = {
  debug() {},
  info() {},
  warn: (m) => void warnings.push(m),
  error: (m) => void warnings.push(m),
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mate-song-history-"));
  warnings = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const open = (depth?: number) => new SongHistoryStore({ dir, log, ...(depth !== undefined ? { depth } : {}) });
const lines = async (id: string) => (await readFile(join(dir, `${id}.jsonl`), "utf8")).split("\n").filter(Boolean);

/** A run of distinct songs: the fixture with the bass rested in one more occurrence each time. */
async function songs(n: number): Promise<Song[]> {
  const base = await fixtureSong({ id: "s1" });
  const out: Song[] = [base];
  for (let i = 0; i < n - 1; i++) out.push(setPlacement(out[i]!, "bass-p", i % 4, i % 2 === 1));
  return out;
}

describe("applySongHistoryEvent", () => {
  test("push clears redo, undo moves a step across carrying the current song, redo moves it back", async () => {
    const [a, b, c] = await songs(3);
    let s = emptyStacks();
    s = applySongHistoryEvent(s, { seq: 1, at: 10, event: { type: "pushed", label: "one", before: a! } });
    s = applySongHistoryEvent(s, { seq: 2, at: 20, event: { type: "pushed", label: "two", before: b! } });
    expect(s.undo.map((e) => e.label)).toEqual(["one", "two"]);

    s = applySongHistoryEvent(s, { seq: 3, at: 30, event: { type: "undone", current: c! } });
    expect(s.undo.map((e) => e.label)).toEqual(["one"]);
    expect(s.redo).toEqual([{ at: 30, label: "two", song: c! }]);

    s = applySongHistoryEvent(s, { seq: 4, at: 40, event: { type: "redone", current: b! } });
    expect(s.undo).toEqual([
      { at: 10, label: "one", song: a! },
      { at: 40, label: "two", song: b! },
    ]);
    expect(s.redo).toEqual([]);

    // A new step after an undo forgets the redo side.
    s = applySongHistoryEvent(s, { seq: 5, at: 50, event: { type: "undone", current: c! } });
    s = applySongHistoryEvent(s, { seq: 6, at: 60, event: { type: "pushed", label: "three", before: c! } });
    expect(s.redo).toEqual([]);
    expect(s.undo.map((e) => e.label)).toEqual(["one", "three"]);
  });

  test("an undo or redo of an empty stack is a no-op, and the depth trims the oldest first", async () => {
    const [a, b, c] = await songs(3);
    const empty = emptyStacks();
    expect(applySongHistoryEvent(empty, { seq: 1, at: 1, event: { type: "undone", current: a! } })).toBe(empty);
    expect(applySongHistoryEvent(empty, { seq: 1, at: 1, event: { type: "redone", current: a! } })).toBe(empty);

    let s = emptyStacks();
    for (const [i, song] of [a!, b!, c!].entries()) s = applySongHistoryEvent(s, { seq: i, at: i, event: { type: "pushed", label: `l${i}`, before: song } }, 2);
    expect(s.undo.map((e) => e.label)).toEqual(["l1", "l2"]);
  });
});

describe("SongHistoryStore", () => {
  test("push, undo and redo round-trip, and a fresh store over the same directory reads the same stacks back", async () => {
    const [a, b, c] = await songs(3);
    const store = open();
    await store.push("s1", "resting bass-p in 1", a!, 10);
    await store.push("s1", "resting bass-p in 2", b!, 20);
    expect(await store.history("s1")).toEqual({
      songId: "s1",
      undo: [
        { at: 10, label: "resting bass-p in 1" },
        { at: 20, label: "resting bass-p in 2" },
      ],
      redo: [],
    });

    const undone = await store.undo("s1", c!, 30);
    expect(undone).toEqual({ at: 20, label: "resting bass-p in 2", song: b! });
    expect((await store.load("s1")).redo).toEqual([{ at: 30, label: "resting bass-p in 2", song: c! }]);

    const redone = await store.redo("s1", b!, 40);
    expect(redone).toEqual({ at: 30, label: "resting bass-p in 2", song: c! });
    expect(await store.undo("s1", c!, 50)).toEqual({ at: 40, label: "resting bass-p in 2", song: b! });

    // Restart: the same directory, a new instance, the same stacks.
    const again = open();
    expect(await again.load("s1")).toEqual(await store.load("s1"));
    expect(await again.undo("s1", c!, 60)).toEqual({ at: 10, label: "resting bass-p in 1", song: a! });
    expect(await again.undo("s1", c!, 70)).toBeNull();
    expect(await again.redo("s1", a!, 80)).not.toBeNull();
    expect(warnings).toEqual([]);
  });

  test("keeps `depth` steps, oldest dropped, and a file deeper than its fold is compacted on open", async () => {
    const all = await songs(6);
    const store = open(4);
    for (const [i, song] of all.entries()) await store.push("s1", `step ${i}`, song, i);
    expect((await store.load("s1")).undo.map((s) => s.label)).toEqual(["step 2", "step 3", "step 4", "step 5"]);
    expect(await lines("s1")).toHaveLength(6);

    const again = open(4);
    expect((await again.load("s1")).undo.map((s) => s.label)).toEqual(["step 2", "step 3", "step 4", "step 5"]);
    const compacted = await lines("s1");
    expect(compacted).toHaveLength(1);
    expect(JSON.parse(compacted[0]!).event.type).toBe("compacted");
    // And it still appends after: the compaction is a rewrite, not a reset.
    await again.push("s1", "step 6", all[0]!, 6);
    expect(await lines("s1")).toHaveLength(2);
    expect((await open(4).load("s1")).undo.map((s) => s.label)).toEqual(["step 3", "step 4", "step 5", "step 6"]);
  });

  test("compacts on append once the file has grown past four depths of lines", async () => {
    const [a, b] = await songs(2);
    const store = open(2);
    // 2 pushes, then undo/redo pairs: the fold never exceeds two steps while the file keeps growing.
    await store.push("s1", "one", a!, 1);
    await store.push("s1", "two", b!, 2);
    for (let i = 0; i < 3; i++) {
      await store.undo("s1", a!, 10 + i);
      await store.redo("s1", b!, 20 + i);
    }
    expect(await lines("s1")).toHaveLength(8);
    await store.undo("s1", a!, 30);
    const after = await lines("s1");
    expect(after).toHaveLength(1);
    expect(JSON.parse(after[0]!).event.type).toBe("compacted");
    expect((await open(2).load("s1")).undo.map((s) => s.label)).toEqual(["one"]);
    expect((await open(2).load("s1")).redo.map((s) => s.label)).toEqual(["two"]);
  });

  test("a corrupt line is skipped with a warning and the rest of the file still folds", async () => {
    const [a, b] = await songs(2);
    const store = open();
    await store.push("s1", "one", a!, 1);
    await appendFile(join(dir, "s1.jsonl"), "{not json\n");
    await appendFile(join(dir, "s1.jsonl"), `${JSON.stringify({ seq: 3, at: 3, event: { type: "pushed", label: "two", before: b } })}\n`);

    const again = open();
    expect((await again.load("s1")).undo.map((s) => s.label)).toEqual(["one", "two"]);
    expect(warnings.some((w) => /1 unreadable line/.test(w))).toBe(true);
  });

  test("a write that fails is logged and the in-memory stack moves anyway", async () => {
    const [a] = await songs(1);
    // The directory is a file, so nothing under it can be created.
    await writeFile(join(dir, "blocked"), "");
    const store = new SongHistoryStore({ dir: join(dir, "blocked"), log });
    await store.push("s1", "one", a!, 1);
    expect((await store.load("s1")).undo.map((s) => s.label)).toEqual(["one"]);
    expect(warnings.some((w) => /could not write the history/.test(w))).toBe(true);
  });

  test("drop removes the file and forgets the stacks", async () => {
    const [a] = await songs(1);
    const store = open();
    await store.push("s1", "one", a!, 1);
    await store.drop("s1");
    expect(await store.load("s1")).toEqual(emptyStacks());
    await expect(lines("s1")).rejects.toThrow();
    // Dropping what was never there is fine too.
    await store.drop("s2");
    expect(warnings).toEqual([]);
  });

  test("a bad id never becomes a path", async () => {
    const store = open();
    await expect(store.load("../x")).rejects.toThrow(/invalid song id/);
  });
});
