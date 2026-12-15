import { GENRE_NAMES, SongSchema, bandGenre, formTotalBars, genreKey, keyName, layoutSong, parseForm, templateGenre } from "@aibleton/protocol";
import type { Band, BandPart, ComposeStage, Song, SongAnchor, SongBrief, Template, TranscriptField } from "@aibleton/protocol";
import { newId } from "../core/commands.ts";
import type { RecipeBook } from "../core/recipes.ts";
import type { Briefer } from "./briefer/types.ts";
import { anchorBpm, anchorLoopBars, anchorPart, anchorRole, pinBriefToAnchor, thinAroundFullMix } from "./anchor.ts";
import type { BriefInput } from "./briefer/types.ts";
import { applyFeedback } from "./feedback.ts";
import { staffBand } from "./library.ts";
import { askFields, briefFields, editFields, layoutFields, pickedFields } from "./narrate.ts";
import {
  NO_FORM_NEED,
  anchorGenreKeys,
  bandGenreKeys,
  bpmHint,
  genreKeysIn,
  genreNameKeys,
  matchesGenre,
  namedGenre,
  pickBand,
  pickTemplate,
  templateFits,
  tokenize,
  type AnchorFit,
  type FormNeed,
} from "./pick.ts";
import type { TemplateRequest } from "./template-writer/types.ts";

/** How many bands the flow rolls for a genre it had none for. */
export const BANDS_PER_NEW_GENRE = 3;

export interface ComposeOptions {
  text: string;
  seed: number;
  name?: string;
  /**
   * The Splice sound the song is built on (the drummer's link, looked up by the service). It picks
   * the form by its tempo and the band by its genre and role, staffs a band for its genre before
   * the brief when none plays it, gets a part of its own, pins the brief's tempo and key, and opens
   * its part's slots picked on it.
   */
  anchor?: SongAnchor;
  templates: readonly Template[];
  bands: readonly Band[];
  briefer: Briefer;
  /** Fills a genre gap: a recipe is written (once) and a few bands rolled from it. */
  recipes: RecipeBook;
  /**
   * Persists the bands the flow rolled, so the next request finds them in the
   * library. Plural and one call: a genre is the whole burst, and a crash
   * between two of them would leave a half-staffed one behind forever.
   */
  saveBands: (bands: Band[]) => Promise<Band[]>;
  /**
   * Fills a form gap: writes a form for a genre (or a loop) no saved template fits, saves it to
   * the template library and hands it back. The caller makes it single-flight per genre and loop,
   * and falls back to a laid-out form (saying why, and saving nothing) when the model cannot
   * write one.
   */
  writeForm: (request: TemplateRequest) => Promise<WrittenForm>;
  /**
   * A form to start from in an empty library, when the request gives no genre or loop to write
   * one for. Handed back **unsaved**: the brief always names a genre, so a form is then written
   * for it and this one is never used — `saveForm` keeps it only if it is.
   */
  layForm: () => Template;
  /** Saves a laid form the song ended up keeping. */
  saveForm: (template: Template) => Promise<Template>;
  /**
   * The first band in an empty library, when nothing up front names a genre to staff one for.
   * Called only then, so a request that names its genre never pays for a band in another.
   */
  seedBand: () => Promise<Band>;
  now: () => number;
  signal: AbortSignal;
  /**
   * Narrates each step as it starts or finishes: a headline and the labelled
   * facts behind it. Wired to an SSE event and a transcript line by the route.
   */
  onProgress?: (stage: ComposeStage, message: string, fields?: TranscriptField[]) => void;
}

/** A form `writeForm` saved — or, when the model could not write one, laid out for this song alone. */
export interface WrittenForm {
  template: Template;
  /** Why the model's form could not be had, when this one was laid out instead and **not saved**. */
  fallback?: string;
}

/**
 * The song flow, end to end: deterministic picks, one brief from the model,
 * the deterministic feedback pass, then the layout. Everything but the brief
 * is pure, and the brief is stored verbatim so the rest can be re-run.
 *
 * When the request names a genre no saved band covers, the brief is the only
 * thing that can say so. On that miss the flow makes sure a recipe exists,
 * rolls a few bands from it, saves them, picks one and briefs again with it.
 * A song built on a sound knows its genre before any brief (the sound's own
 * genre tags), so that detour runs first and the brief is asked once.
 *
 * The same holds for a genre the words name outright (`namedGenre`: one the libraries know, or
 * one of `GENRE_NAMES`): its band is staffed before the brief too.
 *
 * The form has the same shape of gap, one step earlier. A form fits when it is filed under the
 * song's genre and holds its loop (`templateFits`); when the genre or the loop is known before the
 * brief (a linked sound's, or a genre the words name) and no saved form fits, one is written for
 * it before anything else is picked. When only the brief names the genre, the form is written
 * then, and the one re-brief covers it and a band gap alike. Whatever form comes out holds the
 * linked sound's loop whole (`applyFeedback`'s `holdLoop`), revised by the brief or not.
 * @throws EmptyLibraryError, ModelRefusedError, RecipeUnavailableError, or whatever the briefer throws.
 */
export async function composeSong(opts: ComposeOptions): Promise<Song> {
  const progress = opts.onProgress ?? (() => {});
  const { anchor } = opts;
  const fit: AnchorFit | undefined = anchor ? { anchor, role: anchorRole(anchor) } : undefined;
  const tokens = tokenize(opts.text);
  const need = formNeed(opts, tokens);
  let { template, written, laid } = await chooseForm(opts, need, progress);
  // Staffed before the pick, so an empty band library is no obstacle to a song whose genre is known.
  const staff = genreToStaff(opts, need);
  const staffed = staff !== null;
  let band = staff
    ? pickBand(await rollGenre(opts, staff.genre, staff.headline), opts.text, opts.seed, fit)
    : pickBand(opts.bands.length > 0 ? opts.bands : [await opts.seedBand()], opts.text, opts.seed, fit);
  progress("picking", "picked a form and a band to start from", pickedFields(template, band));

  let input = briefInput(opts, template, band, progress, true);
  progress("briefing", "asking the model what this song should be…", askFields(template, input.band));
  let { brief, dropped } = pinned(await opts.briefer.brief(input, opts.signal), input);
  progress("briefing", "the model's brief", briefFields(brief));

  const bandGap = !staffed && !coversGenre(opts.bands, band, brief, opts.text, anchor);
  const genre = brief.genres[0];
  const formGap = !written && need.genre === null && genre !== undefined && !opts.templates.some((t) => templateFits(t, { ...need, genres: briefGenreKeys(brief), genre }));
  if (genre !== undefined && (bandGap || formGap)) {
    if (formGap) {
      template = await writeFormStep(opts, { genre, bpm: need.bpm ?? brief.bpm.target, loopBars: need.loopBars, text: opts.text }, progress);
      written = true;
      laid = false;
    }
    if (bandGap) band = pickBand(await rollGenre(opts, genre, `no saved band plays ${genre}`), opts.text, opts.seed, fit);
    // The first brief's feedback keyed on the old form and band; brief again so nothing is lost.
    // Who plays the linked sound is said again only when the band, and so maybe the part, changed.
    input = briefInput(opts, template, band, progress, bandGap);
    progress("rebriefing", `briefing again with “${template.name}” and “${band.name}”…`, askFields(template, input.band));
    ({ brief, dropped } = pinned(await opts.briefer.brief(input, opts.signal), input));
    progress("rebriefing", "the model's brief", briefFields(brief));
  }
  if (anchor && input.anchor) progress("briefing", "built the song on the linked sound", anchorFields(anchor, input.band, input.anchor.partId, brief, dropped));

  if (laid) template = await opts.saveForm(template);
  const revised = applyFeedback(template, input.band, brief, need.loopBars);
  const edits = editFields(template, input.band, revised.template, revised.band);
  progress("feedback", edits.length > 0 ? "changed the form and the band as the brief asked" : "the brief left the form and the line-up as picked", edits);
  const plan = layoutSong(revised.template, revised.band, brief, anchor);
  progress("layout", "laid out the song", layoutFields(plan));

  return SongSchema.parse({
    id: newId("song"),
    name: opts.name ?? brief.summary,
    request: { text: opts.text, seed: opts.seed, ...(anchor ? { anchor } : {}) },
    templateId: template.id,
    bandId: band.id,
    template: revised.template,
    band: revised.band,
    brief,
    plan,
    createdAt: opts.now(),
  });
}

/**
 * What the briefer is asked with: the band as picked, and — for a song built on a sound — with the
 * part that plays it (minted when the band had none), narrated once per band it is decided for.
 */
function briefInput(opts: ComposeOptions, template: Template, picked: Band, progress: NonNullable<ComposeOptions["onProgress"]>, announce: boolean): BriefInput {
  if (!opts.anchor) return { text: opts.text, template, band: picked };
  const { band, part, added } = anchorPart(picked, opts.anchor);
  if (announce) {
    progress("picking", added ? `gave the linked sound a part of its own: ${part.name}` : `the linked sound plays as ${part.name}`, [
      { label: "part", value: `${part.name} (${part.role})${added ? ", first in the line-up" : ""}` },
      { label: "plays", value: opts.anchor.fileName },
    ]);
  }
  return { text: opts.text, template, band, anchor: { sound: opts.anchor, partId: part.id } };
}

/**
 * The brief with the anchor's tempo, key and part pinned, when the song has one — and, around a
 * full mix, the band cut down to the few parts that add to it (`thinAroundFullMix`).
 */
function pinned(brief: SongBrief, input: BriefInput): { brief: SongBrief; dropped: BandPart[] } {
  if (!input.anchor) return { brief, dropped: [] };
  return thinAroundFullMix(pinBriefToAnchor(brief, input.anchor.sound, input.anchor.partId), input.band, input.anchor.partId);
}

/**
 * What the song needs of its form, before anything is picked: a linked sound's genre, tempo and
 * loop; else a genre the words name outright (one the libraries know, or one of `GENRE_NAMES`);
 * else nothing.
 */
function formNeed(opts: ComposeOptions, tokens: readonly string[]): FormNeed {
  const { anchor } = opts;
  if (anchor) {
    return {
      genres: anchorGenreKeys(anchor),
      genre: anchor.genres.length > 0 ? anchorGenre(anchor, opts.recipes) : null,
      bpm: anchorBpm(anchor),
      loopBars: anchorLoopBars(anchor),
    };
  }
  const named = namedGenre(tokens, knownGenres(opts));
  return named ? { genres: named.keys, genre: named.genre, bpm: null, loopBars: null } : NO_FORM_NEED;
}

/**
 * Every genre known by name, keyed: the recipes, the bands' tags and the forms' first — so a genre
 * the drummer already has is filed under its own spelling — then `GENRE_NAMES`, so a genre new to
 * the library is still recognised before the first brief rather than only by it.
 */
function knownGenres(opts: Pick<ComposeOptions, "recipes" | "bands" | "templates">): Map<string, string> {
  const known = new Map<string, string>();
  const add = (genre: string | null | undefined) => {
    if (genre && genreKey(genre) && !known.has(genreKey(genre))) known.set(genreKey(genre), genre);
  };
  for (const key of opts.recipes.genres()) add(opts.recipes.get(key)?.genre);
  for (const band of opts.bands) add(bandGenre(band));
  for (const template of opts.templates) add(templateGenre(template));
  for (const genre of GENRE_NAMES) add(genre);
  return known;
}

/**
 * The genre to staff a band for before the brief, and the line that says why: a linked sound's
 * genre (one a recipe exists for, else its first tag), or a genre the words name, when no saved
 * band is tagged with it. Null when the genre is unknown up front or a band already plays it.
 */
function genreToStaff(opts: ComposeOptions, need: FormNeed): { genre: string; headline: string } | null {
  const { anchor } = opts;
  if (anchor) {
    if (anchor.genres.length === 0 || anchorCovered(opts.bands, anchor)) return null;
    const genre = anchorGenre(anchor, opts.recipes);
    return { genre, headline: `no saved band plays ${genre}, the linked sound's genre` };
  }
  if (need.genre === null || opts.bands.some((band) => [...bandGenreKeys(band)].some((key) => need.genres.has(key)))) return null;
  return { genre: need.genre, headline: `no saved band plays ${need.genre}` };
}

/** The keys the brief's genres answer to, each whole and word by word. */
function briefGenreKeys(brief: SongBrief): Set<string> {
  const keys = new Set<string>();
  for (const genre of brief.genres) for (const key of genreNameKeys(genre)) keys.add(key);
  return keys;
}

/**
 * The form to start from: the best of the saved ones that fit; a written one when none fits and
 * the genre or the loop is known (a form that cuts a linked sound's loop is never settled for);
 * a laid one, unsaved, when the library is empty and there is nothing to write for; else the
 * best of whatever is saved.
 */
async function chooseForm(
  opts: ComposeOptions,
  need: FormNeed,
  progress: NonNullable<ComposeOptions["onProgress"]>,
): Promise<{ template: Template; written: boolean; laid: boolean }> {
  const fitting = opts.templates.filter((t) => templateFits(t, need));
  if (fitting.length > 0) return { template: pickTemplate(fitting, opts.text, opts.seed, need), written: false, laid: false };
  if (need.genre !== null || need.loopBars !== null) {
    const bpm = need.bpm ?? bpmHint(tokenize(opts.text));
    return { template: await writeFormStep(opts, { genre: need.genre, bpm, loopBars: need.loopBars, text: opts.text }, progress), written: true, laid: false };
  }
  if (opts.templates.length === 0) return { template: opts.layForm(), written: false, laid: true };
  return { template: pickTemplate(opts.templates, opts.text, opts.seed, need), written: false, laid: false };
}

/** Write a form for a genre (or loop) gap, narrated: what it is for, then what came back (or why it was laid out instead). */
async function writeFormStep(opts: ComposeOptions, request: TemplateRequest, progress: NonNullable<ComposeOptions["onProgress"]>): Promise<Template> {
  const loop = request.loopBars !== null ? `${request.loopBars}-bar loops` : null;
  const tempo = request.bpm !== null ? `${request.bpm} bpm` : null;
  const what = request.genre !== null
    ? `fits ${request.genre}${tempo ? ` at ${tempo}` : ""}${loop ? ` with ${loop}` : ""}`
    : `holds ${loop ?? "this song"}${tempo ? ` at ${tempo}` : ""}`;
  const kind = request.genre !== null ? `a ${request.genre} form` : "a form";
  progress("form", `no saved form ${what}; writing one…`, [{ label: "doing", value: `asking the model for ${kind}` }]);
  const { template, fallback } = await opts.writeForm(request);
  const entries = parseForm(template.form);
  progress("form", fallback ? `couldn't write ${kind}, so laid one out to fit` : request.genre !== null ? `wrote a form for ${request.genre}` : `wrote a form for ${loop ?? "the song"}`, [
    { label: "form", value: `${template.name} — ${template.form.toUpperCase()}` },
    { label: "length", value: `${entries.length} sections, ${formTotalBars(entries)} bars` },
    ...Object.values(template.sections).map((section) => ({ label: `section ${section.label.toUpperCase()}`, value: section.brief })),
    ...(fallback ? [{ label: "why", value: fallback }] : []),
  ]);
  return template;
}

/** The facts behind "built the song on the linked sound": who plays it, and what it fixed. */
function anchorFields(anchor: SongAnchor, band: Band, partId: string, brief: SongBrief, dropped: readonly BandPart[]): TranscriptField[] {
  const part = band.parts.find((p) => p.id === partId);
  return [
    { label: "sound", value: anchor.fileName },
    { label: "played by", value: part ? `${part.name} (${part.role})` : partId },
    { label: "tempo", value: anchor.bpm !== null ? `${brief.bpm.target} bpm, taken from the sound` : `${brief.bpm.target} bpm (the sound has no tempo)` },
    { label: "key", value: anchor.key ? `${keyName(brief.key)}, taken from the sound` : `${keyName(brief.key)} (the sound has no key)` },
    ...(dropped.length > 0 ? [{ label: "left out", value: `${dropped.map((p) => p.name).join(", ")} — the songstarter already plays what they would` }] : []),
  ];
}

/**
 * Fill a genre gap: make sure a recipe exists, roll a few bands from it, save them in one commit
 * and narrate them. Answers the saved bands, for the caller to pick from.
 */
async function rollGenre(opts: ComposeOptions, genre: string, headline: string): Promise<Band[]> {
  const progress = opts.onProgress ?? (() => {});
  const known = opts.recipes.get(genre);
  progress("recipe", headline, [{ label: "doing", value: known ? "staffing one from the saved recipe" : "asking the model how a band for this genre is staffed…" }]);
  // Roll them all first — `staffBand` writes the recipe on the first call and
  // the rest come off it — then one save, then the narration the save loop
  // used to carry. The three land as one log commit or not at all; the
  // drummer still reads them arriving one at a time.
  const rolled: Band[] = [];
  for (let i = 1; i <= BANDS_PER_NEW_GENRE; i++) {
    rolled.push(await staffBand({ seed: opts.seed + i, genre }, { recipes: opts.recipes, now: opts.now, signal: opts.signal }));
  }
  const saved = await opts.saveBands(rolled);
  saved.forEach((rolledBand, i) => {
    progress("bands", `rolled ${genre} band ${i + 1} of ${BANDS_PER_NEW_GENRE}`, [
      { label: "parts", value: rolledBand.parts.map((p) => `${p.name} (${p.role})`).join(", ") },
    ]);
  });
  return saved;
}

/** Which of the anchor's genres to staff for: one a recipe is already written for, else its first. */
export function anchorGenre(anchor: Pick<SongAnchor, "genres">, recipes: Pick<RecipeBook, "get">): string {
  return anchor.genres.find((g) => recipes.get(g)) ?? anchor.genres[0]!;
}

/** True when some saved band is tagged with one of the anchor's genres. */
export function anchorCovered(bands: readonly Band[], anchor: Pick<SongAnchor, "genres">): boolean {
  const wanted = anchorGenreKeys(anchor);
  return bands.some((band) => [...bandGenreKeys(band)].some((key) => wanted.has(key)));
}

/**
 * True unless the brief names genres that no saved band is tagged with and
 * the pick had no genre signal to go on. A request that matched a band by
 * genre (or a band in the genre of the sound the song is built on) is trusted
 * even if the model's genre words differ.
 */
export function coversGenre(bands: readonly Band[], picked: Band, brief: SongBrief, text: string, anchor?: Pick<SongAnchor, "genres">): boolean {
  if (matchesGenre(picked, genreKeysIn(tokenize(text)))) return true;
  if (anchor && matchesGenre(picked, anchorGenreKeys(anchor))) return true;
  const wanted = new Set(brief.genres.map(genreKey));
  wanted.delete("");
  if (wanted.size === 0) return true;
  for (const band of bands) {
    for (const key of bandGenreKeys(band)) if (wanted.has(key)) return true;
  }
  return false;
}
