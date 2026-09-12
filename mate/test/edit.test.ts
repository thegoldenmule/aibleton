import { describe, expect, test } from "bun:test";
import { InvalidPartError, LastPartError, OccurrenceNotFoundError, PartNotFoundError, addPart, applyAddedPart, dawStatus, planAddPart, removePart, setPlacement } from "@aibleton/protocol";
import type { Song } from "@aibleton/protocol";
import { InMemoryAbletonAdapter } from "../src/ports/ableton/stub.ts";
import { fixtureSong } from "./helpers/song.ts";

describe("removePart", () => {
  test("drops the part's track, slots, placements and band entry, and re-indexes", async () => {
    const song = await fixtureSong();
    expect(song.plan.tracks.map((t) => t.partId)).toEqual(["drums-kit", "bass-p", "guitar-strat"]);
    const out = removePart(song, "drums-kit");
    expect(out.plan.tracks.map((t) => [t.partId, t.index])).toEqual([
      ["bass-p", 0],
      ["guitar-strat", 1],
    ]);
    expect(out.plan.slots.some((s) => s.partId === "drums-kit")).toBe(false);
    expect(out.plan.placements.some((p) => p.partId === "drums-kit")).toBe(false);
    expect(out.plan.slots).toHaveLength(song.plan.slots.length - 2);
    expect(out.plan.placements).toHaveLength(song.plan.placements.length - 4);
    expect(out.band.parts.map((p) => p.id)).toEqual(["bass-p", "guitar-strat"]);
    expect(out.brief).toEqual(song.brief);
    expect(out.plan.timeline).toEqual(song.plan.timeline);
  });

  test("refuses unknown parts and the last part", async () => {
    const song = await fixtureSong();
    expect(() => removePart(song, "nope")).toThrow(PartNotFoundError);
    const one = removePart(removePart(song, "drums-kit"), "bass-p");
    expect(one.plan.tracks).toHaveLength(1);
    expect(() => removePart(one, "guitar-strat")).toThrow(LastPartError);
  });

  test("retires the part's Live track by name, once, and only when it had one", async () => {
    const song = await fixtureSong();
    // Never arranged: nothing to retire, and the list stays as it was.
    expect(removePart(song, "drums-kit").plan.retiredTracks).toEqual([]);

    const arranged: Song = {
      ...song,
      plan: {
        ...song.plan,
        tracks: song.plan.tracks.map((t) => (t.partId === "bass-p" ? { ...t, liveName: "p bass [mate]" } : t)),
        retiredTracks: ["old keys [mate]"],
      },
    };
    const out = removePart(arranged, "bass-p");
    expect(out.plan.retiredTracks).toEqual(["old keys [mate]", "p bass [mate]"]);
    // A name already on the list is not listed twice.
    const again = removePart({ ...arranged, plan: { ...arranged.plan, retiredTracks: ["p bass [mate]"] } }, "bass-p");
    expect(again.plan.retiredTracks).toEqual(["p bass [mate]"]);
  });

  test("a removed part's track is what the next arrange deletes, and nothing else in the set is", async () => {
    // End to end through the pure halves: build the bass into a stub Live, drop the part, diff.
    const live = new InMemoryAbletonAdapter({ clipBeats: () => 16 });
    const bass = await live.createAudioTrack("p bass [mate]");
    const other = await live.createAudioTrack("other song [mate]");
    const song = await fixtureSong();
    const arranged: Song = {
      ...song,
      plan: { ...song.plan, tracks: song.plan.tracks.map((t) => (t.partId === "bass-p" ? { ...t, liveName: "p bass [mate]" } : t)) },
    };
    const session = await live.getSnapshot();
    expect(dawStatus(arranged, session).steps.filter((s) => s.type === "deleteTrack")).toEqual([]);

    const dropped = removePart(arranged, "bass-p");
    const st = dawStatus(dropped, session);
    expect(st.steps.filter((s) => s.type === "deleteTrack")).toEqual([{ type: "deleteTrack", track: bass, name: "p bass [mate]" }]);
    expect(st.tracks.find((t) => t.index === other)).toBeUndefined();
    // `dawStatus` skips a retired name only while a plan track uses it, and the re-added part has none yet.
    const back = addPart(dropped, { role: "bass", name: "p" });
    expect(back.song.plan.tracks.at(-1)).toMatchObject({ partId: "bass-p", liveName: null });
    expect(back.song.plan.retiredTracks).toEqual(["p bass [mate]"]);
  });
});

describe("addPart", () => {
  test("by the lineup rule: a new part goes on the band and the end of the plan, playing where the rule puts a fourth player", async () => {
    const song = await fixtureSong(); // a8 b8 a8 b8, three parts, dense
    const { song: out, part, slotIds } = addPart(song, { role: "keys", name: "Rhodes", brief: "warm rhodes chords" });

    expect(part).toEqual({ id: "keys-rhodes", role: "keys", name: "Rhodes", brief: "warm rhodes chords" });
    expect(out.band.parts.at(-1)).toEqual(part);
    expect(out.plan.tracks.at(-1)).toEqual({ index: 3, partId: "keys-rhodes", name: "Rhodes", role: "keys", kind: "audio", liveName: null });
    // The rule alone: no intensities saved, so a=0.6 and b=0.9 by position; four parts, keys ranked
    // with the guitar and behind it in band order, so it only makes the cut in the last b.
    expect(out.plan.placements.filter((p) => p.partId === "keys-rhodes").map((p) => p.occurrence)).toEqual([3]);
    expect(slotIds).toEqual(["keys-rhodes:b"]);
    const slot = out.plan.slots.find((s) => s.id === "keys-rhodes:b")!;
    expect(slot).toMatchObject({ partId: "keys-rhodes", label: "b", candidates: [], pickedUuid: null, resolved: null });
    expect(slot.query).toContain("warm rhodes chords");
    // Everything already there is untouched.
    expect(out.plan.slots.slice(0, song.plan.slots.length)).toEqual(song.plan.slots);
    expect(out.plan.placements.slice(0, song.plan.placements.length)).toEqual(song.plan.placements);
    expect(out.plan.tracks.slice(0, 3)).toEqual(song.plan.tracks);
    expect(out.brief).toEqual(song.brief);
  });

  test("explicit occurrences: one slot per section played, a placement per occurrence, in timeline order", async () => {
    const song = await fixtureSong();
    const { song: out, slotIds } = addPart(song, { role: "percussion", name: "shaker", occurrences: [3, 0, 1, 3] });
    expect(out.plan.placements.filter((p) => p.partId === "percussion-shaker").map((p) => p.occurrence)).toEqual([0, 1, 3]);
    expect(slotIds).toEqual(["percussion-shaker:a", "percussion-shaker:b"]);
    expect(out.plan.placements.filter((p) => p.partId === "percussion-shaker").map((p) => p.slotId)).toEqual([
      "percussion-shaker:a",
      "percussion-shaker:b",
      "percussion-shaker:b",
    ]);
  });

  test("an empty occurrences list is a part on the stage plot with no slots, ready for set_placement", async () => {
    const song = await fixtureSong();
    const { song: out, slotIds } = addPart(song, { role: "fx", occurrences: [] });
    expect(slotIds).toEqual([]);
    expect(out.plan.tracks.at(-1)).toMatchObject({ partId: "fx", name: "fx", role: "fx" });
    expect(out.band.parts.at(-1)).toEqual({ id: "fx", role: "fx", name: "fx", brief: "fx" });
    expect(out.plan.slots).toEqual(song.plan.slots);
    expect(out.plan.placements).toEqual(song.plan.placements);
    const brought = setPlacement(out, "fx", 2, true);
    expect(brought.plan.slots.at(-1)?.id).toBe("fx:a");
  });

  test("defaults: the name is the role, the brief is made from the two", async () => {
    const song = await fixtureSong();
    expect(addPart(song, { role: " bass " }).part).toEqual({ id: "bass", role: "bass", name: "bass", brief: "bass" });
    expect(addPart(song, { role: "keys", name: "Wurli" }).part).toEqual({ id: "keys-wurli", role: "keys", name: "Wurli", brief: "Wurli (keys)" });
  });

  test("refuses an unknown occurrence and a blank role", async () => {
    const song = await fixtureSong();
    expect(() => addPart(song, { role: "keys", occurrences: [0, 9] })).toThrow(OccurrenceNotFoundError);
    expect(() => addPart(song, { role: "  " })).toThrow(InvalidPartError);
  });

  test("a taken name gets -2; a part removed and added back gets its old slug and no Live track", async () => {
    const song = await fixtureSong();
    const twice = addPart(addPart(song, { role: "keys", name: "Rhodes" }).song, { role: "keys", name: "Rhodes" });
    expect(twice.part.id).toBe("keys-rhodes-2");
    expect(twice.song.plan.tracks.map((t) => t.partId)).toEqual(["drums-kit", "bass-p", "guitar-strat", "keys-rhodes", "keys-rhodes-2"]);

    const arranged = { ...song, plan: { ...song.plan, tracks: song.plan.tracks.map((t) => ({ ...t, liveName: `${t.name} [mate]` })) } };
    const back = addPart(removePart(arranged, "guitar-strat"), { role: "guitar", name: "strat" });
    expect(back.part.id).toBe("guitar-strat");
    // The brief still knows this player, so it plays where the brief's arrangement had it; the track is new to Live.
    expect(back.song.plan.placements.filter((p) => p.partId === "guitar-strat").map((p) => p.occurrence)).toEqual([0, 1, 2, 3]);
    expect(back.song.plan.tracks.at(-1)).toMatchObject({ partId: "guitar-strat", index: 2, liveName: null });
  });
});

describe("setPlacement", () => {
  test("resting a part drops its placement, and its slot once no occurrence plays it", async () => {
    const song = await fixtureSong(); // dense: a8 b8 a8 b8, three parts
    const one = setPlacement(song, "guitar-strat", 0, false);
    expect(one.plan.placements.filter((p) => p.partId === "guitar-strat").map((p) => p.occurrence)).toEqual([1, 2, 3]);
    expect(one.plan.slots.some((s) => s.id === "guitar-strat:a")).toBe(true);
    const both = setPlacement(one, "guitar-strat", 2, false);
    expect(both.plan.slots.some((s) => s.id === "guitar-strat:a")).toBe(false);
    expect(both.plan.slots).toHaveLength(song.plan.slots.length - 1);
    expect(both.plan.tracks).toEqual(song.plan.tracks);
  });

  test("bringing a part in reuses the section's slot, or makes a fresh one", async () => {
    const song = await fixtureSong();
    const rested = setPlacement(song, "bass-p", 1, false);
    const back = setPlacement(rested, "bass-p", 1, true);
    expect(back.plan.placements.filter((p) => p.partId === "bass-p").map((p) => p.occurrence)).toEqual([0, 1, 2, 3]);
    expect(back.plan.slots.find((s) => s.id === "bass-p:b")).toEqual(song.plan.slots.find((s) => s.id === "bass-p:b"));

    const gone = setPlacement(rested, "bass-p", 3, false);
    expect(gone.plan.slots.some((s) => s.id === "bass-p:b")).toBe(false);
    const fresh = setPlacement(gone, "bass-p", 3, true);
    const slot = fresh.plan.slots.find((s) => s.id === "bass-p:b")!;
    expect(slot.candidates).toEqual([]);
    expect(slot.query).toBe(song.plan.slots.find((s) => s.id === "bass-p:b")!.query);
    const placement = fresh.plan.placements.find((p) => p.partId === "bass-p" && p.occurrence === 3)!;
    expect(placement).toEqual(song.plan.placements.find((p) => p.partId === "bass-p" && p.occurrence === 3)!);
  });

  test("is a no-op when the cell is already as asked, and refuses unknown parts and occurrences", async () => {
    const song = await fixtureSong();
    expect(setPlacement(song, "bass-p", 1, true)).toBe(song);
    expect(() => setPlacement(song, "nope", 0, true)).toThrow(PartNotFoundError);
    expect(() => setPlacement(song, "bass-p", 9, true)).toThrow(OccurrenceNotFoundError);
  });
});

describe("planAddPart and applyAddedPart", () => {
  test("planAddPart decides and mints without touching the song; applyAddedPart makes the same song addPart does", async () => {
    const song = await fixtureSong();
    const planned = planAddPart(song, { role: "keys", name: "Rhodes", brief: "warm rhodes chords", occurrences: [1, 3] });
    expect(planned.part).toEqual({ id: "keys-rhodes", role: "keys", name: "Rhodes", brief: "warm rhodes chords" });
    expect(planned.occurrences).toEqual([1, 3]);
    // Nothing applied yet.
    expect(song.plan.tracks.some((t) => t.partId === "keys-rhodes")).toBe(false);

    const applied = applyAddedPart(song, planned.part, planned.occurrences);
    expect(applied).toEqual(addPart(song, { role: "keys", name: "Rhodes", brief: "warm rhodes chords", occurrences: [1, 3] }).song);
    expect(applied.plan.slots.filter((s) => s.partId === "keys-rhodes").map((s) => s.id)).toEqual(["keys-rhodes:b"]);
  });

  test("planAddPart by the rule answers timeline indexes, and the same result applied twice is refused", async () => {
    const song = await fixtureSong();
    const planned = planAddPart(song, { role: "keys" });
    expect(planned.occurrences.length).toBeGreaterThan(0);
    expect(planned.occurrences.every((i) => song.plan.timeline.some((o) => o.index === i))).toBe(true);
    const once = applyAddedPart(song, planned.part, planned.occurrences);
    expect(() => applyAddedPart(once, planned.part, planned.occurrences)).toThrow(InvalidPartError);
    // Applying is as strict about occurrences as planning is: a result from another form does not fit.
    expect(() => applyAddedPart(song, planned.part, [99])).toThrow(OccurrenceNotFoundError);
    expect(() => planAddPart(song, { role: " " })).toThrow(InvalidPartError);
  });
});
