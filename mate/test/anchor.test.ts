import { describe, expect, test } from "bun:test";
import { FULL_MIX_ROLE, SongSchema, anchorCandidate, layoutSong, setPlacement, songAnchor, songLineup } from "@aibleton/protocol";
import type { Band, Song, SongAnchor, SongBrief, Template } from "@aibleton/protocol";
import linked from "../src/ports/splice/fixtures/linked.json";
import type { CompatibleSound, Sound } from "../src/ports/splice/types.ts";
import { silentLogger } from "../src/log.ts";
import { AnchorNotALoopError, anchorBpm, anchorPart, anchorRole, pinBriefToAnchor, toAnchor } from "../src/songwriting/anchor.ts";
import { renderBriefPrompt } from "../src/songwriting/briefer/prompt.ts";
import { defaultBrief } from "../src/songwriting/briefer/scripted.ts";
import { songDigest } from "../src/songwriting/digest.ts";
import { ANCHOR_GENRE_SCORE, NO_FORM_NEED, pickBand, pickTemplate, scoreBand, scoreTemplate, tokenize } from "../src/songwriting/pick.ts";
import { SAME_PACK_SCORE, resolveSong, scoreSound, slotContext } from "../src/songwriting/resolve.ts";
import { FakeSplice } from "./helpers/fakes.ts";
import { fixtureBand, fixtureTemplate } from "./helpers/song.ts";

/** The Origin Sound songstarter whose link started all this: a full mix, 133 bpm, C# minor, 8 bars. */
const ORIGIN = linked[0] as Sound;
const anchor: SongAnchor = toAnchor(ORIGIN);
const never = new AbortController().signal;

function sound(over: Partial<Sound> = {}): Sound {
  return {
    uuid: "11111111-1111-4111-8111-111111111111",
    fileName: "bass_loop_133_C#m.wav",
    bpm: 133,
    key: { root: "C#", mode: "minor" },
    durationSec: (8 * 4 * 60) / 133,
    type: "loop",
    pack: "Other Label",
    tags: ["bass", "rnb"],
    url: "https://splice.com/sounds/sample/x",
    ...over,
  };
}

function brief(band: Band, template: Template, over: Partial<SongBrief> = {}): SongBrief {
  return { ...defaultBrief({ text: "x", template, band }), ...over };
}

/** A song built on the Origin songstarter over the fixture band, laid out by the real pure path. */
function anchoredSong(template: Template = fixtureTemplate({ form: "a8 b8 a8 c4 b8", sections: { a: { label: "a", brief: "groove" }, b: { label: "b", brief: "lift" }, c: { label: "c", brief: "breakdown", intensity: 0.2 } } })): Song {
  const { band, part } = anchorPart(fixtureBand(), anchor);
  const pinned = pinBriefToAnchor(brief(band, template), anchor, part.id);
  return SongSchema.parse({
    id: "song-a",
    name: "anchored",
    request: { text: "a song on this", seed: 1, anchor },
    templateId: template.id,
    bandId: band.id,
    template,
    band,
    brief: pinned,
    plan: layoutSong(template, band, pinned, anchor),
    createdAt: 1,
  });
}

describe("toAnchor", () => {
  test("writes the looked-up loop down whole, with its bars at its own tempo", () => {
    expect(anchor).toMatchObject({ uuid: ORIGIN.uuid, bpm: 133, key: { root: "C#", mode: "minor" }, bars: 8, genres: ["soul", "rnb", "neo soul"], packTitle: "under my skin - soulful rnb", type: "loop" });
  });

  test("a one-shot is refused: no section can be laid over it", () => {
    expect(() => toAnchor({ ...ORIGIN, type: "oneshot" })).toThrow(AnchorNotALoopError);
  });
});

describe("anchorRole", () => {
  test("a songstarter is a whole mix, whatever else its tags say", () => {
    expect(anchorRole(anchor)).toBe(FULL_MIX_ROLE);
    expect(anchorRole({ tags: ["songstarters", "bass", "keys"], fileName: "x.wav" })).toBe(FULL_MIX_ROLE);
  });

  test("an instrument loop plays its instrument; tags outweigh the file name", () => {
    expect(anchorRole({ tags: ["rhodes", "keys", "neo soul"], fileName: "OS_90_Chords.wav" })).toBe("keys");
    expect(anchorRole({ tags: ["bass"], fileName: "keys_and_bass.wav" })).toBe("bass");
  });

  test("a loop that names no instrument is taken for a full mix rather than doubled by a guess", () => {
    expect(anchorRole({ tags: ["soul", "warm"], fileName: "OS_133_closure.wav" })).toBe(FULL_MIX_ROLE);
  });
});

describe("anchorPart", () => {
  test("a full mix gets a part of its own, first in the line-up; the library band is untouched", () => {
    const band = fixtureBand();
    const { band: withIt, part, added } = anchorPart(band, anchor);
    expect(added).toBe(true);
    expect(part).toMatchObject({ id: "full-mix-songstarter", role: FULL_MIX_ROLE, name: "songstarter" });
    expect(withIt.parts.map((p) => p.id)).toEqual(["full-mix-songstarter", "drums-kit", "bass-p", "guitar-strat"]);
    expect(band.parts).toHaveLength(3);
  });

  test("an instrument loop is played by the band's part of that role", () => {
    const bass = toAnchor(sound());
    expect(anchorPart(fixtureBand(), bass)).toMatchObject({ part: { id: "bass-p" }, added: false });
    const keys = toAnchor(sound({ tags: ["keys", "rhodes"], fileName: "rhodes.wav" }));
    expect(anchorPart(fixtureBand(), keys)).toMatchObject({ part: { role: "keys", name: "linked keys" }, added: true });
  });
});

describe("pinBriefToAnchor", () => {
  const template = fixtureTemplate();
  const { band, part } = anchorPart(fixtureBand(), anchor);
  const model = brief(band, template, { bpm: { min: 84, max: 96, target: 90 }, key: { root: "F", mode: "dorian" } });

  test("tempo and key are the sound's, whatever the model said; the window keeps its width", () => {
    const pinned = pinBriefToAnchor(model, anchor, part.id);
    expect(pinned.bpm).toEqual({ min: 127, max: 139, target: 133 });
    expect(pinned.key).toEqual({ root: "C#", mode: "minor" });
    expect(pinned.anchor).toEqual({ partId: part.id });
  });

  test("its part is kept, at the sound's own loop length, even when the model dropped it", () => {
    const dropped = { ...model, parts: model.parts.map((p) => (p.partId === part.id ? { ...p, keep: false, loopBars: 2 as const } : p)) };
    expect(pinBriefToAnchor(dropped, anchor, part.id).parts.find((p) => p.partId === part.id)).toMatchObject({ keep: true, loopBars: 8 });
    const missing = { ...model, parts: model.parts.filter((p) => p.partId !== part.id) };
    expect(pinBriefToAnchor(missing, anchor, part.id).parts[0]).toMatchObject({ partId: part.id, keep: true, loopBars: 8 });
  });

  test("a root-only key keeps the brief's mode; a tempo out of range is halved into it", () => {
    const rootOnly = pinBriefToAnchor(model, { ...anchor, key: { root: "A", mode: null } }, part.id);
    expect(rootOnly.key).toEqual({ root: "A", mode: "dorian" });
    expect(anchorBpm({ bpm: 280 })).toBe(140);
    expect(anchorBpm({ bpm: null })).toBeNull();
  });
});

describe("picks for a song built on a sound", () => {
  const funk = fixtureBand({ id: "funk", metadata: { genre: "funk" } });
  const soul = fixtureBand({ id: "soul", metadata: { genre: "neo soul" }, parts: [{ id: "drums-kit", role: "drums", name: "kit", brief: "x" }] });
  const fit = { anchor, role: anchorRole(anchor) };

  test("the sound's genre beats the request's role words", () => {
    const tokens = tokenize("with bass and guitar");
    expect(scoreBand(soul, tokens, fit) - scoreBand(soul, tokens)).toBe(ANCHOR_GENRE_SCORE);
    expect(scoreBand(soul, tokens, fit)).toBeGreaterThan(scoreBand(funk, tokens, fit));
    expect(pickBand([funk, soul], "with bass and guitar", 1, fit).id).toBe("soul");
  });

  test("a band fielding the sound's role is preferred", () => {
    const bass = toAnchor(sound({ genres: [] }));
    const noBass = fixtureBand({ id: "nb", parts: [{ id: "drums-kit", role: "drums", name: "kit", brief: "x" }] });
    expect(pickBand([noBass, funk], "", 1, { anchor: bass, role: "bass" }).id).toBe("funk");
  });

  test("the form is picked on the sound's tempo, not the words; half time counts for less", () => {
    const at133 = fixtureTemplate({ id: "t133", bpm: 140 });
    const at74 = fixtureTemplate({ id: "t74", bpm: 74 });
    const need = { ...NO_FORM_NEED, bpm: anchor.bpm };
    expect(pickTemplate([at74, at133], "a slow 90 bpm jam", 1, need).id).toBe("t133");
    expect(scoreTemplate(at74, tokenize(""), need)).toBeGreaterThan(0);
    expect(scoreTemplate(at74, tokenize(""), need)).toBeLessThan(scoreTemplate(at133, tokenize(""), need));
  });
});

describe("the anchor's part in the lineup and the layout", () => {
  test("it plays everywhere the rule decides, except one breakdown", () => {
    const song = anchoredSong();
    const plays = song.plan.placements.filter((p) => p.partId === "full-mix-songstarter").map((p) => p.occurrence);
    expect(plays).toEqual([0, 1, 2, 4]);
  });

  test("a form with no breakdown has it in every occurrence", () => {
    const song = anchoredSong(fixtureTemplate());
    expect(song.plan.placements.filter((p) => p.partId === "full-mix-songstarter")).toHaveLength(4);
  });

  test("an arrangement that rests it is obeyed, down to a floor of half the song, loudest first", () => {
    const template = fixtureTemplate({ form: "a8 b8 a8 b8" });
    const { band, part } = anchorPart(fixtureBand(), anchor);
    const rests = pinBriefToAnchor(brief(band, template, { arrangement: ["a", "b", "a", "b"].map((label) => ({ label, parts: ["drums-kit"] })) }), anchor, part.id);
    const lineup = songLineup(template, band, rests);
    // a = 0.6, b = 0.9 by default: the two b passes come back first.
    expect(lineup.map((s) => s.has(part.id))).toEqual([false, true, false, true]);
    const once = pinBriefToAnchor(brief(band, template, { arrangement: [{ label: "a", parts: ["drums-kit"] }, { label: "b", parts: [part.id, "drums-kit"] }] }), anchor, part.id);
    expect(songLineup(template, band, once).map((s) => s.has(part.id))).toEqual([false, true, false, true]);
  });

  test("its slots open with the anchor as the one candidate and the pick; nobody else's do", () => {
    const song = anchoredSong();
    const mine = song.plan.slots.filter((s) => s.partId === "full-mix-songstarter");
    expect(mine.map((s) => s.label)).toEqual(["a", "b"]);
    for (const slot of mine) {
      expect(slot.pickedUuid).toBe(anchor.uuid);
      expect(slot.candidates).toEqual([anchorCandidate(anchor, song.plan.timeSignature)]);
      expect(slot.loopBars).toBe(8);
    }
    expect(song.plan.slots.filter((s) => s.partId !== "full-mix-songstarter").every((s) => s.pickedUuid === null && s.candidates.length === 0)).toBe(true);
    expect(song.plan.bpm).toBe(133);
  });

  test("bringing it into a section it rested in opens that slot pinned too", () => {
    const song = anchoredSong();
    const next = setPlacement(song, "full-mix-songstarter", 3, true);
    expect(next.plan.slots.find((s) => s.id === "full-mix-songstarter:c")).toMatchObject({ pickedUuid: anchor.uuid, candidates: [{ uuid: anchor.uuid }] });
  });

  test("songAnchor is null without an anchor or once its part is gone", () => {
    const song = anchoredSong();
    expect(songAnchor(song)).toEqual({ anchor, partId: "full-mix-songstarter" });
    expect(songAnchor({ ...song, request: { text: "x", seed: 1 } })).toBeNull();
    expect(songAnchor({ ...song, band: fixtureBand() })).toBeNull();
  });
});

describe("resolving a song built on a sound", () => {
  const deps = (splice: FakeSplice, over: Partial<Parameters<typeof resolveSong>[1]> = {}) => ({ splice, log: silentLogger, signal: never, ...over });

  test("its part searches for sounds like it and keeps it first and picked; a re-search cannot lose it", async () => {
    const splice = new FakeSplice();
    const alike = sound({ uuid: "22222222-2222-4222-8222-222222222222", fileName: "songstarter_133_C#m.wav", tags: ["songstarters"], pack: "Origin Sound" });
    splice.similar = () => [alike];
    const song = anchoredSong();
    const first = await resolveSong(song, deps(splice));
    const slot = first.song.plan.slots.find((s) => s.id === "full-mix-songstarter:a")!;
    expect(slot.candidates.map((c) => c.uuid)).toEqual([anchor.uuid, alike.uuid]);
    expect(slot.pickedUuid).toBe(anchor.uuid);
    // Both of its slots ask the same question, so Splice is asked it once.
    expect(splice.calls.filter((c) => c.method === "similarSounds").map((c) => c.args[0])).toEqual([anchor.uuid]);
    // The anchor's part asks no text query of its own.
    expect(splice.calls.filter((c) => c.method === "searchSounds").every((c) => !String(c.args[0]).includes("songstarter"))).toBe(true);

    splice.similar = () => [];
    const again = await resolveSong(first.song, deps(splice));
    expect(again.song.plan.slots.find((s) => s.id === "full-mix-songstarter:a")!.candidates.map((c) => c.uuid)).toEqual([anchor.uuid]);
    expect(again.failedSlotIds).not.toContain("full-mix-songstarter:a");
  });

  test("a port with no similar search still keeps the pin", async () => {
    const splice = { searchSounds: async () => [] as Sound[] };
    const { song, failedSlotIds } = await resolveSong(anchoredSong(), { splice, log: silentLogger, signal: never });
    expect(song.plan.slots.find((s) => s.id === "full-mix-songstarter:b")!.pickedUuid).toBe(anchor.uuid);
    expect(failedSlotIds.some((id) => id.startsWith("full-mix-songstarter"))).toBe(false);
  });

  test("a ban on its pack is still a ban: the pin goes and the part picks from what is left", async () => {
    const splice = new FakeSplice();
    const alike = sound({ uuid: "33333333-3333-4333-8333-333333333333", fileName: "songstarter_alt.wav", tags: ["songstarters"] });
    splice.similar = () => [alike];
    const { song } = await resolveSong(anchoredSong(), deps(splice, { isBanned: (s) => s.pack === "Origin Sound" }));
    const slot = song.plan.slots.find((s) => s.id === "full-mix-songstarter:a")!;
    expect(slot.candidates.map((c) => c.uuid)).toEqual([alike.uuid]);
    expect(slot.pickedUuid).toBe(alike.uuid);
  });

  test("every other slot also asks what fits with it, and drops what Splice would have to pitch", async () => {
    const splice = new FakeSplice();
    const fits: CompatibleSound = { ...sound({ uuid: "44444444-4444-4444-8444-444444444444", fileName: "fits_bass.wav" }), pitchShift: 0 };
    const pitched: CompatibleSound = { ...sound({ uuid: "55555555-5555-4555-8555-555555555555", fileName: "pitched_bass.wav" }), pitchShift: -3 };
    splice.compatible = () => [fits, pitched];
    const { song } = await resolveSong(anchoredSong(), deps(splice));
    const asks = splice.calls.filter((c) => c.method === "compatibleSounds");
    expect(asks.some((c) => (c.args[0] as string[])[0] === anchor.uuid && (c.args[1] as { query: string }).query === "bass loop")).toBe(true);
    const bass = song.plan.slots.find((s) => s.id === "bass-p:a")!;
    expect(bass.candidates.map((c) => c.uuid)).toEqual([fits.uuid]);
    // Within the per-slot budget: the compatible ask replaced a text query rather than adding one.
    const bassAsks = splice.calls.filter((c) => (c.method === "searchSounds" && String(c.args[0]).startsWith("bass loop")) || (c.method === "compatibleSounds" && (c.args[1] as { query: string }).query === "bass loop"));
    expect(bassAsks.length).toBeLessThanOrEqual(4 * 2);
  });

  test("a sound from the anchor's pack scores higher", () => {
    const song = anchoredSong();
    const ctx = slotContext(song, song.plan.slots.find((s) => s.id === "bass-p:a")!);
    expect(scoreSound(ctx, sound({ pack: "Origin Sound" })) - scoreSound(ctx, sound())).toBe(SAME_PACK_SCORE);
  });
});

describe("what the briefer and the brain are told", () => {
  test("the brief prompt names the sound, its part, and says to build around it", () => {
    const template = fixtureTemplate();
    const { band, part } = anchorPart(fixtureBand(), anchor);
    const text = renderBriefPrompt({ text: "a song on this", template, band, anchor: { sound: anchor, partId: part.id } });
    expect(text).toContain(`played by part id=${part.id}`);
    expect(text).toContain("OS_UMS_133_songstarter_closure_C#m.wav");
    expect(text).toContain("133 bpm, C# minor, 8 bars");
    expect(text).toContain("Build the song around this sound.");
    expect(renderBriefPrompt({ text: "x", template, band: fixtureBand() })).not.toContain("built on this Splice sound");
  });

  test("the digest says what the song is built on and who plays it", () => {
    expect(songDigest(anchoredSong()).basedOn).toEqual({ fileName: anchor.fileName, url: anchor.url, partId: "full-mix-songstarter" });
  });
});
