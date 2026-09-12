import { describe, expect, test } from "bun:test";
import type { Song } from "@aibleton/protocol";
import { dawStatus, fullyArranged } from "@aibleton/protocol";
import { silentLogger } from "../src/log.ts";
import { InMemoryAbletonAdapter } from "../src/ports/ableton/stub.ts";
import { arrangeSong, describeStep, underDir } from "../src/songwriting/arrange.ts";
import { fixtureSong } from "./helpers/song.ts";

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

function deps(live: InMemoryAbletonAdapter, over: Partial<Parameters<typeof arrangeSong>[1]> = {}) {
  /** Every bookkeeping callback, in order: `["created", partId, liveName]` or `["deleted", liveName]`. */
  const progress: string[][] = [];
  const snapshots: number[] = [];
  return {
    deps: {
      ableton: live,
      log: silentLogger,
      signal: new AbortController().signal,
      onTrackCreated: async (partId: string, liveName: string) => void progress.push(["created", partId, liveName]),
      onTrackDeleted: async (liveName: string) => void progress.push(["deleted", liveName]),
      onSnapshot: () => void snapshots.push(1),
      userPrompt: "play something funky",
      ...over,
    },
    progress,
    snapshots,
  };
}

describe("arrangeSong", () => {
  test("first run: tempo, tracks, clips, copies and locators, then nothing is left", async () => {
    const song = await songOnDisk();
    const live = new InMemoryAbletonAdapter({ clipBeats: (p) => (p.includes("bass") ? 32 : 16) });
    const { deps: d, progress } = deps(live);
    const out = await arrangeSong(song, d);
    const calls = live.calls.slice();

    expect(out.failed).toEqual([]);
    expect(fullyArranged(out.status)).toBe(true);
    expect(out.song.plan.tracks.map((t) => t.liveName)).toEqual(["kit [mate]", "p bass [mate]", "strat [mate]"]);
    // Track names land on the song as they are created, so a crash mid-way loses nothing.
    expect(progress).toEqual([
      ["created", "drums-kit", "kit [mate]"],
      ["created", "bass-p", "p bass [mate]"],
      ["created", "guitar-strat", "strat [mate]"],
    ]);

    const snap = await live.getSnapshot();
    expect(snap.transport.tempo).toBe(song.plan.bpm);
    expect(snap.tracks.slice(4).map((t) => [t.name, t.kind])).toEqual([
      ["kit [mate]", "audio"],
      ["p bass [mate]", "audio"],
      ["strat [mate]", "audio"],
    ]);
    const bass = snap.tracks[5]!;
    expect(bass.clipSlots.slice(0, 2).map((s) => [s.clip?.name, s.clip?.filePath])).toEqual([
      ["a · bass-p:a [mate]", "/dl/bass-p:a.wav"],
      ["b · bass-p:b [mate]", "/dl/bass-p:b.wav"],
    ]);
    // 32-beat bass clips: one per 32-beat section. 16-beat guitar clips: two.
    expect(bass.arrangementClips.map((c) => [c.name, c.startTime])).toEqual([
      ["a · bass-p:a [mate]", 0],
      ["b · bass-p:b [mate]", 32],
      ["a · bass-p:a [mate]", 64],
      ["b · bass-p:b [mate]", 96],
    ]);
    expect(snap.tracks[6]!.arrangementClips.map((c) => c.startTime)).toEqual([0, 16, 32, 48, 64, 80, 96, 112]);
    expect(snap.locators).toEqual([
      { name: "a1", time: 0 },
      { name: "b1", time: 32 },
      { name: "a2", time: 64 },
      { name: "b2", time: 96 },
    ]);
    // Every call carried the request text for the server's telemetry field.
    expect(calls.every((c) => c.ctx?.userPrompt === "play something funky")).toBe(true);
    // The drummer's own tracks were never touched.
    expect(calls.filter((c) => typeof c.args[0] === "number" && (c.args[0] as number) < 4)).toEqual([]);

    // A second run is a no-op.
    const again = await arrangeSong(out.song, deps(live).deps);
    expect(again.applied).toEqual([]);
    expect(again.failed).toEqual([]);
  });

  test("a clip that does not divide its section is placed once more and trimmed to the section's end", async () => {
    const live = new InMemoryAbletonAdapter({ clipBeats: () => 24 });
    const out = await arrangeSong(await songOnDisk(["bass-p"]), deps(live).deps);
    expect(out.failed).toEqual([]);
    expect(fullyArranged(out.status)).toBe(true);
    const bass = (await live.getSnapshot()).tracks[5]!;
    // Each 32-beat section: a whole 24-beat copy then an 8-beat one, and nothing bleeding into the next section.
    expect(bass.arrangementClips.map((c) => [c.startTime, c.endTime])).toEqual([
      [0, 24],
      [24, 32],
      [32, 56],
      [56, 64],
      [64, 88],
      [88, 96],
      [96, 120],
      [120, 128],
    ]);
    expect(out.applied.filter((s) => s.type === "trimArrangementClip").map(describeStep)).toEqual([
      "trim bass-p:a at beat 24 to end at 32",
      "trim bass-p:b at beat 56 to end at 64",
      "trim bass-p:a at beat 88 to end at 96",
      "trim bass-p:b at beat 120 to end at 128",
    ]);
    expect(out.status.placements.filter((p) => p.trimmed !== undefined).every((p) => p.trimmed)).toBe(true);
  });

  test("only what is on disk goes in; a later run adds the rest without touching what is there", async () => {
    const live = new InMemoryAbletonAdapter();
    const first = await arrangeSong(await songOnDisk(["bass-p"]), deps(live).deps);
    expect(first.status.slots.filter((s) => s.state === "in-live").map((s) => s.slotId)).toEqual(["bass-p:a", "bass-p:b"]);
    expect(first.status.slots.filter((s) => s.state === "waiting")).toHaveLength(4);
    const callsAfterFirst = live.calls.length;

    // The guitar lands: same song, its tracks already named.
    const later = await songOnDisk(["bass-p", "guitar-strat"]);
    const merged: Song = { ...later, plan: { ...later.plan, tracks: first.song.plan.tracks } };
    const second = await arrangeSong(merged, deps(live).deps);
    expect(second.failed).toEqual([]);
    expect(second.applied.map(describeStep).filter((s) => s.startsWith("import"))).toEqual([
      "import guitar-strat:a into track 6 scene 0",
      "import guitar-strat:b into track 6 scene 1",
    ]);
    expect(second.applied.some((s) => s.type === "createTrack" || s.type === "setTempo")).toBe(false);
    expect(live.calls.slice(callsAfterFirst).filter((c) => c.method !== "getSnapshot").every((c) => c.args[0] === 6)).toBe(true);
  });

  test("a re-pick replaces the scene's clip and deletes every old copy before placing the new ones", async () => {
    const live = new InMemoryAbletonAdapter();
    const song = await songOnDisk(["bass-p"]);
    const first = await arrangeSong(song, deps(live).deps);
    const repicked: Song = {
      ...first.song,
      plan: {
        ...first.song.plan,
        slots: first.song.plan.slots.map((s) => (s.id === "bass-p:a" ? { ...s, pickedUuid: "uuid-new", resolved: { soundUuid: "uuid-new", fileName: "new.wav", localPath: "/dl/new.wav" } } : s)),
      },
    };
    const second = await arrangeSong(repicked, deps(live, { isMateFile: underDir("/dl") }).deps);
    expect(second.failed).toEqual([]);
    expect(second.applied.map((s) => s.type)).toEqual([
      "replaceClip",
      "deleteArrangementClip",
      "deleteArrangementClip",
      "deleteArrangementClip",
      "deleteArrangementClip",
      "placeClip",
      "placeClip",
      "placeClip",
      "placeClip",
    ]);
    expect(live.calls.filter((c) => c.method === "deleteArrangementClip").map((c) => c.args)).toEqual([
      [5, 0, "a · bass-p:a [mate]"],
      [5, 16, "a · bass-p:a [mate]"],
      [5, 64, "a · bass-p:a [mate]"],
      [5, 80, "a · bass-p:a [mate]"],
    ]);
    const bass = (await live.getSnapshot()).tracks[5]!;
    expect(bass.clipSlots[0]!.clip?.filePath).toBe("/dl/new.wav");
    expect(bass.arrangementClips.filter((c) => c.filePath === "/dl/new.wav").map((c) => c.startTime)).toEqual([0, 16, 64, 80]);
    expect(bass.arrangementClips.some((c) => c.filePath === "/dl/bass-p:a.wav")).toBe(false);
    expect(fullyArranged(second.status)).toBe(true);
  });

  test("a rested occurrence is taken out and a dropped slot's session clip with it; the next run is a no-op", async () => {
    const live = new InMemoryAbletonAdapter();
    const first = await arrangeSong(await songOnDisk(["bass-p"]), deps(live).deps);
    const edited: Song = {
      ...first.song,
      plan: {
        ...first.song.plan,
        slots: first.song.plan.slots.filter((s) => s.id !== "bass-p:b"),
        placements: first.song.plan.placements.filter((p) => p.slotId !== "bass-p:b" && !(p.slotId === "bass-p:a" && p.occurrence === 2)),
      },
    };
    const second = await arrangeSong(edited, deps(live, { isMateFile: underDir("/dl") }).deps);
    expect(second.failed).toEqual([]);
    // Deletes follow the track's timeline, whichever slot a copy belongs to.
    expect(second.applied.map(describeStep)).toEqual([
      'remove "b · bass-p:b [mate]" from track 5 scene 1',
      'delete copy "b · bass-p:b [mate]" at beat 32 on track 5',
      'delete copy "b · bass-p:b [mate]" at beat 48 on track 5',
      'delete copy "a · bass-p:a [mate]" at beat 64 on track 5',
      'delete copy "a · bass-p:a [mate]" at beat 80 on track 5',
      'delete copy "b · bass-p:b [mate]" at beat 96 on track 5',
      'delete copy "b · bass-p:b [mate]" at beat 112 on track 5',
    ]);
    const bass = (await live.getSnapshot()).tracks[5]!;
    expect(bass.clipSlots[1]!.clip).toBeNull();
    expect(bass.arrangementClips.map((c) => c.startTime)).toEqual([0, 16]);
    expect(fullyArranged(second.status)).toBe(true);
    expect((await arrangeSong(second.song, deps(live).deps)).applied).toEqual([]);
  });

  test("a retired track is deleted and forgotten by the song; a delete round then a create round converge", async () => {
    const live = new InMemoryAbletonAdapter();
    await live.createAudioTrack("old keys [mate]");
    const song = await songOnDisk(["bass-p"]);
    const { deps: d, progress } = deps(live);
    const out = await arrangeSong({ ...song, plan: { ...song.plan, retiredTracks: ["old keys [mate]"] } }, d);
    expect(out.failed).toEqual([]);
    // The retired track (index 4) went last in its round, after the three new tracks, which then all dropped one index.
    const types = out.applied.map((s) => s.type);
    expect(types.indexOf("deleteTrack")).toBeGreaterThan(types.lastIndexOf("createTrack"));
    expect(types.indexOf("deleteTrack")).toBeLessThan(types.indexOf("importClip"));
    expect(live.calls.filter((c) => c.method === "deleteTrack").map((c) => c.args)).toEqual([[4]]);
    expect(out.song.plan.retiredTracks).toEqual([]);
    expect(progress.filter((p) => p[0] === "deleted")).toEqual([["deleted", "old keys [mate]"]]);
    expect(progress.filter((p) => p[0] === "created")).toHaveLength(3);
    const snap = await live.getSnapshot();
    expect(snap.tracks.map((t) => t.name).slice(4)).toEqual(["kit [mate]", "p bass [mate]", "strat [mate]"]);
    expect(out.status.tracks.map((t) => [t.index, t.state])).toEqual([
      [4, "in-live"],
      [5, "in-live"],
      [6, "in-live"],
    ]);
    expect(fullyArranged(out.status)).toBe(true);
    expect(out.status.slots.filter((s) => s.state === "in-live")).toHaveLength(2);
  });

  test("a clip delete is refused when the clip's file is not one mate downloaded", async () => {
    const live = new InMemoryAbletonAdapter();
    const first = await arrangeSong(await songOnDisk(["bass-p"]), deps(live).deps);
    // Two stray mate-named copies: one of a file from the downloads dir, one from elsewhere.
    await live.createAudioClip(5, 2, "/dl/stray.wav");
    await live.setClipName(5, 2, "a · stray [mate]");
    await live.duplicateToArrangement(5, 2, 200);
    await live.createAudioClip(5, 3, "/elsewhere/theirs.wav");
    await live.setClipName(5, 3, "a · theirs [mate]");
    await live.duplicateToArrangement(5, 3, 300);
    const isMateFile = underDir("/dl");
    expect(isMateFile("/dl/x.wav")).toBe(true);
    expect(isMateFile("/dl/../etc/passwd")).toBe(false);
    expect(isMateFile("/dlx/x.wav")).toBe(false);

    const second = await arrangeSong(first.song, deps(live, { isMateFile }).deps);
    expect(second.applied.map(describeStep)).toEqual(['remove "a · stray [mate]" from track 5 scene 2', 'delete copy "a · stray [mate]" at beat 200 on track 5']);
    expect(second.failed.map((f) => [describeStep(f.step), f.error])).toEqual([
      ['remove "a · theirs [mate]" from track 5 scene 3', 'refused: clip "a · theirs [mate]" plays /elsewhere/theirs.wav, which mate did not download'],
      ['delete copy "a · theirs [mate]" at beat 300 on track 5', 'refused: copy "a · theirs [mate]" at beat 300 plays /elsewhere/theirs.wav, which mate did not download'],
    ]);
    const bass = (await live.getSnapshot()).tracks[5]!;
    expect(bass.clipSlots[3]!.clip?.filePath).toBe("/elsewhere/theirs.wav");
    expect(bass.arrangementClips.some((c) => c.startTime === 300)).toBe(true);
    expect(bass.arrangementClips.some((c) => c.startTime === 200)).toBe(false);
  });

  test("a failing step is reported and stops further rounds; the next run resumes", async () => {
    const live = new InMemoryAbletonAdapter();
    const song = await songOnDisk(["bass-p"]);
    const original = live.createAudioClip.bind(live);
    let fail = true;
    live.createAudioClip = async (track, slot, path, ctx) => {
      if (fail && path.endsWith("bass-p:b.wav")) throw new Error("Error creating audio clip: Live said no");
      return original(track, slot, path, ctx);
    };
    const first = await arrangeSong(song, deps(live).deps);
    expect(first.failed.map((f) => [describeStep(f.step), f.error])).toEqual([["import bass-p:b into track 5 scene 1", "Error creating audio clip: Live said no"]]);
    // The round finished (the a-clip went in) but placements waited for the next look.
    expect(first.status.slots.map((s) => s.state)).toEqual(["waiting", "waiting", "in-live", "pending", "waiting", "waiting"]);
    expect(first.status.steps.some((s) => s.type === "placeClip")).toBe(true);

    fail = false;
    const second = await arrangeSong(first.song, deps(live).deps);
    expect(second.failed).toEqual([]);
    expect(fullyArranged(second.status)).toBe(true);
  });

  test("an aborted request stops before the next step", async () => {
    const live = new InMemoryAbletonAdapter();
    const controller = new AbortController();
    controller.abort();
    const out = await arrangeSong(await songOnDisk(), deps(live, { signal: controller.signal }).deps);
    expect(out.applied).toEqual([]);
    expect(live.calls.filter((c) => c.method !== "getSnapshot")).toEqual([]);
    expect(dawStatus(out.song, await live.getSnapshot()).steps.length).toBeGreaterThan(0);
  });
});
