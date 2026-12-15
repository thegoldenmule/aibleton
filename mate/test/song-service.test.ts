import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldSongLog, slotDownloaded, type BandLogEntry, type Song } from "@aibleton/protocol";
import { ScriptedBriefer } from "../src/songwriting/briefer/index.ts";
import { defaultBrief } from "../src/songwriting/briefer/scripted.ts";
import { BANDS_PER_NEW_GENRE } from "../src/songwriting/compose.ts";
import { BannedPackError } from "../src/songwriting/resolve.ts";
import { LinkedSoundError, NoActiveSongError, NothingToRedoError, NothingToUndoError, SongAlreadyActiveError } from "../src/songwriting/service.ts";
import type { Activity } from "@aibleton/protocol";
import { FakeSplice } from "./helpers/fakes.ts";
import { FakeSongwriting, seedLibrary, songServiceHarness } from "./helpers/song-service.ts";
import { fixtureBan, fixtureTemplate } from "./helpers/song.ts";

/** Lets anything already scheduled run before we assert on it. */
const tick = () => new Promise((r) => setTimeout(r, 0));

const never = new AbortController().signal;

async function ready(opts: Parameters<typeof songServiceHarness>[0] = {}) {
  const h = songServiceHarness(opts);
  await seedLibrary(h);
  return h;
}

describe("announce", () => {
  test("only the route's compose writes the drummer's line; the loop's would say it twice", async () => {
    const h = await ready();
    // The loop path: recordCommand already put the request in the conversation.
    await h.service.compose({ text: "something funky", signal: never });
    expect(h.store.getTranscript().filter((t) => t.kind === "compose")).toHaveLength(0);

    h.service.clearActive();
    await h.service.compose({ text: "something else", signal: never, announce: true });
    expect(h.store.getTranscript().filter((t) => t.kind === "compose").map((t) => t.text)).toEqual(["something else"]);
  });
});

describe("SongService.compose", () => {
  test("saves the song, makes it active and searches Splice for every slot", async () => {
    const h = await ready();
    const { song, resolveError } = await h.service.compose({ text: "something funky", signal: never });

    expect(resolveError).toBeUndefined();
    expect(song.plan.slots.every((s) => s.candidates.length > 0 && s.pickedUuid !== null)).toBe(true);
    // Same song everywhere: what the caller got, what is on disk, and what the app renders.
    expect(await h.songs.get(song.id)).toEqual(song);
    expect(h.store.getSong()).toEqual(song);
    expect(h.service.current()).toEqual(song);
  });

  test("a search that finds nothing costs candidates, not the song", async () => {
    const h = await ready({ splice: new FakeSplice() });
    const { song, resolveError } = await h.service.compose({ text: "something funky", signal: never });

    expect(resolveError).toBeUndefined();
    expect(song.plan.slots.every((s) => s.candidates.length === 0)).toBe(true);
    expect(h.store.getSong()?.id).toBe(song.id);
  });

  test("an abort part way through the search leaves the song saved and active", async () => {
    const fake = new FakeSongwriting();
    const h = await ready({ splice: fake.splice, ableton: fake.ableton });
    const controller = new AbortController();

    fake.hold();
    const composing = h.service.compose({ text: "something funky", signal: controller.signal });
    await fake.waitForHold();
    // The brief is done and the song is already active; only the search is in flight.
    const active = h.store.getSong();
    expect(active).not.toBeNull();
    controller.abort();
    fake.release();

    const { song, resolveError } = await composing;
    expect(resolveError).toBe("aborted");
    expect(song.id).toBe(active!.id);
    expect(await h.songs.get(song.id)).not.toBeNull();
    expect(h.store.getSong()?.id).toBe(song.id);
  });

  test("a second compose is refused while a song is active, unless it says to replace it", async () => {
    const h = await ready();
    const first = (await h.service.compose({ text: "first", signal: never })).song;

    await expect(h.service.compose({ text: "second", signal: never })).rejects.toBeInstanceOf(SongAlreadyActiveError);
    expect(h.store.getSong()?.id).toBe(first.id);
    // Nothing half-written: the refused compose never reached the briefer.
    expect(h.briefer.calls).toHaveLength(1);

    const second = (await h.service.compose({ text: "second", signal: never, replaceActive: true })).song;
    expect(second.id).not.toBe(first.id);
    expect(h.store.getSong()?.id).toBe(second.id);
    expect(await h.songs.get(first.id)).not.toBeNull();
  });
});

describe("SongService.compose based on a linked sound", () => {
  const LINK = `https://splice.com/sounds/sample/${"c2".repeat(32)}/origin`;

  test("the link is looked up first and the trail says what it turned out to be", async () => {
    const splice = new FakeSplice();
    splice.linked.set(LINK, {
      uuid: "59f4bc17-1008-42f3-805d-85db907c2e01",
      fileName: "OS_UMS_133_songstarter_closure_C#m.wav",
      bpm: 133,
      key: { root: "C#", mode: "minor" },
      durationSec: 14.4,
      type: "loop",
      pack: "Origin Sound",
      packTitle: "under my skin - soulful rnb",
      tags: ["soul", "rnb"],
      url: LINK,
    });
    const h = await ready({ splice });
    await h.service.compose({ text: "a song on this", basedOn: LINK, signal: never });
    expect(splice.calls[0]).toEqual({ method: "lookupSound", args: [LINK] });
    const step = h.store.getTranscript().find((t) => t.kind === "step" && t.text.startsWith("looked up the linked sound"));
    expect(step?.text).toBe("looked up the linked sound: OS_UMS_133_songstarter_closure_C#m.wav");
    expect(step?.fields).toContainEqual({ label: "from", value: "Origin Sound — under my skin - soulful rnb" });
  });

  test("a link that names no sound stops the compose before any model call: no song built on a guess", async () => {
    const h = await ready({ splice: new FakeSplice() });
    await expect(h.service.compose({ text: "a song on this", basedOn: LINK, signal: never })).rejects.toBeInstanceOf(LinkedSoundError);
    expect(h.briefer.calls).toHaveLength(0);
    expect(h.store.getSong()).toBeNull();

    const down = new FakeSplice();
    down.lookupSound = async () => {
      throw new Error("HTTP 503");
    };
    const h2 = await ready({ splice: down });
    await expect(h2.service.compose({ text: "a song on this", basedOn: LINK, signal: never })).rejects.toThrow("HTTP 503");
    expect(h2.briefer.calls).toHaveLength(0);
  });
});

describe("SongService.compose built on the linked songstarter (fixture Splice)", () => {
  /** The Origin Sound link that started all this; the fixture stub answers it from `linked.json`. */
  const ORIGIN = "https://splice.com/sounds/sample/c25391e1492d01ef0889bca60f342b7dd69b18512c1dd24a6c5b8522fe54f58c/origin-sound-rnb-soul-rnb-neo-soul-sample";
  const UUID = "59f4bc17-1008-42f3-805d-85db907c2e01";
  const anchorPart = "full-mix-songstarter";

  test("the song is built on the sound: its own part, its tempo and key, picked on it after the search", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mate-anchor-"));
    const h = await ready({ dir });
    const { song } = await h.service.compose({ text: `I want a song based on ${ORIGIN}`, basedOn: ORIGIN, signal: never });

    expect(song.request.anchor).toMatchObject({ uuid: UUID, bpm: 133, bars: 8, genres: ["soul", "rnb", "neo soul"] });
    expect(song.brief.anchor).toEqual({ partId: anchorPart });
    expect(song.band.parts[0]).toMatchObject({ id: anchorPart, role: "full mix" });
    expect([song.plan.bpm, song.plan.key]).toEqual([133, { root: "C#", mode: "minor" }]);
    const mine = song.plan.slots.filter((s) => s.partId === anchorPart);
    expect(mine.length).toBeGreaterThan(0);
    for (const slot of mine) {
      expect(slot.pickedUuid).toBe(UUID);
      expect(slot.candidates[0]!.uuid).toBe(UUID);
    }
    // It plays everywhere but the one breakdown of the form written for its genre.
    const quietest = song.plan.timeline.filter((s) => (song.template.sections[s.label]?.intensity ?? 1) < 0.5);
    expect(song.plan.placements.filter((p) => p.partId === anchorPart)).toHaveLength(song.plan.timeline.length - quietest.length);
    expect(quietest.length).toBeLessThanOrEqual(1);

    // The opening line carries the anchor: the log is the truth, and a replay rebuilds it.
    const log = await h.songs.log(song.id);
    expect(log[0]!.event.type).toBe("song.composed");
    expect(log[0]!.event.type === "song.composed" && log[0]!.event.song.request.anchor?.uuid).toBe(UUID);
    expect(foldSongLog(log).song).toEqual(song);
    const reopened = songServiceHarness({ dir });
    expect(await reopened.songs.get(song.id)).toEqual(song);
  });

  test("no saved band plays the sound's genre, so one is staffed before the brief, which is asked once", async () => {
    const h = await ready();
    await h.service.compose({ text: "a song on this", basedOn: ORIGIN, signal: never });
    expect(h.briefer.calls).toHaveLength(1);
    expect(h.briefer.calls[0]!.anchor).toEqual({ sound: expect.objectContaining({ uuid: UUID }), partId: anchorPart });
    expect(h.briefer.calls[0]!.band.metadata.genre).toBe("soul");
    const trail = h.store.getTranscript().filter((t) => t.kind === "step").map((t) => t.text);
    expect(trail.indexOf("no saved band plays soul, the linked sound's genre")).toBeLessThan(trail.indexOf("asking the model what this song should be…"));
    expect(trail).toContain("gave the linked sound a part of its own: songstarter");
    const built = h.store.getTranscript().find((t) => t.text === "built the song on the linked sound");
    expect(built?.fields).toContainEqual({ label: "tempo", value: "133 bpm, taken from the sound" });
    expect(built?.fields).toContainEqual({ label: "key", value: "C# minor, taken from the sound" });
  });

  test("an empty band library is no obstacle, and costs no default band on top", async () => {
    const h = songServiceHarness();
    await h.templates.save(fixtureTemplate());
    const { song } = await h.service.compose({ text: "a song on this", basedOn: ORIGIN, signal: never });
    expect(song.band.metadata.genre).toBe("soul");
    expect((await h.bands.list()).every((b) => b.metadata.genre === "soul")).toBe(true);
  });

  test("undoing every edit keeps the pin, and a re-search does not lose it", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "a song on this", basedOn: ORIGIN, signal: never });
    const rested = await h.service.setPlacement(song, anchorPart, 0, false);
    const back = (await h.service.undo(rested)).song;
    expect(back).toEqual(song);
    const { song: searched } = await h.service.resolve(back, never);
    expect(searched.plan.slots.filter((s) => s.partId === anchorPart).every((s) => s.pickedUuid === UUID && s.candidates[0]!.uuid === UUID)).toBe(true);
  });

  test("a one-shot link is refused before any model call", async () => {
    const splice = new FakeSplice();
    splice.linked.set(ORIGIN, { uuid: UUID, fileName: "kick.wav", bpm: null, key: null, durationSec: 0.4, type: "oneshot", pack: "P", tags: ["kick"], url: ORIGIN });
    const h = await ready({ splice });
    await expect(h.service.compose({ text: "on this", basedOn: ORIGIN, signal: never })).rejects.toThrow("kick.wav is a one-shot, and a song can only be built on a loop");
    expect(h.briefer.calls).toHaveLength(0);
    expect(h.store.getSong()).toBeNull();
  });
});

describe("SongService new-genre detour", () => {
  test("the bands a new genre is rolled from reach the log as one commit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mate-compose-burst-"));
    const h = await ready({ dir, briefer: new ScriptedBriefer((input) => ({ ...defaultBrief(input), genres: ["gospel"] })) });
    // One call carrying all three, not three calls: the batch is what the log
    // commits whole, so the compose has to hand the burst over whole.
    const batches: number[] = [];
    const saveAll = h.bands.saveAll.bind(h.bands);
    h.bands.saveAll = async (bands) => {
      batches.push(bands.length);
      return saveAll(bands);
    };

    await h.service.compose({ text: "gospel please", signal: never });
    await h.bands.close();
    expect(batches).toEqual([BANDS_PER_NEW_GENRE]);

    const raw = await Bun.file(join(dir, "library", "bands.jsonl")).text();
    const log = raw
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as BandLogEntry);
    // The seeded funk band, then the three the detour rolled — contiguous, in
    // one run of `seq`, because they were one append. A crash between two of
    // them would otherwise leave a genre half staffed for good.
    const rolled = log.filter((e) => e.event.type === "band.saved" && e.event.band.metadata.genre === "gospel");
    expect(rolled).toHaveLength(BANDS_PER_NEW_GENRE);
    expect(rolled.map((e) => e.seq)).toEqual([2, 3, 4]);
    expect(log.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    // And the trail still reads one band at a time.
    expect(h.store.getTranscript().filter((t) => t.text.startsWith("rolled gospel band")).map((t) => t.text)).toEqual([
      "rolled gospel band 1 of 3",
      "rolled gospel band 2 of 3",
      "rolled gospel band 3 of 3",
    ]);
  });
});

describe("SongService active song", () => {
  test("requireActive throws until there is one, and clearActive gives it back", async () => {
    const h = await ready();
    expect(h.service.current()).toBeNull();
    expect(() => h.service.requireActive()).toThrow(NoActiveSongError);

    const song = (await h.service.compose({ text: "funky", signal: never })).song;
    expect(h.service.requireActive().id).toBe(song.id);

    expect(h.service.clearActive()?.id).toBe(song.id);
    expect(h.service.clearActive()).toBeNull();
    expect(() => h.service.requireActive()).toThrow(NoActiveSongError);
    // Cleared, not deleted.
    expect(await h.service.get(song.id)).not.toBeNull();
  });

  test("delete drops the song and clears it when it was the active one", async () => {
    const h = await ready();
    const song = (await h.service.compose({ text: "funky", signal: never })).song;
    expect(await h.service.delete(song.id)).toBe(true);
    expect(h.service.current()).toBeNull();
    expect(await h.service.delete(song.id)).toBe(false);
  });
});

describe("SongService.addPart", () => {
  test("saves and publishes the part, then searches only its slots, as an edit followed by a resolve", async () => {
    const h = await ready();
    const song = (await h.service.compose({ text: "funky", signal: never })).song;
    const picks = new Map(song.plan.slots.map((s) => [s.id, s.pickedUuid]));
    const calls = (h.splice as unknown as { calls: { args: unknown[] }[] }).calls;
    const before = calls.length;
    const seen: (Activity | null)[] = [];
    h.events.subscribe((e) => {
      if (e.type === "activity.changed") seen.push(e.activity);
    });

    const out = await h.service.addPart(song, { role: "keys", name: "Rhodes", brief: "warm rhodes chords", occurrences: [1, 3] }, never);
    expect(out.part.id).toBe("keys-rhodes");
    expect(out.failedSlotIds).toEqual([]);
    const slot = out.song.plan.slots.find((s) => s.id === "keys-rhodes:b")!;
    expect(slot.candidates.length).toBeGreaterThan(0);
    expect(slot.pickedUuid).toBe(slot.candidates[0]!.uuid);
    // Same song on disk and in the app.
    expect(await h.songs.get(song.id)).toEqual(out.song);
    expect(h.store.getSong()).toEqual(out.song);
    // Only the new slot was searched: every other pick is as it was, and every query was about keys.
    for (const s of out.song.plan.slots.filter((s) => s.partId !== "keys-rhodes")) expect(s.pickedUuid).toBe(picks.get(s.id)!);
    const queries = calls.slice(before).map((c) => String(c.args[0]));
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.every((q) => /keys|rhodes/i.test(q))).toBe(true);
    // The busy signal: the instant edit, then the search, then nothing.
    const kinds = seen.map((a) => a?.kind ?? null);
    expect(kinds[0]).toBe("edit");
    expect(kinds).toContain("resolve");
    expect(kinds.indexOf("resolve")).toBeGreaterThan(kinds.indexOf("edit"));
    expect(kinds.at(-1)).toBeNull();
    expect(seen.find((a) => a?.kind === "resolve")?.message).toBe("searching Splice for 1 slot");
  });

  test("a part that plays nowhere yet is saved with no slots and nothing is searched", async () => {
    const h = await ready();
    const song = (await h.service.compose({ text: "funky", signal: never })).song;
    const calls = (h.splice as unknown as { calls: unknown[] }).calls;
    const before = calls.length;
    const seen: string[] = [];
    h.events.subscribe((e) => {
      if (e.type === "activity.changed" && e.activity) seen.push(e.activity.kind);
    });
    const out = await h.service.addPart(song, { role: "fx", occurrences: [] }, never);
    expect(out.part.id).toBe("fx");
    expect(out.song.plan.slots).toEqual(song.plan.slots);
    expect(out.song.plan.tracks.at(-1)?.partId).toBe("fx");
    expect(calls.length).toBe(before);
    expect(seen).toEqual(["edit"]);
    expect(await h.songs.get(song.id)).toEqual(out.song);
  });

  test("a search that fails leaves the part in the song and names its slots", async () => {
    const h = await ready();
    const song = (await h.service.compose({ text: "funky", signal: never })).song;
    // Splice goes down between the compose and the add: the part still lands, its slots empty and named.
    const down = new FakeSplice();
    down.search = () => {
      throw new Error("splice down");
    };
    (h.service as unknown as { deps: { splice: unknown } }).deps.splice = down;
    const out = await h.service.addPart(song, { role: "keys" }, never);
    expect(out.failedSlotIds.length).toBeGreaterThan(0);
    expect(out.failedSlotIds.every((id) => id.startsWith("keys:"))).toBe(true);
    expect((await h.songs.get(song.id))?.plan.tracks.some((t) => t.partId === "keys")).toBe(true);
  });
});

describe("SongService.removePart", () => {
  test("retires the part's Live track on the saved song, so the next arrange deletes it", async () => {
    const h = await ready();
    const composed = (await h.service.compose({ text: "funky", signal: never })).song;
    const [first, second] = composed.plan.tracks;
    if (!first || !second) throw new Error("the fixture band has at least two parts");
    // As if arranged once: the first part has a track in Live, the second never got one.
    const arranged = await h.songs.append(composed.id, [{ type: "track.arranged", partId: first.partId, liveName: `${first.name} [mate]` }]);
    expect(arranged.plan.tracks.find((t) => t.partId === first.partId)?.liveName).toBe(`${first.name} [mate]`);

    const withoutFirst = await h.service.removePart(arranged, first.partId);
    expect(withoutFirst.plan.tracks.some((t) => t.partId === first.partId)).toBe(false);
    expect(withoutFirst.plan.retiredTracks).toEqual([`${first.name} [mate]`]);
    const withoutBoth = await h.service.removePart(withoutFirst, second.partId);
    expect(withoutBoth.plan.retiredTracks).toEqual([`${first.name} [mate]`]);
    // Same song on disk and in the app.
    expect(await h.songs.get(composed.id)).toEqual(withoutBoth);
    expect(h.store.getSong()).toEqual(withoutBoth);
  });
});

describe("SongService single-flight", () => {
  /** Two arranges of one song into a DAW with no delete would lay every clip twice. */
  test("a second operation on the same song waits for the first", async () => {
    const fake = new FakeSongwriting();
    const h = await ready({ splice: fake.splice, ableton: fake.ableton });
    const song: Song = (await h.service.compose({ text: "funky", signal: never })).song;

    fake.hold();
    const first = h.service.arrange(song, never);
    await fake.waitForHold();
    const mark = fake.started.length;

    const second = h.service.arrange(song, never);
    await tick();
    expect(fake.startedSince(mark)).toEqual([]);
    expect(fake.pendingCount()).toBe(1);

    fake.release();
    await Promise.all([first, second]);
    // It did run, once the first was done: nothing was dropped, only queued.
    expect(fake.startedSince(mark).length).toBeGreaterThan(0);
    // Adds only, and the second run found nothing left to add.
    expect((await second).applied).toEqual([]);
  });

  test("different songs are not held up by each other", async () => {
    const fake = new FakeSongwriting();
    const h = await ready({ splice: fake.splice, ableton: fake.ableton });
    const first = (await h.service.compose({ text: "funky", signal: never })).song;
    const second = (await h.service.compose({ text: "dusty", signal: never, replaceActive: true })).song;

    fake.hold();
    void h.service.arrange(first, never).catch(() => {});
    void h.service.arrange(second, never).catch(() => {});
    await fake.waitForHold(2);
    expect(fake.pendingCount()).toBe(2);
    fake.release();
  });
});

/** Waits, a tick at a time, for an announcement that lands off a file read. Bounded: a test never spins on its own. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await tick();
  expect(check()).toBe(true);
}

describe("SongService undo", () => {
  const labels = async (h: Awaited<ReturnType<typeof ready>>, id: string) => {
    const s = await h.service.history(id);
    return { undo: s.undo.map((e) => e.label), redo: s.redo.map((e) => e.label) };
  };

  test("compose records nothing: the opening and its search are the floor, not a step", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    expect(await h.service.history(song.id)).toEqual({ songId: song.id, undo: [], redo: [] });
    const state = await h.songs.state(song.id);
    expect(state.live).toEqual([]);
    // The opening line plus one line per slot searched, all under one step: undoing everything returns the searched song.
    expect(state.floor).toHaveLength(song.plan.slots.length);
    expect(state.floorSeq).toBe(1 + song.plan.slots.length);
    await expect(h.service.undo(song)).rejects.toBeInstanceOf(NothingToUndoError);
  });

  test("a pick and a placement are a step each, undone newest first and redone in order", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    const slot = song.plan.slots[0]!;
    const other = slot.candidates.find((c) => c.uuid !== slot.pickedUuid)!;
    const picked = await h.service.pick(song, slot.id, other.uuid);
    const rested = await h.service.setPlacement(picked, "bass-p", 1, false);
    expect(await labels(h, song.id)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`, "rested bass-p in 2"], redo: [] });

    const first = await h.service.undo(rested);
    expect(first.label).toBe("rested bass-p in 2");
    expect(first.song).toEqual(picked);
    // Saved and published like any edit.
    expect(await h.songs.get(song.id)).toEqual(picked);
    expect(h.store.getSong()).toEqual(picked);
    const second = await h.service.undo(first.song);
    expect(second.label).toBe(`picked ${other.fileName} for ${slot.id}`);
    expect(second.song).toEqual(song);
    expect(await labels(h, song.id)).toEqual({ undo: [], redo: ["rested bass-p in 2", `picked ${other.fileName} for ${slot.id}`] });
    await expect(h.service.undo(second.song)).rejects.toBeInstanceOf(NothingToUndoError);

    const redone = await h.service.redo(second.song);
    expect(redone.label).toBe(`picked ${other.fileName} for ${slot.id}`);
    expect(redone.song).toEqual(picked);
    expect(await labels(h, song.id)).toEqual({ undo: [`picked ${other.fileName} for ${slot.id}`], redo: ["rested bass-p in 2"] });
    // A new step forgets the redo side.
    await h.service.setPlacement(redone.song, "drums-kit", 0, false);
    expect((await labels(h, song.id)).redo).toEqual([]);
    await expect(h.service.redo(h.store.getSong()!)).rejects.toBeInstanceOf(NothingToRedoError);
    expect(h.store.getActivity()).toBeNull();
  });

  test("an edit that changes nothing is not a step: a part brought in where it already plays, a search that finds the same sounds", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    await h.service.setPlacement(song, "drums-kit", 0, true);
    await h.service.resolve(song, never);
    expect((await labels(h, song.id)).undo).toEqual([]);
  });

  test("a search that moves the picks is one step, and undoing it brings the old picks back", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    const slot = song.plan.slots.find((s) => s.candidates.some((c) => c.uuid === s.pickedUuid && c.pack !== ""))!;
    const pick = slot.candidates.find((c) => c.uuid === slot.pickedUuid)!;
    await h.bans.save(fixtureBan({ pack: pick.pack }));

    const { song: again } = await h.service.resolve(song, never);
    expect(again.plan.slots.find((s) => s.id === slot.id)!.pickedUuid).not.toBe(pick.uuid);
    expect((await labels(h, song.id)).undo).toEqual([expect.stringMatching(/^searched \d+ slots?$/)]);
    const { song: back } = await h.service.undo(again);
    expect(back.plan.slots.find((s) => s.id === slot.id)!.pickedUuid).toBe(pick.uuid);
  });

  test("adding a part is one step, search included; undo takes the part and its slots out, redo puts them back searched", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    // This is the call that would deadlock if the search queued behind the edit's own hold.
    const out = await h.service.addPart(song, { role: "keys", name: "Rhodes", brief: "warm rhodes chords", occurrences: [1, 3] }, never);
    expect(out.song.plan.slots.find((s) => s.id === "keys-rhodes:b")!.candidates.length).toBeGreaterThan(0);
    expect(await labels(h, song.id)).toEqual({ undo: ["added Rhodes (keys)"], redo: [] });

    const { song: back } = await h.service.undo(out.song);
    expect(back).toEqual(song);
    const { song: forth } = await h.service.redo(back);
    expect(forth).toEqual(out.song);
    expect(h.store.getActivity()).toBeNull();
  });

  test("undoing a removal gives the part back the Live track it still has, while that track is retired", async () => {
    const h = await ready();
    const composed = (await h.service.compose({ text: "funky", signal: never })).song;
    const arranged = await h.songs.append(composed.id, [{ type: "track.arranged", partId: "guitar-strat", liveName: "strat [mate]" }]);
    const without = await h.service.removePart(arranged, "guitar-strat");
    expect(without.plan.retiredTracks).toEqual(["strat [mate]"]);

    const { song: back } = await h.service.undo(without);
    expect(back.plan.tracks.find((t) => t.partId === "guitar-strat")?.liveName).toBe("strat [mate]");
    expect(back.plan.retiredTracks).toEqual([]);
  });

  test("downloads and arranges are facts, not steps: neither records, and an undo across them keeps the files and the Live names", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    const rested = await h.service.setPlacement(song, "bass-p", 1, false);
    const got = await h.service.download(rested, never);
    expect(got.downloaded.length).toBeGreaterThan(0);
    const built = await h.service.arrange(got.song, never);
    expect(built.song.plan.tracks.every((t) => t.liveName !== null)).toBe(true);
    expect((await labels(h, song.id)).undo).toEqual(["rested bass-p in 2"]);

    const { song: back } = await h.service.undo(built.song);
    expect(back.plan.placements).toEqual(song.plan.placements);
    expect(back.plan.tracks.map((t) => t.liveName)).toEqual(built.song.plan.tracks.map((t) => t.liveName));
    expect(back.plan.slots.every(slotDownloaded)).toBe(true);
  });

  test("an undo waits its turn behind a search already running on the song", async () => {
    const fake = new FakeSongwriting();
    const h = await ready({ splice: fake.splice, ableton: fake.ableton });
    const { song } = await h.service.compose({ text: "funky", signal: never });
    const slot = song.plan.slots[0]!;
    const other = slot.candidates.find((c) => c.uuid !== slot.pickedUuid)!;
    const picked = await h.service.pick(song, slot.id, other.uuid);

    fake.hold();
    const searching = h.service.resolve(picked, never);
    await fake.waitForHold();
    const undoing = h.service.undo(picked);
    await tick();
    // Still waiting: the pick is as it was and the stack has not moved.
    expect(h.store.getSong()!.plan.slots[0]!.pickedUuid).toBe(other.uuid);
    expect((await labels(h, song.id)).undo).toHaveLength(1);

    fake.release();
    const [, undone] = await Promise.all([searching, undoing]);
    expect(undone.label).toBe(`picked ${other.fileName} for ${slot.id}`);
    expect(h.store.getSong()!.plan.slots[0]!.pickedUuid).toBe(slot.pickedUuid);
  });

  test("the stack survives a restart: a new service over the same directory undoes what the old one recorded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mate-undo-restart-"));
    const first = await ready({ dir });
    const { song } = await first.service.compose({ text: "funky", signal: never });
    await first.service.setPlacement(song, "bass-p", 1, false);

    const second = songServiceHarness({ dir });
    const active = await second.service.activate(song.id);
    await until(() => second.store.getSongHistory() !== null);
    expect(second.store.getSongHistory()?.undo.map((e) => e.label)).toEqual(["rested bass-p in 2"]);
    const { song: back } = await second.service.undo(active!);
    expect(back.plan.placements).toEqual(song.plan.placements);
  });

  test("the stack rides the stream for the active song: announced after every step, gone with the song, read back when it returns", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    await until(() => h.store.getSongHistory() !== null);
    expect(h.store.getSongHistory()).toEqual({ songId: song.id, undo: [], redo: [] });

    await h.service.setPlacement(song, "bass-p", 1, false);
    expect(h.events.ofType("song.history").at(-1)?.history.undo.map((e) => e.label)).toEqual(["rested bass-p in 2"]);
    expect(h.store.snapshot().songHistory?.undo).toHaveLength(1);

    h.service.clearActive();
    expect(h.store.getSongHistory()).toBeNull();
    // A library song's steps are recorded but not announced: nothing is looking at it.
    await h.service.setPlacement(song, "drums-kit", 0, false);
    expect(h.store.getSongHistory()).toBeNull();

    await h.service.activate(song.id);
    await until(() => h.store.getSongHistory() !== null);
    expect(h.store.getSongHistory()?.undo.map((e) => e.label)).toEqual(["rested bass-p in 2", "rested drums-kit in 1"]);
  });

  test("deleting a song drops its stack", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "funky", signal: never });
    await h.service.setPlacement(song, "bass-p", 1, false);
    await h.service.delete(song.id);
    expect(await h.service.history(song.id)).toEqual({ songId: song.id, undo: [], redo: [] });
  });
});

describe("SongService and banned packs", () => {
  test("a ban saved after a compose shapes the next search: the pack is gone and its picks move on", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "something funky", signal: never });
    const slot = song.plan.slots.find((s) => s.candidates.some((c) => c.uuid === s.pickedUuid && c.pack !== ""))!;
    const pick = slot.candidates.find((c) => c.uuid === slot.pickedUuid)!;
    // Read at call time: nothing was handed to the service, the library just changed underneath it.
    await h.bans.save(fixtureBan({ pack: pick.pack }));

    const { song: again, failedSlotIds } = await h.service.resolve(song, never);
    expect(failedSlotIds).toEqual([]);
    for (const s of again.plan.slots) expect(s.candidates.some((c) => c.pack === pick.pack)).toBe(false);
    const moved = again.plan.slots.find((s) => s.id === slot.id)!;
    expect(moved.pickedUuid).not.toBe(pick.uuid);
    expect(moved.pickedUuid).toBe(moved.candidates[0]!.uuid);
    // Saved and published, like every resolve.
    expect(await h.songs.get(song.id)).toEqual(again);
    expect(h.store.getSong()).toEqual(again);
  });

  test("pick refuses a banned candidate and leaves the song as it was", async () => {
    const h = await ready();
    const { song } = await h.service.compose({ text: "something funky", signal: never });
    const slot = song.plan.slots.find((s) => s.candidates.some((c) => c.pack !== ""))!;
    const target = slot.candidates.find((c) => c.pack !== "")!;
    await h.bans.save(fixtureBan({ pack: target.pack }));
    await expect(h.service.pick(song, slot.id, target.uuid)).rejects.toThrow(BannedPackError);
    expect(await h.songs.get(song.id)).toEqual(song);
    expect(h.store.getActivity()).toBeNull();
  });
});
