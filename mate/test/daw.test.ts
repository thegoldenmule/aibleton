import { describe, expect, test } from "bun:test";
import type { ArrangementClip, DawState, Song } from "@aibleton/protocol";
import {
  NO_CAPABILITIES,
  dawStatus,
  fullyArranged,
  isMateClip,
  isMateTrack,
  liveClipName,
  locatorName,
  mateTrackName,
  ownedTrackIndexes,
  sceneIndexOf,
  uniqueTrackName,
} from "@aibleton/protocol";
import { InMemoryAbletonAdapter } from "../src/ports/ableton/stub.ts";
import { arrangeSong } from "../src/songwriting/arrange.ts";
import { silentLogger } from "../src/log.ts";
import { fixtureSong } from "./helpers/song.ts";

/** The fixture song with every slot of `partIds` "downloaded" to /dl/<slotId>.wav. */
async function songOnDisk(partIds: string[] = ["drums-kit", "bass-p", "guitar-strat"]): Promise<Song> {
  const song = await fixtureSong();
  return {
    ...song,
    plan: {
      ...song.plan,
      slots: song.plan.slots.map((s) =>
        partIds.includes(s.partId)
          ? { ...s, pickedUuid: `uuid-${s.id}`, resolved: { soundUuid: `uuid-${s.id}`, fileName: `${s.id}.wav`, localPath: `/dl/${s.id}.wav` } }
          : s,
      ),
    },
  };
}

const withLiveNames = (song: Song, names: Record<string, string>): Song => ({
  ...song,
  plan: { ...song.plan, tracks: song.plan.tracks.map((t) => ({ ...t, liveName: names[t.partId] ?? t.liveName })) },
});

const ALL_NAMES = { "drums-kit": "kit [mate]", "bass-p": "p bass [mate]", "guitar-strat": "strat [mate]" };

/** A bass-only song fully built into a stub Live (clips `beats` long), so a test can then change the song and diff. */
async function builtBass(beats = 16): Promise<{ song: Song; live: InMemoryAbletonAdapter; track: number }> {
  const live = new InMemoryAbletonAdapter({ clipBeats: () => beats });
  const out = await arrangeSong(await songOnDisk(["bass-p"]), {
    ableton: live,
    log: silentLogger,
    signal: new AbortController().signal,
    onProgress: async () => {},
  });
  expect(fullyArranged(out.status)).toBe(true);
  return { song: out.song, live, track: 5 };
}

const stepsOf = (song: Song, session: DawState, type: string) => dawStatus(song, session).steps.filter((s) => s.type === type);
const copy = (name: string, startTime: number, length: number, filePath?: string): ArrangementClip => ({
  name,
  startTime,
  endTime: startTime + length,
  length,
  type: "audio",
  ...(filePath ? { filePath } : {}),
});

describe("track and clip names", () => {
  test("mark and find mate's tracks", () => {
    expect(mateTrackName("Bass")).toBe("Bass [mate]");
    expect(mateTrackName("Bass [mate]")).toBe("Bass [mate]");
    expect(isMateTrack({ name: "Bass [mate]" })).toBe(true);
    expect(isMateTrack({ name: "Bass" })).toBe(false);
    expect(uniqueTrackName("Bass", new Set(["Bass [mate]", "Bass 2 [mate]"]))).toBe("Bass 3 [mate]");
    expect(uniqueTrackName("kit [mate]", new Set())).toBe("kit [mate]");
    const s: Pick<DawState, "tracks"> = { tracks: [{ index: 0, name: "1-MIDI" }, { index: 3, name: "kit [mate]" }] as DawState["tracks"] };
    expect([...ownedTrackIndexes(s)]).toEqual([3]);
  });

  test("scene, clip and locator names come from the form; a clip name carries the suffix that marks it mate's", async () => {
    const song = await songOnDisk();
    expect(sceneIndexOf(song, "a")).toBe(0);
    expect(sceneIndexOf(song, "b")).toBe(1);
    expect(sceneIndexOf(song, "z")).toBe(-1);
    const name = liveClipName(song.plan.slots.find((s) => s.id === "bass-p:a")!);
    expect(name).toBe("a · bass-p:a [mate]");
    expect(isMateClip({ name })).toBe(true);
    expect(isMateClip({ name: "a · bass-p:a" })).toBe(false);
    expect(liveClipName({ label: "b", resolved: null })).toBe("b · sample [mate]");
    expect(song.plan.timeline.map((o) => locatorName(song.plan.timeline, o))).toEqual(["a1", "b1", "a2", "b2"]);
  });
});

describe("dawStatus adds", () => {
  test("without a snapshot nothing can be planned", async () => {
    const song = await songOnDisk();
    const st = dawStatus(song, null);
    expect(st.steps).toEqual([]);
    expect(st.slots.every((s) => s.state === "pending")).toBe(true);
    expect(st.tracks.every((t) => t.state === "pending")).toBe(true);
    expect(st.notes).toEqual(["no Ableton snapshot yet"]);
  });

  test("first run: tempo once, then one track per part, nothing else until the tracks exist", async () => {
    const song = await songOnDisk();
    const session = await new InMemoryAbletonAdapter().getSnapshot();
    const st = dawStatus(song, session);
    expect(st.steps.filter((s) => s.type !== "createLocator")).toEqual([
      { type: "setTempo", bpm: song.plan.bpm },
      { type: "createTrack", partId: "drums-kit", name: "kit [mate]" },
      { type: "createTrack", partId: "bass-p", name: "p bass [mate]" },
      { type: "createTrack", partId: "guitar-strat", name: "strat [mate]" },
    ]);
    expect(st.tracks.map((t) => t.index)).toEqual([null, null, null]);
    expect(st.slots.every((s) => s.state === "pending")).toBe(true);
    expect(st.placements.every((p) => !p.placed)).toBe(true);
  });

  test("a slot that is not on disk waits; a track only gets steps for downloaded slots", async () => {
    const song = withLiveNames(await songOnDisk(["bass-p"]), ALL_NAMES);
    const live = new InMemoryAbletonAdapter();
    for (const n of Object.values(ALL_NAMES)) await live.createAudioTrack(n);
    const st = dawStatus(song, await live.getSnapshot());
    expect(st.steps.filter((s) => s.type !== "createLocator")).toEqual([
      { type: "importClip", partId: "bass-p", slotId: "bass-p:a", track: 5, scene: 0, path: "/dl/bass-p:a.wav", name: "a · bass-p:a [mate]" },
      { type: "importClip", partId: "bass-p", slotId: "bass-p:b", track: 5, scene: 1, path: "/dl/bass-p:b.wav", name: "b · bass-p:b [mate]" },
    ]);
    expect(st.slots.find((s) => s.slotId === "drums-kit:a")?.state).toBe("waiting");
    expect(st.tracks.map((t) => t.state)).toEqual(["in-live", "in-live", "in-live"]);
    expect(st.steps.filter((s) => s.type === "createLocator").map((s) => (s.type === "createLocator" ? [s.name, s.atBeat] : null))).toEqual([
      ["a1", 0],
      ["b1", 32],
      ["a2", 64],
      ["b2", 96],
    ]);
    // Tempo is only set on the first run; here every track already has a name.
    expect(st.steps.some((s) => s.type === "setTempo")).toBe(false);
  });

  test("a renamed or deleted track is created again, with a note", async () => {
    const song = withLiveNames(await songOnDisk(["bass-p"]), { "bass-p": "p bass [mate]" });
    const st = dawStatus(song, await new InMemoryAbletonAdapter().getSnapshot());
    expect(st.steps).toContainEqual({ type: "createTrack", partId: "bass-p", name: "p bass [mate]" });
    expect(st.notes[0]).toMatch(/no longer in the set/);
  });

  test("imported clips are placed once per copy at Live's own length; stale ones are replaced", async () => {
    const song = withLiveNames(await songOnDisk(["bass-p"]), ALL_NAMES);
    // The bass wanted 8-bar loops; Live made 16-beat clips, which still fill the 32-beat sections twice. The b-scene holds an old pick.
    const live = new InMemoryAbletonAdapter({ clipBeats: () => 16 });
    await live.createAudioTrack("kit [mate]");
    const t = await live.createAudioTrack("p bass [mate]");
    await live.createAudioTrack("strat [mate]");
    await live.createAudioClip(t, 0, "/dl/bass-p:a.wav");
    await live.setClipName(t, 0, "a · bass-p:a [mate]");
    await live.createAudioClip(t, 1, "/dl/old-pick.wav");
    await live.duplicateToArrangement(t, 0, 0);
    const st = dawStatus(song, await live.getSnapshot());
    expect(st.slots.find((s) => s.slotId === "bass-p:a")).toMatchObject({ state: "in-live", lengthBeats: 16, expectedBeats: 32 });
    expect(st.slots.find((s) => s.slotId === "bass-p:b")?.state).toBe("stale");
    expect(st.steps.filter((s) => s.type !== "createLocator")).toEqual([
      { type: "replaceClip", partId: "bass-p", slotId: "bass-p:b", track: t, scene: 1, path: "/dl/bass-p:b.wav", name: "b · bass-p:b [mate]" },
      { type: "placeClip", partId: "bass-p", slotId: "bass-p:a", track: t, scene: 0, atBeat: 16 },
      { type: "placeClip", partId: "bass-p", slotId: "bass-p:a", track: t, scene: 0, atBeat: 64 },
      { type: "placeClip", partId: "bass-p", slotId: "bass-p:a", track: t, scene: 0, atBeat: 80 },
    ]);
    const a = st.placements.filter((p) => p.slotId === "bass-p:a");
    expect(a.map((p) => [p.occurrence, p.repeat, p.atBeat, p.placed])).toEqual([
      [0, 0, 0, true],
      [0, 1, 16, false],
      [2, 0, 64, false],
      [2, 1, 80, false],
    ]);
    expect(fullyArranged(st)).toBe(false);
  });

  test("a clip that does not divide the section fills the tail with one more copy, trimmed to the section's end", async () => {
    const song = withLiveNames(await songOnDisk(["bass-p"]), { "bass-p": "p bass [mate]" });
    const live = new InMemoryAbletonAdapter({ clipBeats: () => 24 });
    const t = await live.createAudioTrack("p bass [mate]");
    await live.createAudioClip(t, 0, "/dl/bass-p:a.wav");
    await live.setClipName(t, 0, "a · bass-p:a [mate]");
    const st = dawStatus(song, await live.getSnapshot());
    // Each 32-beat a-section: a full 24-beat copy, then 8 beats of a second copy. Trim follows its own place.
    expect(st.steps.filter((s) => s.type === "placeClip" || s.type === "trimArrangementClip").map((s) => (s.type === "placeClip" ? ["place", s.atBeat] : s.type === "trimArrangementClip" ? ["trim", s.atBeat, s.endBeat] : null))).toEqual([
      ["place", 0],
      ["place", 24],
      ["trim", 24, 32],
      ["place", 64],
      ["place", 88],
      ["trim", 88, 96],
    ]);
    expect(st.placements.filter((p) => p.slotId === "bass-p:a").map((p) => [p.atBeat, p.placed, p.trimmed])).toEqual([
      [0, false, undefined],
      [24, false, false],
      [64, false, undefined],
      [88, false, false],
    ]);
    expect(st.notes.some((n) => /24 beats, the plan wanted 32/.test(n))).toBe(true);

    // A clip longer than the section gets one copy, trimmed.
    const long = new InMemoryAbletonAdapter({ clipBeats: () => 48 });
    const lt = await long.createAudioTrack("p bass [mate]");
    await long.createAudioClip(lt, 0, "/dl/bass-p:a.wav");
    await long.setClipName(lt, 0, "a · bass-p:a [mate]");
    await long.duplicateToArrangement(lt, 0, 0);
    const ls = dawStatus(song, await long.getSnapshot());
    expect(ls.steps.filter((s) => s.type === "trimArrangementClip")).toEqual([
      { type: "trimArrangementClip", partId: "bass-p", slotId: "bass-p:a", track: lt, atBeat: 0, endBeat: 32 },
      { type: "trimArrangementClip", partId: "bass-p", slotId: "bass-p:a", track: lt, atBeat: 64, endBeat: 96 },
    ]);
    expect(ls.placements.find((p) => p.slotId === "bass-p:a" && p.atBeat === 0)).toMatchObject({ placed: true, trimmed: false });
    expect(ls.steps.filter((s) => s.type === "placeClip").map((s) => (s.type === "placeClip" ? s.atBeat : null))).toEqual([64]);
  });

  test("a form with more sections than scenes is reported, not attempted", async () => {
    const base = await songOnDisk(["bass-p"]);
    const song = withLiveNames(base, { "bass-p": "p bass [mate]" });
    const snap = await new InMemoryAbletonAdapter().getSnapshot();
    snap.tracks = [{ index: 0, name: "p bass [mate]", kind: "audio", mute: false, solo: false, arm: false, volume: 0.85, clipSlots: [{ index: 0, clip: null }], arrangementClips: [] }];
    const st = dawStatus(song, snap);
    expect(st.slots.find((s) => s.slotId === "bass-p:b")?.state).toBe("no-scene");
    expect(st.notes[0]).toMatch(/add a scene in Live/);
    expect(st.steps.filter((s) => s.type === "importClip")).toHaveLength(1);
  });
});

describe("dawStatus removes", () => {
  test("a built song has nothing to do; a re-pick deletes every old copy before the new ones go in", async () => {
    const { song, live, track } = await builtBass();
    expect(dawStatus(song, await live.getSnapshot()).steps).toEqual([]);
    const repicked: Song = {
      ...song,
      plan: { ...song.plan, slots: song.plan.slots.map((s) => (s.id === "bass-p:a" ? { ...s, pickedUuid: "new", resolved: { soundUuid: "new", fileName: "new.wav", localPath: "/dl/new.wav" } } : s)) },
    };
    const st = dawStatus(repicked, await live.getSnapshot());
    expect(st.slots.find((s) => s.slotId === "bass-p:a")?.state).toBe("stale");
    expect(st.steps.map((s) => s.type)).toEqual(["replaceClip", "deleteArrangementClip", "deleteArrangementClip", "deleteArrangementClip", "deleteArrangementClip"]);
    expect(st.steps.filter((s) => s.type === "deleteArrangementClip")).toEqual(
      [0, 16, 64, 80].map((atBeat) => ({ type: "deleteArrangementClip", track, atBeat, name: "a · bass-p:a [mate]", path: "/dl/bass-p:a.wav" })),
    );
    // The new copies wait for the import; the b copies are untouched.
    expect(st.steps.some((s) => s.type === "placeClip")).toBe(false);
  });

  test("a rested occurrence loses its copies; a shorter form loses everything past its end", async () => {
    const { song, live, track } = await builtBass();
    const rested: Song = { ...song, plan: { ...song.plan, placements: song.plan.placements.filter((p) => !(p.slotId === "bass-p:a" && p.occurrence === 2)) } };
    const session = await live.getSnapshot();
    expect(stepsOf(rested, session, "deleteArrangementClip")).toEqual([
      { type: "deleteArrangementClip", track, atBeat: 64, name: "a · bass-p:a [mate]", path: "/dl/bass-p:a.wav" },
      { type: "deleteArrangementClip", track, atBeat: 80, name: "a · bass-p:a [mate]", path: "/dl/bass-p:a.wav" },
    ]);
    expect(dawStatus(rested, session).placements.filter((p) => p.slotId === "bass-p:a")).toHaveLength(2);

    const shorter: Song = {
      ...song,
      template: { ...song.template, form: "a8 b8" },
      plan: { ...song.plan, timeline: song.plan.timeline.slice(0, 2), placements: song.plan.placements.filter((p) => p.occurrence < 2) },
    };
    expect(stepsOf(shorter, session, "deleteArrangementClip").map((s) => (s.type === "deleteArrangementClip" ? s.atBeat : null))).toEqual([64, 80, 96, 112]);
    expect(stepsOf(shorter, session, "placeClip")).toEqual([]);
  });

  test("a slot the part no longer plays anywhere loses its session clip too", async () => {
    const { song, live, track } = await builtBass();
    const dropped: Song = {
      ...song,
      plan: { ...song.plan, slots: song.plan.slots.filter((s) => s.id !== "bass-p:b"), placements: song.plan.placements.filter((p) => p.slotId !== "bass-p:b") },
    };
    const st = dawStatus(dropped, await live.getSnapshot());
    expect(st.steps.filter((s) => s.type === "removeClip")).toEqual([{ type: "removeClip", track, scene: 1, name: "b · bass-p:b [mate]", path: "/dl/bass-p:b.wav" }]);
    expect(st.steps.filter((s) => s.type === "deleteArrangementClip").map((s) => (s.type === "deleteArrangementClip" ? s.atBeat : null))).toEqual([32, 48, 96, 112]);
    // Order: session clip removal before arrangement deletes, both after any import.
    expect(st.steps.map((s) => s.type)).toEqual(["removeClip", "deleteArrangementClip", "deleteArrangementClip", "deleteArrangementClip", "deleteArrangementClip"]);
  });

  test("copies of a slot whose session clip is not in Live yet are left alone: they cannot be judged", async () => {
    const { song, live, track } = await builtBass();
    await live.deleteClip(track, 0);
    const st = dawStatus(song, await live.getSnapshot());
    expect(st.steps.map((s) => s.type)).toEqual(["importClip"]);
    expect(st.placements.filter((p) => p.slotId === "bass-p:a").every((p) => !p.placed)).toBe(true);
  });

  test("a retired track is deleted last, highest index first; a name in use or already gone is not", async () => {
    const { song, live } = await builtBass();
    await live.createAudioTrack("old keys [mate]");
    await live.createAudioTrack("old horns [mate]");
    const retired: Song = { ...song, plan: { ...song.plan, retiredTracks: ["old keys [mate]", "old horns [mate]", "p bass [mate]", "long gone [mate]"] } };
    const st = dawStatus(retired, await live.getSnapshot());
    // The set: the drummer's 4 tracks, then kit, bass and strat at 4-6, then the two retired ones.
    expect(st.steps.slice(-2)).toEqual([
      { type: "deleteTrack", track: 8, name: "old horns [mate]" },
      { type: "deleteTrack", track: 7, name: "old keys [mate]" },
    ]);
    expect(st.steps).toHaveLength(2);
    expect(st.tracks.filter((t) => t.state === "retired")).toEqual([
      { partId: null, name: "old keys [mate]", index: 7, state: "retired" },
      { partId: null, name: "old horns [mate]", index: 8, state: "retired" },
    ]);
    expect(fullyArranged(st)).toBe(false);
  });

  test("the drummer's clips on a mate track, and other [mate] tracks, are never touched", async () => {
    const { song, live, track } = await builtBass();
    const other = await live.createAudioTrack("other song [mate]");
    await live.createAudioClip(other, 0, "/dl/other.wav");
    await live.setClipName(other, 0, "a · other [mate]");
    await live.duplicateToArrangement(other, 0, 0);
    const session = await live.getSnapshot();
    session.tracks[track]!.arrangementClips.push(copy("my fill", 128, 4, "/drummer/fill.wav"));
    const st = dawStatus(song, session);
    expect(st.steps).toEqual([]);
    expect(st.notes).toEqual(["p bass [mate] has 1 clip mate did not make; left alone"]);
  });

  test("without the fork's Remote Script, removals and trims become notes and the build still counts as done", async () => {
    const { song, live } = await builtBass(24);
    const rested: Song = {
      ...song,
      plan: { ...song.plan, placements: song.plan.placements.filter((p) => !(p.slotId === "bass-p:a" && p.occurrence === 2)), retiredTracks: ["old keys [mate]"] },
    };
    await live.createAudioTrack("old keys [mate]");
    const session = await live.getSnapshot();
    session.tracks[5]!.arrangementClips[0]!.endTime = 40; // someone stretched a copy
    const full = dawStatus(rested, session);
    expect(full.steps.map((s) => s.type)).toEqual(["deleteArrangementClip", "deleteArrangementClip", "trimArrangementClip", "deleteTrack"]);
    const st = dawStatus(rested, session, { can: NO_CAPABILITIES });
    expect(st.steps).toEqual([]);
    expect(fullyArranged(st)).toBe(true);
    expect(st.notes).toEqual([
      "a · bass-p:a [mate]: Live made it 24 beats, the plan wanted 32; check its warp markers",
      "b · bass-p:b [mate]: Live made it 24 beats, the plan wanted 32; check its warp markers",
      "2 old copies on p bass [mate] need the fork's Remote Script to delete (delete_arrangement_clip); cut them by hand",
      "1 copy on p bass [mate] overruns the section; trimming needs the fork's Remote Script (set_arrangement_clip_end)",
      'track "old keys [mate]" is retired; deleting it needs the fork\'s Remote Script (delete_track)',
    ]);
  });
});
