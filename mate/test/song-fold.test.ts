import { describe, expect, test } from "bun:test";
import {
  SongSchema,
  applySongEvent,
  emptySongLog,
  foldSongLog,
  historyOf,
  labelFor,
  redoTarget,
  slotDownloaded,
  undoTarget,
  type PlanSongEvent,
  type Song,
  type SongEvent,
  type SongLogEntry,
  type SongLogState,
} from "@aibleton/protocol";
import { silentLogger } from "../src/log.ts";
import { FixtureSpliceAdapter } from "../src/ports/splice/stub.ts";
import { resolveSong } from "../src/songwriting/resolve.ts";
import { fixtureSong } from "./helpers/song.ts";

/** The fixture song with every slot searched, so picks and candidates are real. */
async function resolved(song?: Song): Promise<Song> {
  const base = song ?? (await fixtureSong());
  return (await resolveSong(base, { splice: new FixtureSpliceAdapter(), log: silentLogger, signal: new AbortController().signal })).song;
}

/** A log under construction: `push` folds one line and remembers it, so `foldSongLog` can be compared against the incremental fold. */
class Log {
  state: SongLogState = emptySongLog();
  readonly entries: SongLogEntry[] = [];
  private seq = 0;
  constructor(private readonly at = 1_000) {}

  /** Fold one event; answers the new state (the same reference when the line changed nothing). */
  push(event: SongEvent, at = this.at): SongLogState {
    const entry: SongLogEntry = { seq: ++this.seq, at, event };
    const next = applySongEvent(this.state, entry);
    // Every projection along the way is a valid song (or null).
    if (next.song !== null) expect(SongSchema.safeParse(next.song).success).toBe(true);
    this.entries.push(entry);
    this.state = next;
    return next;
  }
  get lastSeq(): number {
    return this.seq;
  }
  song(): Song {
    return this.state.song!;
  }
}

const composed = (song: Song, step = "st0"): SongEvent => ({ type: "song.composed", song, step });
const searched = (song: Song, slotId: string, step: string): PlanSongEvent => {
  const slot = song.plan.slots.find((s) => s.id === slotId)!;
  return { type: "slot.resolved", slotId, candidates: slot.candidates, pickedUuid: slot.pickedUuid, step };
};
const labels = (state: SongLogState) => ({ undo: state.live.map((s) => s.label), redo: state.redo.map((s) => s.label) });

/** Opens a log with the unresolved fixture and searches every slot under the opening's step, as compose does. */
async function openedAndSearched(): Promise<{ log: Log; opening: Song; found: Song }> {
  const opening = await fixtureSong();
  const found = await resolved(opening);
  const log = new Log();
  log.push(composed(opening));
  for (const slot of found.plan.slots) log.push(searched(found, slot.id, "st0"));
  return { log, opening, found };
}

describe("opening", () => {
  test("seeds the plan and the bookkeeping from the song, and the projection is the song again", async () => {
    const song = await resolved();
    const arranged: Song = {
      ...song,
      plan: {
        ...song.plan,
        tracks: song.plan.tracks.map((t) => (t.partId === "bass-p" ? { ...t, liveName: "p bass [mate]" } : t)),
        retiredTracks: ["old keys [mate]"],
        slots: song.plan.slots.map((s, i) => (i === 0 ? { ...s, resolved: { soundUuid: s.pickedUuid!, fileName: "a.wav", localPath: "/dl/a.wav" } } : s)),
      },
    };
    for (const type of ["song.composed", "song.adopted"] as const) {
      const state = applySongEvent(emptySongLog(), { seq: 1, at: 5, event: { type, song: arranged, step: "st0" } });
      // The projection is the song again, except that the file is on every slot picking that sound, not only the one that carried it.
      const onDisk = arranged.plan.slots[0]!.pickedUuid!;
      expect(state.song).toEqual({
        ...arranged,
        plan: { ...arranged.plan, slots: arranged.plan.slots.map((s) => (s.pickedUuid === onDisk ? { ...s, resolved: { soundUuid: onDisk, fileName: "a.wav", localPath: "/dl/a.wav" } } : s)) },
      });
      expect(state.plan!.plan.tracks.every((t) => t.liveName === null)).toBe(true);
      expect(state.plan!.plan.retiredTracks).toEqual([]);
      expect(state.plan!.plan.slots.every((s) => s.resolved === null)).toBe(true);
      expect(state.arranged).toEqual({ "bass-p": "p bass [mate]" });
      expect(state.orphans).toEqual(["old keys [mate]"]);
      expect(Object.keys(state.downloads)).toEqual([arranged.plan.slots[0]!.pickedUuid!]);
      expect([state.floorStep, state.floorSeq, state.lastSeq]).toEqual(["st0", 1, 1]);
      expect(historyOf(state, song.id)).toEqual({ songId: song.id, undo: [], redo: [] });
      expect(undoTarget(state)).toBeNull();
      expect(redoTarget(state)).toBeNull();
    }
  });

  test("a downloaded file the opening carries for another pick is kept by uuid, so the slot's own pick decides", async () => {
    const song = await resolved();
    const slot = song.plan.slots[0]!;
    const other = slot.candidates.find((c) => c.uuid !== slot.pickedUuid)!;
    // On disk is a sound that is no longer the pick: `resolved` was stale on the file.
    const stale: Song = { ...song, plan: { ...song.plan, slots: song.plan.slots.map((s) => (s.id === slot.id ? { ...s, resolved: { soundUuid: other.uuid, fileName: "o.wav", localPath: "/dl/o.wav" } } : s)) } };
    const log = new Log();
    log.push(composed(stale));
    expect(log.song().plan.slots[0]!.resolved).toBeNull();
    // Picking it again finds the file waiting.
    log.push({ type: "slot.picked", slotId: slot.id, uuid: other.uuid, step: "st1" });
    expect(log.song().plan.slots[0]!.resolved).toEqual({ soundUuid: other.uuid, fileName: "o.wav", localPath: "/dl/o.wav" });
  });

  test("only ever once, only before anything else, and nothing after a delete", async () => {
    const song = await resolved();
    const empty = emptySongLog();
    for (const event of [
      { type: "slot.picked", slotId: "x", uuid: "y", step: "s" },
      { type: "track.arranged", partId: "bass-p", liveName: "p bass [mate]" },
      { type: "song.reverted", toSeq: 0 },
      { type: "song.deleted" },
    ] as SongEvent[]) {
      expect(applySongEvent(empty, { seq: 1, at: 1, event })).toBe(empty);
    }
    const log = new Log();
    const opened = log.push(composed(song));
    expect(log.push(composed({ ...song, name: "another" }))).toBe(opened);
    const deleted = log.push({ type: "song.deleted" });
    expect(deleted.song).toBeNull();
    expect(deleted.deleted).toBe(true);
    expect(log.push(composed(song))).toBe(deleted);
    expect(log.push({ type: "slot.picked", slotId: song.plan.slots[0]!.id, uuid: song.plan.slots[0]!.candidates[1]!.uuid, step: "s" })).toBe(deleted);
  });
});

describe("plan events that change nothing return the same reference", () => {
  test("a search that found the same sounds, an unknown slot, a pick that is not a candidate or already the pick", async () => {
    const song = await resolved();
    const log = new Log();
    const state = log.push(composed(song));
    const slot = song.plan.slots[0]!;
    expect(log.push(searched(song, slot.id, "st1"))).toBe(state);
    expect(log.push({ type: "slot.resolved", slotId: "nope:a", candidates: [], pickedUuid: null, step: "st1" })).toBe(state);
    expect(log.push({ type: "slot.picked", slotId: slot.id, uuid: slot.pickedUuid!, step: "st1" })).toBe(state);
    expect(log.push({ type: "slot.picked", slotId: slot.id, uuid: "not-a-candidate", step: "st1" })).toBe(state);
    expect(log.push({ type: "slot.picked", slotId: "nope:a", uuid: slot.pickedUuid!, step: "st1" })).toBe(state);
  });

  test("a cell already as asked, an unknown part or occurrence, a duplicate part, a removal of a missing or the last part", async () => {
    const song = await resolved();
    const log = new Log();
    const state = log.push(composed(song));
    expect(log.push({ type: "placement.set", partId: "drums-kit", occurrence: 0, plays: true, step: "st1" })).toBe(state);
    expect(log.push({ type: "placement.set", partId: "nope", occurrence: 0, plays: false, step: "st1" })).toBe(state);
    expect(log.push({ type: "placement.set", partId: "drums-kit", occurrence: 99, plays: false, step: "st1" })).toBe(state);
    expect(log.push({ type: "part.added", part: song.band.parts[0]!, occurrences: [0], step: "st1" })).toBe(state);
    expect(log.push({ type: "part.added", part: { id: "keys", role: "keys", name: "keys", brief: "keys" }, occurrences: [99], step: "st1" })).toBe(state);
    expect(log.push({ type: "part.removed", partId: "nope", step: "st1" })).toBe(state);
    const one = log.push({ type: "part.removed", partId: "drums-kit", step: "st2" });
    const two = log.push({ type: "part.removed", partId: "bass-p", step: "st3" });
    expect(two).not.toBe(one);
    expect(log.push({ type: "part.removed", partId: "guitar-strat", step: "st4" })).toBe(two);
    expect(labels(two)).toEqual({ undo: ["dropped drums-kit", "dropped bass-p"], redo: [] });
  });

  test("a revert to a seq that is not a step boundary, or into a dead branch, is nothing", async () => {
    const { log } = await openedAndSearched();
    const before = log.state;
    expect(log.push({ type: "song.reverted", toSeq: 2 })).toBe(before);
    expect(log.push({ type: "song.reverted", toSeq: 999 })).toBe(before);
    // Undoing to where we already are is nothing too.
    expect(log.push({ type: "song.reverted", toSeq: before.floorSeq })).toBe(before);
  });
});

describe("the worked example", () => {
  test("row by row: two steps, undone, undone, redone, a new step kills the dead branch, and row 19 rebuilds from the live list", async () => {
    const { log, found } = await openedAndSearched();
    const song = () => log.song();
    // seq 1 composed, then one slot.resolved per slot under st0: the floor is the last of them.
    const floor = 1 + found.plan.slots.length;
    expect(found.plan.slots.length).toBeGreaterThan(2);
    expect(log.state.floorSeq).toBe(floor);
    expect(log.state.floor).toHaveLength(found.plan.slots.length);
    expect(labels(log.state)).toEqual({ undo: [], redo: [] });
    expect(undoTarget(log.state)).toBeNull();
    expect(song()).toEqual(found);
    const searchedSong = song();

    // floor+1: picked (A)
    const slot = searchedSong.plan.slots[0]!;
    const other = slot.candidates.find((c) => c.uuid !== slot.pickedUuid)!;
    log.push({ type: "slot.picked", slotId: slot.id, uuid: other.uuid, step: "A" });
    expect(labels(log.state)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`], redo: [] });
    const A = floor + 1;
    expect(log.state.live[0]).toMatchObject({ id: "A", firstSeq: A, lastSeq: A, at: 1_000 });
    expect(undoTarget(log.state)).toBe(floor);
    const afterA = song();
    expect(afterA.plan.slots[0]!.pickedUuid).toBe(other.uuid);

    // floor+2: placement.set bass-p occ 1 rest (B)
    log.push({ type: "placement.set", partId: "bass-p", occurrence: 1, plays: false, step: "B" });
    const B = floor + 2;
    expect(labels(log.state)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`, "rested bass-p in 2"], redo: [] });
    expect(undoTarget(log.state)).toBe(A);
    const afterB = song();
    expect(afterB.plan.placements.some((p) => p.partId === "bass-p" && p.occurrence === 1)).toBe(false);

    // reverted toSeq A → live [A] redo [B]
    log.push({ type: "song.reverted", toSeq: A });
    expect(labels(log.state)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`], redo: ["rested bass-p in 2"] });
    expect(song()).toEqual(afterA);
    expect(redoTarget(log.state)).toBe(B);

    // reverted toSeq floor → live [] redo [B, A]
    log.push({ type: "song.reverted", toSeq: floor });
    expect(labels(log.state)).toEqual({ undo: [], redo: ["rested bass-p in 2", `picked ${other.fileName} for ${slot.id}`] });
    expect(song()).toEqual(searchedSong);
    expect(undoTarget(log.state)).toBeNull();
    expect(redoTarget(log.state)).toBe(A);
    // Undo again: nothing to undo, and nothing would be appended.
    expect(undoTarget(log.state)).toBeNull();

    // reverted toSeq A (redo A) → live [A] redo [B]
    log.push({ type: "song.reverted", toSeq: A });
    expect(labels(log.state)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`], redo: ["rested bass-p in 2"] });
    expect(song()).toEqual(afterA);

    // placement.set drums-kit occ 0 rest (C) → live [A, C] redo [] — B is dead for good.
    log.push({ type: "placement.set", partId: "drums-kit", occurrence: 0, plays: false, step: "C" });
    const C = log.lastSeq;
    expect(C).toBe(floor + 6);
    expect(labels(log.state)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`, "rested drums-kit in 1"], redo: [] });
    expect(redoTarget(log.state)).toBeNull();
    const afterC = song();
    expect(afterC.plan.placements.some((p) => p.partId === "bass-p" && p.occurrence === 1)).toBe(true);

    // reverted A → live [A] redo [C]; then reverted C → live [A, C].
    log.push({ type: "song.reverted", toSeq: A });
    expect(song()).toEqual(afterA);
    expect(redoTarget(log.state)).toBe(C);
    log.push({ type: "song.reverted", toSeq: C });
    expect(labels(log.state)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`, "rested drums-kit in 1"], redo: [] });
    // Rebuilt from [A, C]: B is not replayed although B ≤ C. The effective plan is the live list.
    expect(song()).toEqual(afterC);
    expect(song().plan.placements.some((p) => p.partId === "bass-p" && p.occurrence === 1)).toBe(true);
    // B's seq is dead: a revert to it is nothing.
    const now = log.state;
    expect(log.push({ type: "song.reverted", toSeq: B })).toBe(now);

    // The whole file folds to the same state the lines did one by one.
    expect(foldSongLog(log.entries)).toEqual(log.state);
  });
});

describe("steps", () => {
  test("the compose-time search joins the floor: undoing everything returns the searched song, never an empty one", async () => {
    const { log, opening, found } = await openedAndSearched();
    expect(log.state.live).toEqual([]);
    expect(log.state.floorSeq).toBe(log.lastSeq);
    expect(log.song()).toEqual(found);
    expect(log.song()).not.toEqual(opening);
    // A later search under its own step is a live step and lands after the floor.
    const slot = found.plan.slots[0]!;
    log.push({ type: "slot.resolved", slotId: slot.id, candidates: slot.candidates.slice(0, 1), pickedUuid: slot.candidates[0]!.uuid, step: "st1" });
    expect(labels(log.state).undo).toEqual(["searched 1 slot"]);
    expect(undoTarget(log.state)).toBe(log.state.floorSeq);
    log.push({ type: "song.reverted", toSeq: undoTarget(log.state)! });
    expect(log.song()).toEqual(found);
  });

  test("consecutive plan events with one step are one step, relabelled as it grows; a new step clears redo", async () => {
    const { log, found } = await openedAndSearched();
    const [a, b, c] = found.plan.slots;
    const shrink = (s: Song["plan"]["slots"][number], step: string): PlanSongEvent => ({ type: "slot.resolved", slotId: s.id, candidates: s.candidates.slice(0, 2), pickedUuid: s.candidates[0]!.uuid, step });
    log.push(shrink(a!, "S"));
    expect(labels(log.state).undo).toEqual(["searched 1 slot"]);
    log.push(shrink(b!, "S"));
    log.push(shrink(c!, "S"));
    expect(labels(log.state).undo).toEqual(["searched 3 slots"]);
    expect(log.state.live[0]).toMatchObject({ id: "S", firstSeq: log.state.floorSeq + 1, lastSeq: log.state.floorSeq + 3 });
    expect(log.state.live[0]!.events).toHaveLength(3);

    log.push({ type: "song.reverted", toSeq: log.state.floorSeq });
    expect(labels(log.state)).toEqual({ undo: [], redo: ["searched 3 slots"] });
    log.push({ type: "placement.set", partId: "bass-p", occurrence: 1, plays: false, step: "T" });
    expect(labels(log.state)).toEqual({ undo: ["rested bass-p in 2"], redo: [] });
  });

  test("addPart is one step: the part.added and the slot.resolved lines that follow it under the same step", async () => {
    const { log, found } = await openedAndSearched();
    const part = { id: "keys-rhodes", role: "keys", name: "Rhodes", brief: "warm rhodes chords" };
    log.push({ type: "part.added", part, occurrences: [1, 3], step: "P" });
    expect(labels(log.state).undo).toEqual(["added Rhodes (keys)"]);
    const added = log.song();
    expect(added.plan.tracks.at(-1)?.partId).toBe("keys-rhodes");
    expect(added.plan.slots.filter((s) => s.partId === "keys-rhodes").map((s) => s.id)).toEqual(["keys-rhodes:b"]);
    // Its search: borrow candidates from another slot, as if Splice answered.
    const donor = found.plan.slots.find((s) => s.candidates.length > 0)!;
    log.push({ type: "slot.resolved", slotId: "keys-rhodes:b", candidates: donor.candidates, pickedUuid: donor.candidates[0]!.uuid, step: "P" });
    expect(labels(log.state).undo).toEqual(["added Rhodes (keys)"]);
    expect(log.state.live).toHaveLength(1);
    expect(log.state.live[0]!.events.map((e) => e.event.type)).toEqual(["part.added", "slot.resolved"]);

    log.push({ type: "song.reverted", toSeq: log.state.floorSeq });
    expect(log.song()).toEqual(found);
    log.push({ type: "song.reverted", toSeq: redoTarget(log.state)! });
    expect(log.song().plan.slots.find((s) => s.id === "keys-rhodes:b")!.candidates).toEqual(donor.candidates);
  });

  test("labelFor", async () => {
    const song = await resolved();
    const slot = song.plan.slots[0]!;
    const pick = slot.candidates[1]!;
    expect(labelFor([{ type: "slot.picked", slotId: slot.id, uuid: pick.uuid, step: "s" }], song)).toBe(`picked ${pick.fileName} for ${slot.id}`);
    expect(labelFor([{ type: "slot.picked", slotId: slot.id, uuid: "gone", step: "s" }], song)).toBe(`picked gone for ${slot.id}`);
    expect(labelFor([{ type: "placement.set", partId: "bass-p", occurrence: 1, plays: true, step: "s" }], song)).toBe("brought bass-p in for 2");
    expect(labelFor([{ type: "placement.set", partId: "bass-p", occurrence: 1, plays: false, step: "s" }], song)).toBe("rested bass-p in 2");
    expect(labelFor([{ type: "part.removed", partId: "bass-p", step: "s" }], song)).toBe("dropped bass-p");
    const found = (id: string): PlanSongEvent => ({ type: "slot.resolved", slotId: id, candidates: [], pickedUuid: null, step: "s" });
    expect(labelFor([found("a")], song)).toBe("searched 1 slot");
    expect(labelFor([found("a"), found("b")], song)).toBe("searched 2 slots");
    const part = { id: "keys", role: "keys", name: "Rhodes", brief: "k" };
    expect(labelFor([{ type: "part.added", part, occurrences: [0], step: "s" }, found("keys:a")], song)).toBe("added Rhodes (keys)");
  });
});

describe("the overlay", () => {
  test("an arranged part that is removed retires its track; track.deleted drops it; undoing before the delete brings the name back, after it does not", async () => {
    const { log, found } = await openedAndSearched();
    log.push({ type: "track.arranged", partId: "guitar-strat", liveName: "strat [mate]" });
    expect(log.song().plan.tracks.find((t) => t.partId === "guitar-strat")?.liveName).toBe("strat [mate]");
    expect(labels(log.state).undo).toEqual([]);

    log.push({ type: "part.removed", partId: "guitar-strat", step: "R" });
    expect(log.song().plan.tracks.some((t) => t.partId === "guitar-strat")).toBe(false);
    expect(log.song().plan.retiredTracks).toEqual(["strat [mate]"]);

    // Undo before any arrange ran: the part gets its track back and nothing is retired.
    log.push({ type: "song.reverted", toSeq: log.state.floorSeq });
    expect(log.song().plan.tracks.find((t) => t.partId === "guitar-strat")?.liveName).toBe("strat [mate]");
    expect(log.song().plan.retiredTracks).toEqual([]);
    expect(log.song().plan.placements).toEqual(found.plan.placements);

    // Redo the removal, let the arrange delete the track, then undo: the part starts over.
    log.push({ type: "song.reverted", toSeq: redoTarget(log.state)! });
    expect(log.song().plan.retiredTracks).toEqual(["strat [mate]"]);
    log.push({ type: "track.deleted", liveName: "strat [mate]" });
    expect(log.song().plan.retiredTracks).toEqual([]);
    log.push({ type: "song.reverted", toSeq: log.state.floorSeq });
    expect(log.song().plan.tracks.find((t) => t.partId === "guitar-strat")?.liveName).toBeNull();
    expect(log.song().plan.retiredTracks).toEqual([]);
  });

  test("a retired name the opening carried is deleted once and forgotten", async () => {
    const song = await resolved();
    const log = new Log();
    log.push(composed({ ...song, plan: { ...song.plan, retiredTracks: ["old keys [mate]"] } }));
    expect(log.song().plan.retiredTracks).toEqual(["old keys [mate]"]);
    log.push({ type: "track.deleted", liveName: "old keys [mate]" });
    expect(log.song().plan.retiredTracks).toEqual([]);
    expect(log.state.orphans).toEqual([]);
  });

  test("a downloaded sound stays downloaded wherever it is picked: re-pick, revert, another slot", async () => {
    const { log, found } = await openedAndSearched();
    const slot = found.plan.slots[0]!;
    const pick = slot.pickedUuid!;
    log.push({ type: "slot.downloaded", soundUuid: pick, fileName: "kit.wav", localPath: "/dl/kit.wav" });
    expect(slotDownloaded(log.song().plan.slots[0]!)).toBe(true);
    expect(labels(log.state).undo).toEqual([]);

    const other = slot.candidates.find((c) => c.uuid !== pick)!;
    log.push({ type: "slot.picked", slotId: slot.id, uuid: other.uuid, step: "A" });
    expect(log.song().plan.slots[0]!.resolved).toBeNull();
    expect(slotDownloaded(log.song().plan.slots[0]!)).toBe(false);

    log.push({ type: "song.reverted", toSeq: log.state.floorSeq });
    expect(log.song().plan.slots[0]!.pickedUuid).toBe(pick);
    expect(log.song().plan.slots[0]!.resolved).toEqual({ soundUuid: pick, fileName: "kit.wav", localPath: "/dl/kit.wav" });

    // Another slot picking the same sound is downloaded too, with no copying between slots.
    const sibling = found.plan.slots.find((s) => s.id !== slot.id && s.candidates.some((c) => c.uuid === pick));
    if (sibling) {
      log.push({ type: "slot.picked", slotId: sibling.id, uuid: pick, step: "B" });
      expect(slotDownloaded(log.song().plan.slots.find((s) => s.id === sibling.id)!)).toBe(true);
    }
  });

  test("bookkeeping at any row is present in every later projection, and the fold is deterministic", async () => {
    const { log } = await openedAndSearched();
    log.push({ type: "track.arranged", partId: "drums-kit", liveName: "kit [mate]" });
    log.push({ type: "placement.set", partId: "bass-p", occurrence: 1, plays: false, step: "A" });
    log.push({ type: "track.arranged", partId: "bass-p", liveName: "p bass [mate]" });
    log.push({ type: "song.reverted", toSeq: log.state.floorSeq });
    log.push({ type: "song.reverted", toSeq: redoTarget(log.state)! });
    expect(log.song().plan.tracks.map((t) => t.liveName)).toEqual(["kit [mate]", "p bass [mate]", null]);
    expect(foldSongLog(log.entries)).toEqual(log.state);
    // Shuffling the bookkeeping lines' timing changes nothing about what they say.
    expect(foldSongLog(log.entries.map((e) => ({ ...e, at: e.at + 5 }))).song).toEqual(log.song());
  });
});
