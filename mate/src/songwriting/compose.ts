import { SongSchema, genreKey, keyName, layoutSong } from "@aibleton/protocol";
import type { Band, ComposeStage, Song, SongAnchor, SongBrief, Template, TranscriptField } from "@aibleton/protocol";
import { newId } from "../core/commands.ts";
import type { RecipeBook } from "../core/recipes.ts";
import type { Briefer } from "./briefer/types.ts";
import { anchorPart, anchorRole, pinBriefToAnchor } from "./anchor.ts";
import type { BriefInput } from "./briefer/types.ts";
import { applyFeedback } from "./feedback.ts";
import { staffBand } from "./library.ts";
import { askFields, briefFields, editFields, layoutFields, pickedFields } from "./narrate.ts";
import { anchorGenreKeys, bandGenreKeys, genreKeysIn, matchesGenre, pickBand, pickTemplate, tokenize, type AnchorFit } from "./pick.ts";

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
  now: () => number;
  signal: AbortSignal;
  /**
   * Narrates each step as it starts or finishes: a headline and the labelled
   * facts behind it. Wired to an SSE event and a transcript line by the route.
   */
  onProgress?: (stage: ComposeStage, message: string, fields?: TranscriptField[]) => void;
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
 * @throws EmptyLibraryError, ModelRefusedError, RecipeUnavailableError, or whatever the briefer throws.
 */
export async function composeSong(opts: ComposeOptions): Promise<Song> {
  const progress = opts.onProgress ?? (() => {});
  const { anchor } = opts;
  const fit: AnchorFit | undefined = anchor ? { anchor, role: anchorRole(anchor) } : undefined;
  const template = pickTemplate(opts.templates, opts.text, opts.seed, anchor);
  // Staffed before the pick, so an empty band library is no obstacle to a song built on a sound.
  const staffed = anchor !== undefined && anchor.genres.length > 0 && !anchorCovered(opts.bands, anchor);
  let band = staffed
    ? pickBand(await rollGenre(opts, anchorGenre(anchor!, opts.recipes), `no saved band plays ${anchorGenre(anchor!, opts.recipes)}, the linked sound's genre`), opts.text, opts.seed, fit)
    : pickBand(opts.bands, opts.text, opts.seed, fit);
  progress("picking", "picked a form and a band to start from", pickedFields(template, band));

  let input = briefInput(opts, template, band, progress);
  progress("briefing", "asking the model what this song should be…", askFields(template, input.band));
  let brief = pinned(await opts.briefer.brief(input, opts.signal), input);
  progress("briefing", "the model's brief", briefFields(brief));

  if (!staffed && !coversGenre(opts.bands, band, brief, opts.text, anchor)) {
    const genre = brief.genres[0]!;
    band = pickBand(await rollGenre(opts, genre, `no saved band plays ${genre}`), opts.text, opts.seed, fit);
    // The first brief's part feedback keyed on the old band; brief again so nothing is lost.
    input = briefInput(opts, template, band, progress);
    progress("rebriefing", `briefing again with “${band.name}”…`, askFields(template, input.band));
    brief = pinned(await opts.briefer.brief(input, opts.signal), input);
    progress("rebriefing", "the model's brief", briefFields(brief));
  }
  if (anchor && input.anchor) progress("briefing", "built the song on the linked sound", anchorFields(anchor, input.band, input.anchor.partId, brief));

  const revised = applyFeedback(template, input.band, brief);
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
function briefInput(opts: ComposeOptions, template: Template, picked: Band, progress: NonNullable<ComposeOptions["onProgress"]>): BriefInput {
  if (!opts.anchor) return { text: opts.text, template, band: picked };
  const { band, part, added } = anchorPart(picked, opts.anchor);
  progress("picking", added ? `gave the linked sound a part of its own: ${part.name}` : `the linked sound plays as ${part.name}`, [
    { label: "part", value: `${part.name} (${part.role})${added ? ", first in the line-up" : ""}` },
    { label: "plays", value: opts.anchor.fileName },
  ]);
  return { text: opts.text, template, band, anchor: { sound: opts.anchor, partId: part.id } };
}

/** The brief with the anchor's tempo, key and part pinned, when the song has one. */
function pinned(brief: SongBrief, input: BriefInput): SongBrief {
  return input.anchor ? pinBriefToAnchor(brief, input.anchor.sound, input.anchor.partId) : brief;
}

/** The facts behind "built the song on the linked sound": who plays it, and what it fixed. */
function anchorFields(anchor: SongAnchor, band: Band, partId: string, brief: SongBrief): TranscriptField[] {
  const part = band.parts.find((p) => p.id === partId);
  return [
    { label: "sound", value: anchor.fileName },
    { label: "played by", value: part ? `${part.name} (${part.role})` : partId },
    { label: "tempo", value: anchor.bpm !== null ? `${brief.bpm.target} bpm, taken from the sound` : `${brief.bpm.target} bpm (the sound has no tempo)` },
    { label: "key", value: anchor.key ? `${keyName(brief.key)}, taken from the sound` : `${keyName(brief.key)} (the sound has no key)` },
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
