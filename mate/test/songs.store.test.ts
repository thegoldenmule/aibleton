import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Song, SongLogEntry } from "@aibleton/protocol";
import { SongStore, isValidSongId } from "../src/core/songs.ts";
import { fixtureSong, openSong } from "./helpers/song.ts";

let dir: string;
let store: SongStore;
let now = 1_000;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mate-songs-"));
  now = 1_000;
  store = new SongStore({ dir, now: () => now });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The log file's lines, parsed loosely: what is on disk, not what the fold made of it. */
async function lines(id: string): Promise<SongLogEntry[]> {
  const raw = await Bun.file(join(dir, `${id}.jsonl`)).text();
  const out: SongLogEntry[] = [];
  for (const line of raw.split("\n").filter((l) => l.length > 0)) {
    try {
      out.push(JSON.parse(line) as SongLogEntry);
    } catch {
      // A torn line: on disk, not an entry.
    }
  }
  return out;
}

const rest = (partId: string, occurrence: number, step: string) => ({ type: "placement.set" as const, partId, occurrence, plays: false, step });

describe("isValidSongId", () => {
  test.each(["song_1", "A-b_9", "x".repeat(64)])("accepts %p", (id) => {
    expect(isValidSongId(id)).toBe(true);
  });

  test.each(["", "..", "../evil", "a/b", "/etc/passwd", "a.json", "x".repeat(65)])("rejects %p", (id) => {
    expect(isValidSongId(id)).toBe(false);
  });
});

describe("SongStore", () => {
  test("an opening append writes the log and the record, and get answers the projection", async () => {
    const song = await fixtureSong({ id: "s1" });
    expect(await openSong(store, song)).toEqual(song);
    expect(await store.get("s1")).toEqual(song);
    expect((await readdir(dir)).sort()).toEqual(["s1.json", "s1.jsonl"]);
    expect(await Bun.file(join(dir, "s1.json")).json()).toEqual(song);
    const log = await lines("s1");
    expect(log.map((e) => [e.seq, e.at, e.event.type])).toEqual([[1, 1_000, "song.composed"]]);
    expect(await store.log("s1")).toEqual(log);
  });

  test("the first line must be an opening whose song carries the id; a deleted song takes nothing", async () => {
    const song = await fixtureSong({ id: "s1" });
    await expect(store.append("s1", [rest("bass-p", 1, "st1")])).rejects.toThrow(/first event must open/);
    await expect(store.append("s1", [{ type: "song.composed", song: { ...song, id: "other" }, step: "st0" }])).rejects.toThrow(/cannot open/);
    expect(existsSync(join(dir, "s1.jsonl"))).toBe(false);
    await openSong(store, song);
    expect(await store.delete("s1")).toBe(true);
    await expect(store.append("s1", [rest("bass-p", 1, "st1")])).rejects.toThrow();
  });

  test("a no-op appends nothing, and only the lines that changed something are written", async () => {
    const song = await fixtureSong({ id: "s1" });
    await openSong(store, song);
    // Already plays there: nothing to record.
    const same = await store.append("s1", [{ type: "placement.set", partId: "drums-kit", occurrence: 0, plays: true, step: "st1" }]);
    expect(same).toEqual(song);
    expect(await lines("s1")).toHaveLength(1);
    // A batch with one dead line in the middle: seq stays dense.
    const rested = await store.append("s1", [rest("bass-p", 1, "st2"), { type: "placement.set", partId: "nope", occurrence: 0, plays: false, step: "st2" }, rest("bass-p", 3, "st2")]);
    expect(rested.plan.placements.filter((p) => p.partId === "bass-p").map((p) => p.occurrence)).toEqual([0, 2]);
    expect((await lines("s1")).map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(await Bun.file(join(dir, "s1.json")).json()).toEqual(rested);
    expect(await store.history("s1")).toEqual({ songId: "s1", undo: [{ at: 1_000, label: "rested bass-p in 2" }], redo: [] });
  });

  test("list is newest-first across a logged song, an adopted record and a log with no record", async () => {
    await openSong(store, await fixtureSong({ id: "one", createdAt: 1 }));
    await Bun.write(join(dir, "three.json"), JSON.stringify(await fixtureSong({ id: "three", createdAt: 3 })));
    await openSong(store, await fixtureSong({ id: "two", createdAt: 2 }));
    await rm(join(dir, "two.json"));
    // Subdirectories — the old `history/` — are not songs.
    await mkdir(join(dir, "history"));
    await Bun.write(join(dir, "history", "one.jsonl"), "{}\n");
    // A fresh store, so every id is opened — and reconciled — for the first time by the list.
    store = new SongStore({ dir, now: () => now });
    expect((await store.list()).map((s) => s.id)).toEqual(["three", "two", "one"]);
    // Listing repaired what it found: a record for `two`, a log for `three`.
    expect((await readdir(dir)).sort()).toEqual(["history", "one.json", "one.jsonl", "three.json", "three.jsonl", "two.json", "two.jsonl"]);
  });

  test("a legacy record with no log is adopted once, at its own createdAt, and get answers the same song", async () => {
    const song = await fixtureSong({ id: "old", createdAt: 42 });
    await Bun.write(join(dir, "old.json"), JSON.stringify(song));
    expect(await store.get("old")).toEqual(song);
    const log = await lines("old");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ seq: 1, at: 42, event: { type: "song.adopted", song } });
    expect(typeof (log[0]!.event as { step: string }).step).toBe("string");
    // A second open finds the log and adopts nothing more.
    const again = new SongStore({ dir, now: () => now });
    expect(await again.get("old")).toEqual(song);
    expect(await lines("old")).toHaveLength(1);
  });

  test("a legacy record seeds the bookkeeping: Live names, retired tracks and files on disk survive adoption", async () => {
    const song = await fixtureSong({ id: "old" });
    const slot = song.plan.slots[0]!;
    const arranged: Song = {
      ...song,
      plan: {
        ...song.plan,
        tracks: song.plan.tracks.map((t) => (t.partId === "bass-p" ? { ...t, liveName: "p bass [mate]" } : t)),
        retiredTracks: ["old keys [mate]"],
        slots: song.plan.slots.map((s) => (s.id === slot.id ? { ...s, pickedUuid: "u1", candidates: [], resolved: { soundUuid: "u1", fileName: "a.wav", localPath: "/dl/a.wav" } } : s)),
      },
    };
    await Bun.write(join(dir, "old.json"), JSON.stringify(arranged));
    const loaded = (await store.get("old"))!;
    expect(loaded.plan.tracks.find((t) => t.partId === "bass-p")?.liveName).toBe("p bass [mate]");
    expect(loaded.plan.retiredTracks).toEqual(["old keys [mate]"]);
    expect(loaded.plan.slots.find((s) => s.id === slot.id)?.resolved).toEqual({ soundUuid: "u1", fileName: "a.wav", localPath: "/dl/a.wav" });
  });

  test("songs saved before Splice candidates existed still load", async () => {
    const song = await fixtureSong({ id: "old" });
    const legacy = { ...song, plan: { ...song.plan, slots: song.plan.slots.map(({ candidates: _c, pickedUuid: _p, ...rest }) => rest) } };
    await Bun.write(join(dir, "old.json"), JSON.stringify(legacy));
    const loaded = await store.get("old");
    expect(loaded).not.toBeNull();
    for (const slot of loaded!.plan.slots) {
      expect(slot.candidates).toEqual([]);
      expect(slot.pickedUuid).toBeNull();
    }
    expect((await store.list()).map((s) => s.id)).toContain("old");
  });

  test("a corrupt or schema-invalid record is neither adopted nor deleted", async () => {
    await Bun.write(join(dir, "bad.json"), "{nope");
    const song = await fixtureSong({ id: "invalid" });
    const broken = { ...song, plan: { ...song.plan, placements: [{ ...song.plan.placements[0]!, repeats: 99 }] } };
    await Bun.write(join(dir, "invalid.json"), JSON.stringify(broken));
    expect(await store.get("bad")).toBeNull();
    expect(await store.get("invalid")).toBeNull();
    expect(await store.list()).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual(["bad.json", "invalid.json"]);
  });

  test("a record that differs from the log is rewritten from the log: the log is the truth", async () => {
    const song = await fixtureSong({ id: "s1" });
    await openSong(store, song);
    await Bun.write(join(dir, "s1.json"), JSON.stringify({ ...song, name: "hand edited" }));
    const again = new SongStore({ dir, now: () => now });
    expect((await again.get("s1"))?.name).toBe(song.name);
    expect(((await Bun.file(join(dir, "s1.json")).json()) as Song).name).toBe(song.name);
    expect(await lines("s1")).toHaveLength(1);
    // A missing record is written back too.
    await rm(join(dir, "s1.json"));
    expect((await new SongStore({ dir, now: () => now }).get("s1"))?.id).toBe("s1");
    expect(existsSync(join(dir, "s1.json"))).toBe(true);
  });

  test("delete answers true then false, records the delete before the files go, and a log ending deleted finishes an interrupted one", async () => {
    const song = await fixtureSong({ id: "s1" });
    await openSong(store, song);
    expect(await store.delete("s1")).toBe(true);
    expect(await store.delete("s1")).toBe(false);
    expect(await store.get("s1")).toBeNull();
    expect(await readdir(dir)).toEqual([]);
    expect(await store.history("s1")).toEqual({ songId: "s1", undo: [], redo: [] });

    // As a crash between the line and the unlinks would leave it.
    const composed: SongLogEntry = { seq: 1, at: 1, event: { type: "song.composed", song, step: "st0" } };
    const deleted: SongLogEntry = { seq: 2, at: 2, event: { type: "song.deleted" } };
    await Bun.write(join(dir, "s1.jsonl"), `${JSON.stringify(composed)}\n${JSON.stringify(deleted)}\n`);
    await Bun.write(join(dir, "s1.json"), JSON.stringify(song));
    const again = new SongStore({ dir, now: () => now });
    expect(await again.get("s1")).toBeNull();
    expect(await readdir(dir)).toEqual([]);
    expect(await again.list()).toEqual([]);
  });

  test("a torn last line is dropped and terminated, so the next append lands on its own line", async () => {
    const song = await fixtureSong({ id: "s1" });
    const composed: SongLogEntry = { seq: 1, at: 1, event: { type: "song.composed", song, step: "st0" } };
    await Bun.write(join(dir, "s1.jsonl"), `${JSON.stringify(composed)}\n{"seq":2,"at":3,"event":{"type":"placement.se`);
    expect(await store.get("s1")).toEqual(song);
    expect((await Bun.file(join(dir, "s1.jsonl")).text()).endsWith("\n")).toBe(true);
    await store.append("s1", [rest("bass-p", 1, "st1")]);
    const log = await lines("s1");
    expect(log.map((e) => e.seq)).toEqual([1, 2]);
    expect(log[1]!.event.type).toBe("placement.set");
    // The wreckage is one skipped line of its own now, and everything after it reads.
    expect((await Bun.file(join(dir, "s1.jsonl")).text()).split("\n").filter((l) => l.length > 0)).toHaveLength(3);
    expect((await new SongStore({ dir, now: () => now }).get("s1"))?.plan.placements).toHaveLength(song.plan.placements.length - 1);
  });

  test("seq continues after a reopen, and the reopened fold equals the one that wrote the lines", async () => {
    const song = await fixtureSong({ id: "s1" });
    await openSong(store, song);
    await store.append("s1", [rest("bass-p", 1, "st1")]);
    await store.append("s1", [{ type: "track.arranged", partId: "drums-kit", liveName: "kit [mate]" }]);
    const before = await store.state("s1");

    const again = new SongStore({ dir, now: () => now });
    expect(await again.state("s1")).toEqual(before);
    now = 2_000;
    const undone = await again.append("s1", [{ type: "song.reverted", toSeq: before.floorSeq }]);
    expect(undone.plan.placements).toEqual(song.plan.placements);
    expect(undone.plan.tracks[0]?.liveName).toBe("kit [mate]");
    expect((await lines("s1")).map((e) => [e.seq, e.at])).toEqual([
      [1, 1_000],
      [2, 1_000],
      [3, 1_000],
      [4, 2_000],
    ]);
    expect(await again.history("s1")).toEqual({ songId: "s1", undo: [], redo: [{ at: 1_000, label: "rested bass-p in 2" }] });
  });

  test("an append that would leave an invalid song throws with nothing written", async () => {
    const song = await fixtureSong({ id: "s1" });
    await expect(store.append("s1", [{ type: "song.composed", song: { ...song, plan: { ...song.plan, tracks: [] } }, step: "st0" }])).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  test("traversal ids never touch the filesystem", async () => {
    const song = await fixtureSong({ id: "../evil" });
    await expect(openSong(store, song)).rejects.toThrow();
    await expect(store.get("../evil")).rejects.toThrow();
    await expect(store.history("../evil")).rejects.toThrow();
    await expect(store.delete("../evil")).rejects.toThrow();
    expect(existsSync(join(dir, "..", "evil.json"))).toBe(false);
    expect(existsSync(join(dir, "..", "evil.jsonl"))).toBe(false);
  });
});
