import { describe, expect, test } from "bun:test";
import { SongSchema, slotDownloaded, type Song } from "@aibleton/protocol";
import { addPart, removePart, setPlacement } from "../src/songwriting/edit.ts";
import { carryForward, undoKey } from "../src/songwriting/history.ts";
import { silentLogger } from "../src/log.ts";
import { FixtureSpliceAdapter } from "../src/ports/splice/stub.ts";
import { resolveSong } from "../src/songwriting/resolve.ts";
import { fixtureSong } from "./helpers/song.ts";

/** The fixture song with every slot searched, so picks are real. */
async function resolved(): Promise<Song> {
  const song = await fixtureSong();
  return (await resolveSong(song, { splice: new FixtureSpliceAdapter(), log: silentLogger, signal: new AbortController().signal })).song;
}

/** As if `arrange` had named the part's track in Live. */
function named(song: Song, partId: string, liveName: string): Song {
  return SongSchema.parse({ ...song, plan: { ...song.plan, tracks: song.plan.tracks.map((t) => (t.partId === partId ? { ...t, liveName } : t)) } });
}

/** As if `download` had put the slot's pick on disk. */
function downloaded(song: Song, slotId: string): Song {
  return SongSchema.parse({
    ...song,
    plan: {
      ...song.plan,
      slots: song.plan.slots.map((s) => (s.id === slotId ? { ...s, resolved: { soundUuid: s.pickedUuid!, fileName: `${s.pickedUuid}.wav`, localPath: `/tmp/${s.pickedUuid}.wav` } } : s)),
    },
  });
}

describe("undoKey", () => {
  test("ignores Live and disk bookkeeping: a track name, a retired track or a file on disk is not a step", async () => {
    const song = await resolved();
    const key = undoKey(song);
    expect(undoKey(named(song, "bass-p", "p bass [mate]"))).toBe(key);
    expect(undoKey({ ...song, plan: { ...song.plan, retiredTracks: ["old [mate]"] } })).toBe(key);
    expect(undoKey(downloaded(song, song.plan.slots[0]!.id))).toBe(key);
  });

  test("sees a placement, a pick and a part come and go", async () => {
    const song = await resolved();
    const key = undoKey(song);
    expect(undoKey(setPlacement(song, "bass-p", 1, false))).not.toBe(key);
    expect(undoKey(removePart(song, "guitar-strat"))).not.toBe(key);
    const slot = song.plan.slots[0]!;
    const other = slot.candidates.find((c) => c.uuid !== slot.pickedUuid)!;
    const repicked = SongSchema.parse({ ...song, plan: { ...song.plan, slots: song.plan.slots.map((s) => (s.id === slot.id ? { ...s, pickedUuid: other.uuid } : s)) } });
    expect(undoKey(repicked)).not.toBe(key);
  });

  test("does not depend on key order, so a song read from disk equals the one that was written", async () => {
    const song = await resolved();
    const reversed = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(reversed) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v;
    const shuffled = reversed(song) as Song;
    expect(JSON.stringify(shuffled)).not.toBe(JSON.stringify(song));
    expect(undoKey(shuffled)).toBe(undoKey(song));
  });
});

describe("carryForward", () => {
  test("restores the snapshot's plan and keeps the Live names the parts have now", async () => {
    const before = await resolved();
    const rested = setPlacement(before, "bass-p", 1, false);
    // Arranged after the edit: the bass track now has a name the snapshot never saw.
    const current = named(rested, "bass-p", "p bass [mate]");

    const restored = carryForward(before, current);
    expect(restored.plan.placements).toEqual(before.plan.placements);
    expect(restored.plan.tracks.find((t) => t.partId === "bass-p")?.liveName).toBe("p bass [mate]");
    expect(SongSchema.safeParse(restored).success).toBe(true);
  });

  test("undoing a removal un-retires the part's track while it is still waiting to be deleted", async () => {
    const before = named(await resolved(), "guitar-strat", "strat [mate]");
    const current = removePart(before, "guitar-strat");
    expect(current.plan.retiredTracks).toEqual(["strat [mate]"]);

    const restored = carryForward(before, current);
    expect(restored.plan.tracks.find((t) => t.partId === "guitar-strat")?.liveName).toBe("strat [mate]");
    expect(restored.plan.retiredTracks).toEqual([]);
  });

  test("undoing a removal after the arrange deleted the track starts the part over with no track", async () => {
    const before = named(await resolved(), "guitar-strat", "strat [mate]");
    // The arrange ran in between and pruned the retired name: the track is gone from Live.
    const current = SongSchema.parse({ ...removePart(before, "guitar-strat"), plan: { ...removePart(before, "guitar-strat").plan, retiredTracks: [] } });

    const restored = carryForward(before, current);
    expect(restored.plan.tracks.find((t) => t.partId === "guitar-strat")?.liveName).toBeNull();
    expect(restored.plan.retiredTracks).toEqual([]);
  });

  test("undoing an add retires the new part's Live track so the next arrange deletes it", async () => {
    const before = await resolved();
    const { song: added } = addPart(before, { role: "keys", name: "Rhodes", occurrences: [1, 3] });
    const current = named(added, "keys-rhodes", "Rhodes [mate]");

    const restored = carryForward(before, current);
    expect(restored.plan.tracks.some((t) => t.partId === "keys-rhodes")).toBe(false);
    expect(restored.plan.retiredTracks).toEqual(["Rhodes [mate]"]);
    // A part whose track never reached Live leaves nothing to retire.
    expect(carryForward(before, added).plan.retiredTracks).toEqual([]);
  });

  test("a pick downloaded since the snapshot stays downloaded when it comes back", async () => {
    const before = await resolved();
    const slot = before.plan.slots[0]!;
    const other = slot.candidates.find((c) => c.uuid !== slot.pickedUuid)!;
    const repicked = SongSchema.parse({ ...before, plan: { ...before.plan, slots: before.plan.slots.map((s) => (s.id === slot.id ? { ...s, pickedUuid: other.uuid } : s)) } });
    // Then the drummer downloaded everything, the new pick included, and the original pick too via another slot.
    const current = before.plan.slots.reduce((s, x) => downloaded(s, x.id), downloaded(repicked, slot.id));

    const restored = carryForward(before, current);
    const back = restored.plan.slots.find((s) => s.id === slot.id)!;
    expect(back.pickedUuid).toBe(slot.pickedUuid);
    // The original pick was downloaded for another slot on the current song, so it is on disk here too...
    const onDiskElsewhere = current.plan.slots.some((s) => s.id !== slot.id && s.resolved?.soundUuid === slot.pickedUuid && s.resolved.localPath);
    expect(slotDownloaded(back)).toBe(onDiskElsewhere);
    // ...and every slot the snapshot and the current song agree on is still on disk.
    for (const s of restored.plan.slots.filter((s) => s.id !== slot.id)) expect(slotDownloaded(s)).toBe(true);
  });
});
