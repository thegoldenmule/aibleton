import { ROLES, bandGenre, bandRoles, formTotalBars, genreKey, parseForm, templateGenre } from "@aibleton/protocol";
import type { Band, SongAnchor, Template } from "@aibleton/protocol";
import { mulberry32 } from "@aibleton/protocol";

/**
 * Deterministic picks from the saved libraries. No generation happens here:
 * the request text scores each candidate, and ties (including "no signal at
 * all") break with the seed, so the same text and seed always pick the same
 * template and band.
 */

/** Thrown when a library has nothing to pick from. The route maps it to a 409. */
export class EmptyLibraryError extends Error {
  constructor(readonly library: "templates" | "bands") {
    super(`no saved ${library}: save at least one before composing a song`);
    this.name = "EmptyLibraryError";
  }
}

/**
 * Request words that mean a genre without naming it. Genres themselves are
 * free text: a band tagged "gospel" matches the word "gospel" with no entry
 * here. Values are genre keys (see `genreKey`).
 *
 * The values are genre *names*, not recipes mate holds — mate ships none. A
 * synonym resolving to "hiphop" only means the brief is asked for hip-hop; that
 * genre's recipe is written on demand like any other.
 */
export const GENRE_SYNONYMS: Record<string, readonly string[]> = {
  funky: ["funk"],
  groove: ["funk"],
  groovy: ["funk"],
  jazzy: ["jazz"],
  swing: ["jazz"],
  swung: ["jazz"],
  bebop: ["jazz"],
  riff: ["rock"],
  riffs: ["rock"],
  indie: ["rock"],
  punk: ["rock"],
  heavy: ["metal"],
  djent: ["metal"],
  thrash: ["metal"],
  doom: ["metal"],
  dance: ["house"],
  club: ["house"],
  techno: ["house"],
  disco: ["house", "funk"],
  electronic: ["house"],
  edm: ["house"],
  rap: ["hiphop"],
  trap: ["hiphop"],
  boom: ["hiphop"],
  bap: ["hiphop"],
  chill: ["ambient"],
  atmospheric: ["ambient"],
  drone: ["ambient"],
  mellow: ["ambient"],
  dub: ["reggae"],
  ska: ["reggae"],
  skank: ["reggae"],
  roots: ["reggae"],
};

/** Tempo words and what they imply, in bpm. Explicit numbers win over words. */
const TEMPO_WORDS: readonly { words: readonly string[]; bpm: number }[] = [
  { words: ["slow", "ballad", "laid", "lazy", "downtempo", "sludgy"], bpm: 80 },
  { words: ["mid", "midtempo", "steady", "walking"], bpm: 105 },
  { words: ["upbeat", "fast", "uptempo", "quick", "driving", "energetic", "bright"], bpm: 130 },
  { words: ["frantic", "blazing", "breakneck"], bpm: 170 },
];

/** Length words and what they imply, in total bars. */
const LENGTH_WORDS: readonly { words: readonly string[]; bars: number }[] = [
  { words: ["short", "quick", "brief", "little"], bars: 32 },
  { words: ["long", "epic", "extended", "full"], bars: 96 },
];

/** A named genre is the strong signal; a named role is a nudge on top of it. */
export const GENRE_SCORE = 10;
export const ROLE_SCORE = 3;

/** Lowercase word tokens, with hyphens split so "hip-hop" reads as two hits. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Genre keys the request points at: every token and every adjacent token pair
 * ("hip hop" -> "hiphop") as a key, plus the synonyms. Whether a key is a real
 * genre is the caller's business; it is matched against band tags and recipes.
 */
export function genreKeysIn(tokens: readonly string[]): Set<string> {
  const keys = new Set<string>();
  tokens.forEach((token, i) => {
    keys.add(genreKey(token));
    const next = tokens[i + 1];
    if (next) keys.add(genreKey(token + next));
    for (const genre of GENRE_SYNONYMS[token] ?? []) keys.add(genre);
  });
  keys.delete("");
  return keys;
}

/** The keys a band's genre tag answers to: the whole tag and each of its words. */
export function bandGenreKeys(band: Pick<Band, "metadata">): Set<string> {
  const genre = bandGenre(band);
  if (!genre) return new Set();
  const keys = new Set([genreKey(genre)]);
  for (const word of tokenize(genre)) keys.add(genreKey(word));
  keys.delete("");
  return keys;
}

/** True when the request names the band's genre. */
export function matchesGenre(band: Pick<Band, "metadata">, requestKeys: ReadonlySet<string>): boolean {
  for (const key of bandGenreKeys(band)) if (requestKeys.has(key)) return true;
  return false;
}

/** Roles the request names ("with horns", "no keys" still counts as a mention). */
export function rolesIn(tokens: readonly string[]): string[] {
  const set = new Set(tokens);
  return ROLES.filter((role) => set.has(role) || set.has(`${role}s`));
}

/** A bpm the request implies: an explicit number in range wins, else the first tempo word, else null. */
export function bpmHint(tokens: readonly string[]): number | null {
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) continue;
    const n = Number(token);
    if (n >= 40 && n <= 220) return n;
  }
  const set = new Set(tokens);
  for (const entry of TEMPO_WORDS) {
    if (entry.words.some((w) => set.has(w))) return entry.bpm;
  }
  return null;
}

/**
 * Words naming a piece of a song rather than the song: a length word right
 * before one ("a short outro", "long fills") is about that piece.
 */
const PART_OF_A_SONG = new Set([
  "intro", "outro", "verse", "verses", "chorus", "choruses", "bridge", "breakdown", "break", "breaks",
  "fill", "fills", "solo", "solos", "section", "sections", "part", "parts", "hook", "drop", "build",
  "buildup", "coda", "interlude", "ending", "tag", "pre", "prechorus", "loop", "loops", "sample", "samples",
  "clip", "clips", "phrase", "phrases", "lick", "licks", "stab", "stabs", "hit", "hits", "pause", "gap",
]);

/** How far past a length word to look for the piece it describes ("a short little outro"). */
const LENGTH_REACH = 2;

/** Total bars the request implies, from a length word about the song itself. */
export function barsHint(tokens: readonly string[]): number | null {
  const aboutTheSong = (i: number) => !tokens.slice(i + 1, i + 1 + LENGTH_REACH).some((t) => PART_OF_A_SONG.has(t));
  for (const entry of LENGTH_WORDS) {
    if (tokens.some((t, i) => entry.words.includes(t) && aboutTheSong(i))) return entry.bars;
  }
  return null;
}

/** Highest score wins; equal scores are settled by one seeded draw. */
function best<T>(items: readonly T[], score: (item: T) => number, seed: number): T {
  let top = -Infinity;
  let winners: T[] = [];
  for (const item of items) {
    const s = score(item);
    if (s > top) {
      top = s;
      winners = [item];
    } else if (s === top) {
      winners.push(item);
    }
  }
  const rng = mulberry32(seed);
  return winners[Math.floor(rng() * winners.length)]!;
}

/**
 * How well a band fits a request, on the request's own tokens: the genre tag
 * scores once, then every named role the band actually fields. Free of the
 * picker so the library search can rank on the same relevance compose picks
 * with — a `find_bands` that disagreed with `compose_song` would be worse
 * than no search at all.
 */
export function scoreBand(band: Band, tokens: readonly string[], anchor?: AnchorFit): number {
  const keys = genreKeysIn(tokens);
  let score = matchesGenre(band, keys) ? GENRE_SCORE : 0;
  const has = new Set(bandRoles(band));
  for (const role of rolesIn(tokens)) if (has.has(role)) score += ROLE_SCORE;
  if (anchor) {
    // The sound's own genre tags outrank anything the words say: they are what it is.
    if (matchesGenre(band, anchorGenreKeys(anchor.anchor))) score += ANCHOR_GENRE_SCORE;
    if (has.has(anchor.role)) score += ANCHOR_ROLE_SCORE;
  }
  return score;
}

/** A sound the song is built on, and the role that plays it (`anchorRole`). */
export interface AnchorFit {
  anchor: Pick<SongAnchor, "genres" | "bpm">;
  role: string;
}

/** A band in the anchor's genre beats one the request's words name; fielding its role is a strong nudge. */
export const ANCHOR_GENRE_SCORE = 2 * GENRE_SCORE;
export const ANCHOR_ROLE_SCORE = 2 * ROLE_SCORE;

/** The genre keys a sound's genre tags answer to, each tag whole and word by word. */
export function anchorGenreKeys(anchor: Pick<SongAnchor, "genres">): Set<string> {
  const keys = new Set<string>();
  for (const genre of anchor.genres) {
    keys.add(genreKey(genre));
    for (const word of tokenize(genre)) keys.add(genreKey(word));
  }
  keys.delete("");
  return keys;
}

/** The keys a genre name answers to: the whole name and each of its words. */
export function genreNameKeys(genre: string | null): Set<string> {
  if (!genre) return new Set();
  const keys = new Set([genreKey(genre)]);
  for (const word of tokenize(genre)) keys.add(genreKey(word));
  keys.delete("");
  return keys;
}

/** The keys a template's genre answers to; empty for a form saved without one. */
export function templateGenreKeys(template: Pick<Template, "metadata">): Set<string> {
  return genreNameKeys(templateGenre(template));
}

/**
 * What a song needs of its form, decided before anything is picked. `genres` empty means the
 * request gave no genre to go on, and any form will do on that count.
 */
export interface FormNeed {
  /** Genre keys the form should be filed under: a linked sound's genre tags, else a known genre the words name. */
  genres: ReadonlySet<string>;
  /** The genre to write a form for when none fits, as it will be filed. Null when `genres` is empty. */
  genre: string | null;
  /** The tempo the song is pinned to (a linked sound's), which outranks anything the words imply. */
  bpm: number | null;
  /** The loop every occurrence has to hold whole (a linked sound's bars), or null. */
  loopBars: number | null;
}

/** A need with nothing in it: no genre, no pinned tempo, no loop. Every form fits it. */
export const NO_FORM_NEED: FormNeed = { genres: new Set(), genre: null, bpm: null, loopBars: null };

/**
 * True when a form makes sense for the song. Two conditions, each only when the need says so:
 * the form is filed under one of the need's genres (a form saved without a genre fits only a
 * request that has none), and every occurrence holds the loop whole, so a linked sound is never
 * cut off at a section boundary. Tempo is deliberately not one of them: a form's `bpm` is a hint
 * the brief overrides and a linked sound pins, so it ranks forms (`scoreTemplate`) but never
 * disqualifies one.
 */
export function templateFits(template: Template, need: FormNeed): boolean {
  if (need.genres.size > 0 && ![...templateGenreKeys(template)].some((key) => need.genres.has(key))) return false;
  if (need.loopBars !== null && !holdsLoop(template, need.loopBars)) return false;
  return true;
}

/** True when every occurrence is a whole number of loops. */
function holdsLoop(template: Template, loopBars: number): boolean {
  return parseForm(template.form).every((entry) => entry.bars % loopBars === 0);
}

/**
 * How well a template fits a request: its genre, then proximity to the tempo the words imply (or
 * the song is pinned to), then whether it holds the song's loop, then proximity to the length the
 * words imply. A template with no bpm scores nothing on tempo rather than being pushed below one
 * that is merely far off. Shared with `find_templates`, so the search ranks as compose picks.
 */
export function scoreTemplate(template: Template, tokens: readonly string[], need: FormNeed = NO_FORM_NEED): number {
  const own = templateGenreKeys(template);
  const wanted = need.genres.size > 0 ? need.genres : genreKeysIn(tokens);
  let score = [...own].some((key) => wanted.has(key)) ? GENRE_SCORE : 0;
  // A sound the song is built on sets the tempo; the words only guess at one.
  const pinned = need.bpm;
  const bpm = pinned ?? bpmHint(tokens);
  const bars = barsHint(tokens);
  if (bpm !== null && template.bpm !== undefined) {
    // 10 points at an exact match, fading to 0 forty bpm away.
    const fit = (d: number) => Math.max(0, GENRE_SCORE - d / 4);
    let tempo = fit(Math.abs(template.bpm - bpm));
    // A sound plays in half or double time too, but a form saved at its own tempo fits better.
    if (pinned !== null) tempo = Math.max(tempo, 0.6 * fit(Math.min(Math.abs(template.bpm * 2 - bpm), Math.abs(template.bpm / 2 - bpm))));
    score += tempo;
  }
  if (need.loopBars !== null && holdsLoop(template, need.loopBars)) score += ROLE_SCORE;
  if (bars !== null) {
    const total = formTotalBars(parseForm(template.form));
    score += Math.max(0, ROLE_SCORE - Math.abs(total - bars) / 16);
  }
  return score;
}

/**
 * The known genre a request names outright, as `[name, keys]`: an adjacent word pair before a
 * single word ("neo soul" before "soul"), and only words that are a genre's own key — no
 * synonyms, because writing a form is a model call and "mellow" is not a reason to write an
 * ambient one. `known` maps a genre key to its name (recipes, bands, forms). Null when none.
 */
export function namedGenre(tokens: readonly string[], known: ReadonlyMap<string, string>): { genre: string; keys: Set<string> } | null {
  const pairs = tokens.slice(0, -1).map((t, i) => genreKey(t + tokens[i + 1]!));
  for (const key of [...pairs, ...tokens.map(genreKey)]) {
    const genre = known.get(key);
    if (genre) return { genre, keys: genreNameKeys(genre) };
  }
  return null;
}

/**
 * Pick the band that best fits the request: genre words score the band's
 * `metadata.genre`, role words score bands that field that role.
 * @throws EmptyLibraryError when `bands` is empty.
 */
export function pickBand(bands: readonly Band[], text: string, seed: number, anchor?: AnchorFit): Band {
  if (bands.length === 0) throw new EmptyLibraryError("bands");
  const tokens = tokenize(text);
  return best(bands, (band) => scoreBand(band, tokens, anchor), seed);
}

/**
 * Pick the template that best fits the request (`scoreTemplate`). Which templates are eligible at
 * all is the caller's call — compose hands it the ones that fit the song (`templateFits`).
 * @throws EmptyLibraryError when `templates` is empty.
 */
export function pickTemplate(templates: readonly Template[], text: string, seed: number, need: FormNeed = NO_FORM_NEED): Template {
  if (templates.length === 0) throw new EmptyLibraryError("templates");
  const tokens = tokenize(text);
  return best(templates, (template) => scoreTemplate(template, tokens, need), seed);
}
