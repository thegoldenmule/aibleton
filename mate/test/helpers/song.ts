import type { Band, BanRecord, BandRecipe, BriefLineup, Song, Template } from "@aibleton/protocol";
import { banId, parseForm } from "@aibleton/protocol";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recipeBook } from "./library.ts";
import { ScriptedBriefer, defaultBrief } from "../../src/songwriting/briefer/scripted.ts";
import type { BriefInput } from "../../src/songwriting/briefer/types.ts";
import { ScriptedRecipeWriter } from "../../src/songwriting/recipe-writer/scripted.ts";
import { composeSong } from "../../src/songwriting/compose.ts";
import { newId } from "../../src/core/commands.ts";
import type { SongStore } from "../../src/core/songs.ts";

/** A small funk library, enough for the pickers to have something to choose. */
export function fixtureTemplate(over: Partial<Template> = {}): Template {
  return {
    id: "tpl-1",
    name: "Tuesday jam",
    form: "a8 b8 a8 b8",
    sections: {
      a: { label: "a", brief: "main groove" },
      b: { label: "b", brief: "lift" },
    },
    bpm: 108,
    metadata: { genre: "funk" },
    createdAt: 1,
    ...over,
  };
}

export function fixtureBand(over: Partial<Band> = {}): Band {
  return {
    id: "band-1",
    name: "The Pocket",
    parts: [
      { id: "drums-kit", role: "drums", name: "kit", brief: "dry breakbeat" },
      { id: "bass-p", role: "bass", name: "p bass", brief: "round fingerstyle bass" },
      { id: "guitar-strat", role: "guitar", name: "strat", brief: "clean ninth chords" },
    ],
    metadata: { genre: "funk" },
    createdAt: 1,
    ...over,
  };
}

/** One recipe, small but complete: every role named in `core` and `optional` has names and briefs. */
export function fixtureRecipe(over: Partial<BandRecipe> = {}): BandRecipe {
  return {
    id: "funk",
    genre: "funk",
    core: ["drums", "bass"],
    optional: [{ role: "guitar", weight: 2 }],
    names: { drums: ["breakbeat kit"], bass: ["p bass"], guitar: ["strat"] },
    briefs: { drums: ["dry breakbeat"], bass: ["round fingerstyle bass"], guitar: ["clean ninth chords"] },
    anchors: {},
    createdAt: 1,
    ...over,
  };
}

/** One banned pack. The default is real but sits at 124 bpm, outside every funk search; a test that needs the ban to bite takes the pack off a search result. */
export function fixtureBan(over: Partial<BanRecord> = {}): BanRecord {
  const pack = over.pack ?? "That Sound";
  return { id: banId(pack), kind: "pack", pack, bannedAt: 1, ...over };
}

/** Every part in every occurrence, for tests that want the full grid rather than the lineup rule. */
export function denseArrangement(input: BriefInput): BriefLineup[] {
  const parts = input.band.parts.map((p) => p.id);
  return parseForm(input.template.form).map((e) => ({ label: e.label, parts }));
}

/** A scripted briefer whose arrangement is dense, so a test's plan is the full grid. */
export function denseBriefer(): ScriptedBriefer {
  return new ScriptedBriefer((input) => ({ ...defaultBrief(input), arrangement: denseArrangement(input) }));
}

/** A fully composed song via the scripted briefer, for store and state tests. Dense: every part plays everywhere. */
export async function fixtureSong(over: Partial<Song> = {}, briefer: ScriptedBriefer = denseBriefer()): Promise<Song> {
  const song = await composeSong({
    text: "something funky and upbeat",
    seed: 7,
    templates: [fixtureTemplate()],
    bands: [fixtureBand()],
    briefer,
    recipes: recipeBook(mkdtempSync(join(tmpdir(), "mate-fixture-recipes-"))),
    saveBands: async (bands) => bands,
    writeForm: async () => {
      throw new Error("fixtureSong's library has a funk form; no form should be written");
    },
    layForm: () => fixtureTemplate(),
    saveForm: async (template) => template,
    seedBand: async () => fixtureBand(),
    now: () => 1_000,
    signal: new AbortController().signal,
  });
  return { ...song, ...over };
}

/** Open a song's log with the song as its first line, the way a compose does. What `songs.save(song)` used to be in a test. */
export function openSong(store: Pick<SongStore, "append">, song: Song): Promise<Song> {
  return store.append(song.id, [{ type: "song.composed", song, step: newId("step") }], song.createdAt);
}
