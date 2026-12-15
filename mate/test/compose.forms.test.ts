import { describe, expect, test } from "bun:test";
import { GENRE_NAMES, bandGenre, fitLoop, foldSongLog, genreKey, parseForm, sampleSlotId, stringifyForm, templateGenre, type Song } from "@aibleton/protocol";
import { anchorLoopBars } from "../src/songwriting/anchor.ts";
import { ScriptedBriefer, defaultBrief } from "../src/songwriting/briefer/scripted.ts";
import { applyFeedback, holdLoop } from "../src/songwriting/feedback.ts";
import { ScriptedTemplateWriter, genericForm, type TemplateDraft } from "../src/songwriting/template-writer/index.ts";
import { FixtureSpliceAdapter } from "../src/ports/splice/stub.ts";
import { SpliceRateLimitedError } from "../src/ports/splice/throttle.ts";
import { refusedSentence } from "../src/songwriting/service.ts";
import type { Sound } from "../src/ports/splice/types.ts";
import { seedLibrary, songServiceHarness } from "./helpers/song-service.ts";
import { fixtureBan, fixtureBand, fixtureTemplate } from "./helpers/song.ts";

const never = new AbortController().signal;
const ORIGIN = "https://splice.com/sounds/sample/c25391e1492d01ef0889bca60f342b7dd69b18512c1dd24a6c5b8522fe54f58c/origin-sound-rnb-soul-rnb-neo-soul-sample";
const steps = (h: ReturnType<typeof songServiceHarness>) => h.store.getTranscript().filter((t) => t.kind === "step").map((t) => t.text);

/** The fixture adapter, answering every link with `sound` instead of the Origin songstarter. */
function linking(sound: Sound): FixtureSpliceAdapter {
  const splice = new FixtureSpliceAdapter();
  splice.lookupSound = async () => sound;
  return splice;
}

async function origin(): Promise<Sound> {
  return (await new FixtureSpliceAdapter().lookupSound(ORIGIN))!;
}

/** The Origin songstarter reshaped: `bars` long at its own 133 bpm, and optionally no genre tags. */
async function originAt(bars: number, over: Partial<Sound> = {}): Promise<Sound> {
  const sound = await origin();
  return { ...sound, uuid: `origin-${bars}`, durationSec: (bars * 4 * 60) / 133, ...over };
}

describe("a linked sound's loop is never cut by the form", () => {
  test("holdLoop rounds every occurrence to whole loops, never below one, and leaves a form that holds alone", () => {
    expect(holdLoop("a6 b6 a6 c4 b6", 8)).toBe("a8 b8 a8 c8 b8");
    expect(holdLoop("a12 b20 c3", 8)).toBe("a16 b24 c8");
    expect(holdLoop("a8 b16", 8)).toBe("a8 b16");
    expect(holdLoop("a6 b4", null)).toBe("a6 b4");
  });

  test("applyFeedback snaps a revised form to the loop it is given, and the template's own when unrevised", () => {
    const template = fixtureTemplate({ form: "a8 b8 a8 b8" });
    const band = fixtureBand();
    const revise = (form: string | null) => ({ ...defaultBrief({ text: "", template, band }), templateFeedback: { form, notes: "" } });
    expect(applyFeedback(template, band, revise("a6 b6 a6 b4"), 8).template.form).toBe("a8 b8 a8 b8");
    expect(applyFeedback(fixtureTemplate({ form: "a4 b4" }), band, revise(null), 8).template.form).toBe("a8 b8");
    // No loop, no snap: the revision stands as the model wrote it.
    expect(applyFeedback(template, band, revise("a6 b6"), null).template.form).toBe("a6 b6");
  });

  test("a brief that revises the form into 6-bar sections over the 8-bar songstarter still plays it whole", async () => {
    const briefer = new ScriptedBriefer((input) => ({
      ...defaultBrief(input),
      templateFeedback: { form: stringifyForm(parseForm(input.template.form).map((e) => ({ ...e, bars: 6 }))), notes: "shorter" },
    }));
    const h = songServiceHarness({ briefer });
    await seedLibrary(h);
    const { song } = await h.service.compose({ text: "based on this", basedOn: ORIGIN, signal: never });
    expect(parseForm(song.template.form).every((e) => e.bars % 8 === 0)).toBe(true);
    const anchorPart = song.brief.anchor!.partId;
    const played = song.plan.placements.filter((p) => p.partId === anchorPart);
    expect(played.length).toBeGreaterThan(0);
    for (const p of played) expect(p.loopBars).toBe(8);
  });

  test("a sound with no genre still gets a form that holds its loop, written rather than settled for", async () => {
    const sound = await originAt(8, { genres: [], uuid: "origin-unfiled" });
    const h = songServiceHarness({ splice: linking(sound) });
    await h.templates.save(fixtureTemplate({ id: "tpl-short", form: "a4 b4 a4 b4" }));
    await h.bands.save(fixtureBand());
    const { song } = await h.service.compose({ text: "based on this", basedOn: ORIGIN, signal: never });
    expect(h.formWriter.calls).toEqual([{ genre: null, bpm: 133, loopBars: 8, text: "based on this" }]);
    expect(templateGenre(song.template)).toBeNull();
    expect(parseForm(song.template.form).every((e) => e.bars % 8 === 0)).toBe(true);
    expect(steps(h)[1]).toBe("no saved form holds 8-bar loops at 133 bpm; writing one…");
  });
});

describe("a loop that is not 4, 8 or 16 bars", () => {
  test("the anchor keeps its own bar count, and a slot loops it whole", () => {
    expect(anchorLoopBars({ bars: 6 })).toBe(6);
    expect(anchorLoopBars({ bars: 12 })).toBe(12);
    expect(anchorLoopBars({ bars: 8 })).toBe(8);
    expect(anchorLoopBars({ bars: 64 })).toBeNull();
    expect(anchorLoopBars({ bars: null })).toBeNull();
    expect(fitLoop(12, 6)).toBe(6);
    expect(fitLoop(8, 4)).toBe(4);
    // A standard preference that does not divide still falls to the longest standard that does.
    expect(fitLoop(6, 4)).toBe(2);
  });

  test("a 6-bar songstarter is laid out in 6-bar loops over sections that are multiples of 6", async () => {
    const h = songServiceHarness({ splice: linking(await originAt(6)) });
    await seedLibrary(h);
    const { song } = await h.service.compose({ text: "based on this", basedOn: ORIGIN, signal: never });
    expect(h.formWriter.calls[0]?.loopBars).toBe(6);
    expect(parseForm(song.template.form).every((e) => e.bars % 6 === 0)).toBe(true);
    const anchorPart = song.brief.anchor!.partId;
    const played = song.plan.placements.filter((p) => p.partId === anchorPart);
    expect(played.length).toBeGreaterThan(0);
    for (const p of played) expect(p.loopBars * p.repeats).toBe(p.bars);
    for (const p of played) expect(p.loopBars).toBe(6);
  });
});

describe("a form the model could not write", () => {
  test("is laid out for that song alone: nothing is saved, and every failed write leaves the library as it was", async () => {
    const h = songServiceHarness();
    await seedLibrary(h);
    await h.bands.save(fixtureBand({ id: "band-soul", metadata: { genre: "soul" } }));
    const before = (await h.templates.list()).length;
    h.formWriter.rejectNext(new Error("model down"));
    const first = await h.service.compose({ text: "soul", signal: never });
    h.formWriter.rejectNext(new Error("still down"));
    await h.service.compose({ text: "soul", signal: never, replaceActive: true });
    expect(h.formWriter.calls).toHaveLength(2);
    expect(await h.templates.list()).toHaveLength(before);
    // The song still carries the form it was laid out on.
    expect(parseForm(first.song.template.form).length).toBeGreaterThan(0);
  });

  test("a fresh install keeps only the form the song is built on, not the one laid out to start the brief", async () => {
    const h = songServiceHarness();
    const { song } = await h.service.compose({ text: "something smoky", signal: never });
    const templates = await h.templates.list();
    expect(templates).toHaveLength(1);
    expect(templates[0]!.id).toBe(song.templateId);
  });
});

describe("one form write shared by two composes", () => {
  test("the first compose's cancel does not fail the second, which still gets the form", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const formWriter = new ScriptedTemplateWriter(async (req): Promise<TemplateDraft> => {
      await gate;
      return genericForm(req);
    });
    const h = songServiceHarness({ formWriter });
    await seedLibrary(h);
    await h.bands.save(fixtureBand({ id: "band-soul", metadata: { genre: "soul" } }));
    const cancel = new AbortController();
    const first = h.service.compose({ text: "soul", signal: cancel.signal, replaceActive: true });
    const second = h.service.compose({ text: "soul", signal: never, replaceActive: true });
    while (formWriter.calls.length === 0) await new Promise((r) => setTimeout(r, 0));
    cancel.abort(new Error("cancelled"));
    await expect(first).rejects.toThrow("cancelled");
    release();
    const { song } = await second;
    expect(formWriter.calls).toHaveLength(1);
    expect(templateGenre(song.template)).toBe("soul");
    expect((await h.templates.list()).filter((t) => templateGenre(t) === "soul")).toHaveLength(1);
  });

  test("when every compose waiting on it is cancelled, the write itself is abandoned", async () => {
    const box: { seen: AbortSignal | null } = { seen: null };
    const formWriter = new ScriptedTemplateWriter(async (req): Promise<TemplateDraft> => {
      throw new Error(`unreachable ${req.genre}`);
    });
    formWriter.write = async (_req, signal) => {
      box.seen = signal;
      await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      throw new Error("unreachable");
    };
    const h = songServiceHarness({ formWriter });
    await seedLibrary(h);
    await h.bands.save(fixtureBand({ id: "band-soul", metadata: { genre: "soul" } }));
    const a = new AbortController();
    const b = new AbortController();
    const first = h.service.compose({ text: "soul", signal: a.signal, replaceActive: true });
    const second = h.service.compose({ text: "soul", signal: b.signal, replaceActive: true });
    while (box.seen === null) await new Promise((r) => setTimeout(r, 0));
    a.abort(new Error("a"));
    await expect(first).rejects.toThrow("a");
    expect(box.seen!.aborted).toBe(false);
    b.abort(new Error("b"));
    await expect(second).rejects.toThrow("b");
    expect(box.seen!.aborted).toBe(true);
  });
});

describe("a genre the request names, new to the library", () => {
  test("every vocabulary name is one or two words, so the matcher can find it", () => {
    for (const name of GENRE_NAMES) {
      expect(name.trim().split(/\s+/).length).toBeLessThanOrEqual(2);
      expect(genreKey(name).length).toBeGreaterThan(0);
    }
  });

  test("bossa nova gets its form and its band before the one brief", async () => {
    const briefer = new ScriptedBriefer((input) => ({ ...defaultBrief(input), genres: ["bossa nova"] }));
    const h = songServiceHarness({ briefer });
    await seedLibrary(h);
    const { song } = await h.service.compose({ text: "Write me a bossa nova tune at 130 I can play brushes over", signal: never });
    expect(h.formWriter.calls.map((c) => [c.genre, c.bpm])).toEqual([["bossa nova", 130]]);
    expect(h.writer.calls.map((c) => c.genre)).toEqual(["bossa nova"]);
    expect(briefer.calls).toHaveLength(1);
    expect(templateGenre(briefer.calls[0]!.template)).toBe("bossa nova");
    expect(bandGenre(briefer.calls[0]!.band)).toBe("bossa nova");
    expect(bandGenre(song.band)).toBe("bossa nova");
    expect(steps(h).some((t) => t.startsWith("briefing again"))).toBe(false);
  });

  test("on a fresh install no band is seeded in another genre first", async () => {
    const briefer = new ScriptedBriefer((input) => ({ ...defaultBrief(input), genres: ["bossa nova"] }));
    const h = songServiceHarness({ briefer });
    const { song } = await h.service.compose({ text: "a bossa nova please", signal: never });
    expect(h.writer.calls.map((c) => c.genre)).toEqual(["bossa nova"]);
    expect((await h.bands.list()).every((b) => bandGenre(b) === "bossa nova")).toBe(true);
    expect(await h.templates.list()).toHaveLength(1);
    expect(bandGenre(song.band)).toBe("bossa nova");
    expect(steps(h)).not.toContain("no saved bands yet, so staffed one to start from");
    expect(steps(h)).not.toContain("no saved forms yet, so laid one out to start from");
  });

  test("a word a drummer uses for something else is not a genre", async () => {
    // The brief says funk, which the library has: anything written would have come from the words.
    const h = songServiceHarness({ briefer: new ScriptedBriefer((input) => ({ ...defaultBrief(input), genres: ["funk"] })) });
    await seedLibrary(h);
    await h.service.compose({ text: "play it with soul and swing on the trap kit, house rules", signal: never });
    expect(h.formWriter.calls).toEqual([]);
    expect(h.writer.calls).toEqual([]);
  });
});

describe("the linked sound brought back into a section after its pack was banned", () => {
  test("the new slot is not picked on the banned sound, and the log replays to the same song", async () => {
    const h = songServiceHarness();
    await seedLibrary(h);
    let { song } = await h.service.compose({ text: "based on this", basedOn: ORIGIN, signal: never });
    const anchor = song.request.anchor!;
    const partId = song.brief.anchor!.partId;
    // Rest the anchor's part everywhere one section label plays, so that label's slot is dropped.
    const label = song.plan.placements.find((p) => p.partId === partId)!.label;
    const occurrences = song.plan.placements.filter((p) => p.partId === partId && p.label === label).map((p) => p.occurrence);
    for (const occ of occurrences) song = await h.service.setPlacement(song, partId, occ, false);
    const slotId = sampleSlotId(partId, label);
    expect(song.plan.slots.some((s) => s.id === slotId)).toBe(false);

    await h.bans.save(fixtureBan({ pack: anchor.pack }));
    song = await h.service.setPlacement(song, partId, occurrences[0]!, true);
    const slot = song.plan.slots.find((s) => s.id === slotId)!;
    expect(slot.pickedUuid).toBeNull();
    expect(slot.candidates.some((c) => c.uuid === anchor.uuid)).toBe(false);

    const replayed = foldSongLog(await h.songs.log(song.id)).song as Song;
    expect(replayed.plan.slots.find((s) => s.id === slotId)).toEqual(slot);

    // One step: undo takes the placement and the unpin back together.
    const history = await h.songs.history(song.id);
    expect(history.undo.at(-1)!.label).toBeDefined();
  });

  test("without a ban the anchor is pinned again, as before", async () => {
    const h = songServiceHarness();
    await seedLibrary(h);
    let { song } = await h.service.compose({ text: "based on this", basedOn: ORIGIN, signal: never });
    const anchor = song.request.anchor!;
    const partId = song.brief.anchor!.partId;
    const label = song.plan.placements.find((p) => p.partId === partId)!.label;
    const occurrences = song.plan.placements.filter((p) => p.partId === partId && p.label === label).map((p) => p.occurrence);
    for (const occ of occurrences) song = await h.service.setPlacement(song, partId, occ, false);
    song = await h.service.setPlacement(song, partId, occurrences[0]!, true);
    expect(song.plan.slots.find((s) => s.id === sampleSlotId(partId, label))!.pickedUuid).toBe(anchor.uuid);
  });
});

describe("a search Splice refused", () => {
  test("refusedSentence says wait a minute for the rate limit, and again for anything else", () => {
    expect(refusedSentence({ refusedSlotIds: [], rateLimited: false })).toBeNull();
    expect(refusedSentence({ refusedSlotIds: ["a"], rateLimited: true })).toBe("Splice rate-limited the search for 1 slot; ask me to search again in a minute");
    expect(refusedSentence({ refusedSlotIds: ["a", "b"], rateLimited: false })).toBe("Splice refused the search for 2 slots; ask me to search again");
  });

  test("compose and resolve carry the refused slots and tell the drummer to search again in a minute", async () => {
    const splice = new FixtureSpliceAdapter();
    let limited = false;
    const search = splice.searchSounds.bind(splice);
    splice.searchSounds = async (query, opts) => {
      if (limited) throw new SpliceRateLimitedError("describe_a_sound");
      return search(query, opts);
    };
    const h = songServiceHarness({ splice });
    await seedLibrary(h);
    limited = true;
    const composed = await h.service.compose({ text: "a funk groove", signal: never });
    expect(composed.rateLimited).toBe(true);
    expect(composed.refusedSlotIds).toEqual(composed.song.plan.slots.map((s) => s.id));
    const n = composed.song.plan.slots.length;
    expect(steps(h)).toContain(`Splice rate-limited the search for ${n} slots; ask me to search again in a minute`);

    const resolved = await h.service.resolve(composed.song, never);
    expect(resolved.rateLimited).toBe(true);
    expect(resolved.refusedSlotIds).toHaveLength(n);

    limited = false;
    const again = await h.service.resolve(composed.song, never);
    expect(again.refusedSlotIds).toEqual([]);
    expect(again.rateLimited).toBe(false);
  });
});
