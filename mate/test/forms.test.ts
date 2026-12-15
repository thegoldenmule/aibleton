import { describe, expect, test } from "bun:test";
import { TemplateSchema, bandGenre, parseForm, templateGenre, type Band, type SongBrief } from "@aibleton/protocol";
import { FULL_MIX_COMPANIONS, thinAroundFullMix } from "../src/songwriting/anchor.ts";
import { ScriptedBriefer, defaultBrief } from "../src/songwriting/briefer/scripted.ts";
import { writeTemplate } from "../src/songwriting/library.ts";
import { NO_FORM_NEED, namedGenre, scoreTemplate, templateFits, tokenize, type FormNeed } from "../src/songwriting/pick.ts";
import { normalizeTemplate } from "../src/songwriting/template-writer/normalize.ts";
import { renderTemplatePrompt } from "../src/songwriting/template-writer/prompt.ts";
import { ScriptedTemplateWriter, genericForm, type TemplateDraft, type TemplateRequest } from "../src/songwriting/template-writer/index.ts";
import { seedLibrary, songServiceHarness } from "./helpers/song-service.ts";
import { fixtureBand, fixtureTemplate } from "./helpers/song.ts";

const never = new AbortController().signal;
const ORIGIN = "https://splice.com/sounds/sample/c25391e1492d01ef0889bca60f342b7dd69b18512c1dd24a6c5b8522fe54f58c/origin-sound-rnb-soul-rnb-neo-soul-sample";
const request = (over: Partial<TemplateRequest> = {}): TemplateRequest => ({ genre: "neo soul", bpm: null, loopBars: null, text: "", ...over });
const need = (over: Partial<FormNeed> = {}): FormNeed => ({ ...NO_FORM_NEED, ...over });

describe("a form's genre", () => {
  test("a record saved before forms had a genre still parses, and is filed under none", () => {
    const { metadata: _, ...old } = fixtureTemplate();
    const parsed = TemplateSchema.parse(old);
    expect(parsed.metadata).toBeUndefined();
    expect(templateGenre(parsed)).toBeNull();
    expect(templateGenre(TemplateSchema.parse(fixtureTemplate({ metadata: { genre: "neo soul" } })))).toBe("neo soul");
  });
});

describe("templateFits and scoreTemplate", () => {
  const soul = fixtureTemplate({ id: "soul", form: "a8 b8 a8 b16", metadata: { genre: "neo soul" }, bpm: 90 });
  const short = fixtureTemplate({ id: "short", form: "a8 b4 a8", metadata: { genre: "neo soul" } });
  const unfiled = fixtureTemplate({ id: "unfiled", metadata: undefined });

  test("a form fits only a genre it is filed under, and one with no genre only a request with none", () => {
    expect(templateFits(soul, need({ genres: new Set(["neosoul"]) }))).toBe(true);
    expect(templateFits(soul, need({ genres: new Set(["funk"]) }))).toBe(false);
    expect(templateFits(unfiled, need({ genres: new Set(["neosoul"]) }))).toBe(false);
    expect(templateFits(unfiled, NO_FORM_NEED)).toBe(true);
  });

  test("a form fits a loop only when every occurrence holds it whole", () => {
    expect(templateFits(soul, need({ loopBars: 8 }))).toBe(true);
    expect(templateFits(short, need({ loopBars: 8 }))).toBe(false);
    expect(templateFits(short, need({ loopBars: 4 }))).toBe(true);
  });

  test("tempo ranks forms but never disqualifies one", () => {
    expect(templateFits(soul, need({ genres: new Set(["neosoul"]), bpm: 160 }))).toBe(true);
    const near = fixtureTemplate({ id: "near", metadata: { genre: "neo soul" }, bpm: 132, form: "a8 b8" });
    expect(scoreTemplate(near, [], need({ bpm: 133 }))).toBeGreaterThan(scoreTemplate(soul, [], need({ bpm: 133 })));
  });

  test("genre and loop both score, so the search ranks the way compose picks", () => {
    const wanted = need({ genres: new Set(["neosoul"]), loopBars: 8 });
    expect(scoreTemplate(soul, [], wanted)).toBeGreaterThan(scoreTemplate(short, [], wanted));
    expect(scoreTemplate(short, [], wanted)).toBeGreaterThan(scoreTemplate(unfiled, [], wanted));
    // With no need, the words' own genre scores a filed form (find_templates).
    expect(scoreTemplate(soul, tokenize("neo soul"))).toBeGreaterThan(scoreTemplate(unfiled, tokenize("neo soul")));
  });
});

describe("namedGenre", () => {
  const known = new Map([
    ["soul", "soul"],
    ["neosoul", "neo soul"],
    ["funk", "funk"],
    ["ambient", "ambient"],
  ]);
  test("a pair before a single word, only a known genre's own key, no synonyms", () => {
    expect(namedGenre(tokenize("a neo soul jam"), known)?.genre).toBe("neo soul");
    expect(namedGenre(tokenize("some soul please"), known)?.genre).toBe("soul");
    expect(namedGenre(tokenize("something mellow and funky"), known)).toBeNull();
    expect(namedGenre(tokenize("funk"), known)?.keys).toEqual(new Set(["funk"]));
  });
});

describe("normalizeTemplate", () => {
  test("snaps every occurrence to whole loops, fills a forgotten section and pins the tempo it was given", () => {
    const draft = normalizeTemplate(
      {
        name: "  Slow Burn  ",
        bpm: 300,
        form: [
          { label: "A", bars: 6 },
          { label: "b", bars: 3 },
          { label: "z", bars: 8 },
          { label: "c", bars: 64 },
        ],
        sections: [
          { label: "a", brief: "vamp on the Rhodes", intensity: 0.4 },
          { label: "b", brief: "", intensity: 7 },
        ],
        notes: "",
      },
      request({ loopBars: 8, bpm: 133 }),
    );
    expect(draft.form).toBe("a8 b8 c32");
    expect(draft.name).toBe("Slow Burn");
    expect(draft.bpm).toBe(133);
    expect(draft.sections.a).toEqual({ label: "a", brief: "vamp on the Rhodes", intensity: 0.4 });
    expect(draft.sections.b!.intensity).toBe(1);
    expect(draft.sections.b!.brief.length).toBeGreaterThan(0);
    expect(draft.sections.c!.brief.length).toBeGreaterThan(0);
  });

  test("a tempo the request left open is clamped from the model's; nothing usable throws", () => {
    expect(normalizeTemplate({ form: [{ label: "a", bars: 8 }], sections: [], bpm: 300 }, request()).bpm).toBe(220);
    expect(() => normalizeTemplate({ form: [{ label: "q", bars: 8 }], sections: [] }, request())).toThrow();
  });
});

describe("the scripted writer", () => {
  test("every occurrence holds the loop: 8 bars for short loops, one loop for a long one", () => {
    for (const [loopBars, bars] of [
      [null, 8],
      [2, 8],
      [4, 8],
      [8, 8],
      [16, 16],
    ] as const) {
      const entries = parseForm(genericForm(request({ loopBars })).form);
      expect(entries.every((e) => e.bars === bars)).toBe(true);
    }
  });

  test("it is the same form for the same genre, with the genre in every brief and an arc of intensities", () => {
    const draft = genericForm(request({ genre: "Neo Soul", bpm: 133 }));
    expect(genericForm(request({ genre: "neo soul", bpm: 133 })).form).toBe(draft.form);
    expect(Object.values(draft.sections).every((s) => s.brief.startsWith("neo soul ") && s.intensity !== undefined)).toBe(true);
    expect(draft.bpm).toBe(133);
  });

  test("the prompt carries the loop the form must hold", () => {
    expect(renderTemplatePrompt(request({ loopBars: 8, bpm: 133 }))).toContain("multiple of 8 bars");
    expect(renderTemplatePrompt(request())).toContain("choose what this genre is usually played at");
  });
});

describe("writeTemplate", () => {
  test("files the form under its genre and names it when the writer did not", async () => {
    const template = await writeTemplate(request({ loopBars: 8, bpm: 133 }), { writer: new ScriptedTemplateWriter(), now: () => 5, signal: never });
    expect(template.metadata).toEqual({ genre: "neo soul" });
    expect(template.bpm).toBe(133);
    expect(template.name.length).toBeGreaterThan(0);
    expect(template.id).toMatch(/^tpl/);
    expect(TemplateSchema.parse(template)).toEqual(template);
  });
});

describe("compose and the form step", () => {
  test("a saved form that fits is used: no form is written", async () => {
    const h = songServiceHarness();
    await seedLibrary(h);
    const { song } = await h.service.compose({ text: "a funk groove", signal: never });
    expect(h.formWriter.calls).toHaveLength(0);
    expect(song.templateId).toBe(fixtureTemplate().id);
  });

  test("a known genre with no form gets one written before anything is picked, saved and used", async () => {
    const h = songServiceHarness();
    await seedLibrary(h);
    await h.bands.save(fixtureBand({ id: "band-soul", metadata: { genre: "soul" } }));
    const { song } = await h.service.compose({ text: "a slow soul tune", signal: never });

    expect(h.formWriter.calls).toEqual([{ genre: "soul", bpm: 80, loopBars: null, text: "a slow soul tune" }]);
    const written = (await h.templates.list()).find((t) => templateGenre(t) === "soul")!;
    expect(song.templateId).toBe(written.id);
    const trail = h.store.getTranscript().filter((t) => t.kind === "step").map((t) => t.text);
    expect(trail.slice(0, 3)).toEqual(["no saved form fits soul at 80 bpm; writing one…", "wrote a form for soul", "picked a form and a band to start from"]);
    // Asked once: the genre was known before the brief, so nothing re-briefs for the form.
    expect(h.briefer.calls).toHaveLength(1);

    // The next song in the genre finds it.
    await h.service.compose({ text: "more soul", signal: never, replaceActive: true });
    expect(h.formWriter.calls).toHaveLength(1);
  });

  test("two composes hitting the same gap at once write one form between them", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const formWriter = new ScriptedTemplateWriter(async (req): Promise<TemplateDraft> => {
      await gate;
      return genericForm(req);
    });
    const h = songServiceHarness({ formWriter });
    await seedLibrary(h);
    await h.bands.save(fixtureBand({ id: "band-soul", metadata: { genre: "soul" } }));
    const first = h.service.compose({ text: "soul", signal: never, replaceActive: true });
    const second = h.service.compose({ text: "soul", signal: never, replaceActive: true });
    while (formWriter.calls.length === 0) await new Promise((r) => setTimeout(r, 0));
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(formWriter.calls).toHaveLength(1);
    expect(a.song.templateId).toBe(b.song.templateId);
    expect((await h.templates.list()).filter((t) => templateGenre(t) === "soul")).toHaveLength(1);
  });

  test("a writer that fails leaves a laid-out form under no genre, so the next song asks again", async () => {
    const h = songServiceHarness();
    await seedLibrary(h);
    await h.bands.save(fixtureBand({ id: "band-soul", metadata: { genre: "soul" } }));
    h.formWriter.rejectNext(new Error("model down"));
    const { song } = await h.service.compose({ text: "soul", signal: never });
    expect(templateGenre(song.template)).toBeNull();
    const step = h.store.getTranscript().find((t) => t.text === "couldn't write a soul form, so laid one out to fit");
    expect(step?.fields).toContainEqual({ label: "why", value: "model down" });

    await h.service.compose({ text: "soul", signal: never, replaceActive: true });
    expect(h.formWriter.calls).toHaveLength(2);
  });

  test("only the brief names the genre: the form is written then, and the one re-brief covers it and the bands", async () => {
    const briefer = new ScriptedBriefer((input) => ({ ...defaultBrief(input), genres: ["soul"] }));
    const h = songServiceHarness({ briefer });
    await seedLibrary(h);
    const { song } = await h.service.compose({ text: "something smoky", signal: never });
    expect(h.formWriter.calls.map((c) => c.genre)).toEqual(["soul"]);
    expect(briefer.calls).toHaveLength(2);
    expect(templateGenre(song.template)).toBe("soul");
    expect(bandGenre(song.band)).toBe("soul");
    const trail = h.store.getTranscript().filter((t) => t.kind === "step").map((t) => t.text);
    expect(trail.filter((t) => t.startsWith("briefing again"))).toHaveLength(1);
  });

  test("a song on the linked songstarter gets a form for its genre that holds its 8-bar loop", async () => {
    const h = songServiceHarness();
    await seedLibrary(h);
    const { song } = await h.service.compose({ text: `a song based on ${ORIGIN}`, basedOn: ORIGIN, signal: never });
    expect(h.formWriter.calls).toEqual([{ genre: "soul", bpm: 133, loopBars: 8, text: `a song based on ${ORIGIN}` }]);
    expect(templateGenre(song.template)).toBe("soul");
    expect(parseForm(song.template.form).every((e) => e.bars % 8 === 0)).toBe(true);
    // The band is cut down around the songstarter, and every part left plays somewhere.
    expect(song.band.parts.length).toBeLessThanOrEqual(1 + FULL_MIX_COMPANIONS);
    for (const part of song.band.parts) expect(song.plan.placements.some((p) => p.partId === part.id)).toBe(true);
  });
});

describe("thinAroundFullMix", () => {
  const band: Band = fixtureBand({
    parts: [
      { id: "full-mix-songstarter", role: "full mix", name: "songstarter", brief: "x" },
      { id: "drums-kit", role: "drums", name: "kit", brief: "x" },
      { id: "bass-p", role: "bass", name: "p bass", brief: "x" },
      { id: "keys-rhodes", role: "keys", name: "Rhodes", brief: "x" },
      { id: "percussion-congas", role: "percussion", name: "congas", brief: "x" },
      { id: "vocals-chops", role: "vocals", name: "chops", brief: "x" },
    ],
  });
  const brief = (over: Partial<SongBrief> = {}): SongBrief => ({ ...defaultBrief({ text: "", template: fixtureTemplate(), band }), ...over });
  const kept = (b: SongBrief) => band.parts.filter((p) => b.parts.find((n) => n.partId === p.id)?.keep !== false).map((p) => p.id);

  test("keeps the couple of parts a songstarter lacks and takes out the rest", () => {
    const { brief: out, dropped } = thinAroundFullMix(brief({ parts: [] }), band, "full-mix-songstarter");
    expect(kept(out)).toEqual(["full-mix-songstarter", "percussion-congas", "vocals-chops"]);
    expect(dropped.map((p) => p.id)).toEqual(["drums-kit", "bass-p", "keys-rhodes"]);
  });

  test("a part the brief kept explicitly comes first; one it dropped stays dropped; additions share the cap", () => {
    const notes = brief().parts.map((p) => (p.partId === "keys-rhodes" ? { ...p, keep: true } : p.partId === "vocals-chops" ? { ...p, keep: false } : p));
    const base = brief();
    const onlyKeys = { ...base, parts: notes.filter((p) => ["keys-rhodes", "vocals-chops"].includes(p.partId)) };
    const added = { ...onlyKeys, bandFeedback: { ...onlyKeys.bandFeedback, addParts: [{ role: "horns", name: "horns", brief: "stabs" }] } };
    const { brief: out } = thinAroundFullMix(added, band, "full-mix-songstarter");
    expect(kept(out)).toEqual(["full-mix-songstarter", "keys-rhodes", "percussion-congas"]);
    expect(out.bandFeedback.addParts).toHaveLength(0);
  });

  test("an anchor that is not a full mix leaves the brief alone", () => {
    const b = brief();
    expect(thinAroundFullMix(b, band, "bass-p")).toEqual({ brief: b, dropped: [] });
  });
});
