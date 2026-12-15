import { FULL_MIX_ROLE, KEY_ROOTS, SongSchema, anchorCandidate, beatsPerBar, keyName, songAnchor } from "@aibleton/protocol";
import type { KeyMode, MusicalKey, SampleSlot, Song, SongAnchor, SoundKey, SpliceCandidate, TimeSignature } from "@aibleton/protocol";
import { mapLimit } from "../core/async.ts";
import type { Logger } from "../log.ts";
import { isRateLimited } from "../ports/splice/throttle.ts";
import type { Sound, SplicePort } from "../ports/splice/types.ts";

/**
 * Turns each sample slot of a song into ranked Splice candidates. Splice's
 * search is one query in, ten hits out, no key filter and no pagination
 * (docs/splice-integration.md), so the resolver fans several short queries
 * out per slot, merges the hits and scores them here on bpm, key, loop
 * length and instrument. Everything except `resolveSong` is pure.
 */

export const MAX_CANDIDATES = 5;
export const MAX_QUERIES_PER_SLOT = 4;
export const SEARCH_CONCURRENCY = 4;
/** Roles whose material has no key; key scoring is skipped for them. */
export const UNPITCHED_ROLES: ReadonlySet<string> = new Set(["drums", "percussion", "fx"]);

export class SlotNotFoundError extends Error {
  constructor(readonly slotId: string) {
    super(`no slot ${JSON.stringify(slotId)}`);
  }
}

export class NotACandidateError extends Error {
  constructor(readonly slotId: string, readonly soundUuid: string) {
    super(`${soundUuid} is not a candidate for slot ${JSON.stringify(slotId)}`);
  }
}

/** The pick names a candidate from a pack the drummer has banned. The route answers 409; the next search drops it. */
export class BannedPackError extends Error {
  constructor(readonly slotId: string, readonly soundUuid: string, readonly pack: string) {
    super(`${soundUuid} is from ${JSON.stringify(pack)}, a banned pack; unban it on the banned packs page first`);
  }
}

/** Everything the resolver knows about one slot, pulled from the structured song parts. */
export interface SlotContext {
  slot: SampleSlot;
  role: string;
  name: string;
  partBrief: string;
  sectionBrief: string;
  soundHints: string[];
  sectionDescriptors: string[];
  genres: string[];
  descriptors: string[];
  timeSignature: TimeSignature;
  /** The sound the song is built on, when it has one: what the other parts are searched to fit. */
  anchor?: SongAnchor;
  /** True for a slot of the part that plays the anchor. */
  playsAnchor?: boolean;
}

export function slotContext(song: Song, slot: SampleSlot): SlotContext {
  const pinned = songAnchor(song);
  const track = song.plan.tracks.find((t) => t.partId === slot.partId);
  const part = song.band.parts.find((p) => p.id === slot.partId);
  const briefPart = song.brief.parts.find((p) => p.partId === slot.partId);
  const briefSection = song.brief.sections.find((s) => s.label === slot.label);
  return {
    slot,
    role: track?.role ?? part?.role ?? "unknown",
    name: track?.name ?? part?.name ?? slot.partId,
    partBrief: part?.brief ?? "",
    sectionBrief: song.template.sections[slot.label]?.brief ?? "",
    soundHints: briefPart?.soundHints ?? [],
    sectionDescriptors: briefSection?.descriptors ?? [],
    genres: song.brief.genres,
    descriptors: song.brief.descriptors,
    timeSignature: song.plan.timeSignature,
    ...(pinned ? { anchor: pinned.anchor, playsAnchor: pinned.partId === slot.partId } : {}),
  };
}

// ---- queries ---------------------------------------------------------------

/** What to ask Splice for per role. "grooves" makes Splice return whole-kit drum patterns. */
const INSTRUMENT: Record<string, string> = {
  drums: "drum grooves",
  percussion: "percussion grooves",
  bass: "bass loop",
  guitar: "guitar loop",
  keys: "keys loop",
  synth: "synth loop",
  horns: "horns loop",
  strings: "strings loop",
  vocals: "vocal loop",
  fx: "fx loop",
  [FULL_MIX_ROLE]: "songstarter loop",
};

/** Words in tags or file names that mark a sound as belonging to a role. */
export const ROLE_WORDS: Record<string, string[]> = {
  drums: ["drums", "drum", "grooves", "breaks", "breakbeat", "kit"],
  percussion: ["percussion", "perc", "shaker", "conga", "bongo", "tambourine"],
  bass: ["bass", "sub"],
  guitar: ["guitar", "gtr"],
  keys: ["keys", "piano", "rhodes", "organ", "wurli", "clav"],
  synth: ["synth", "pad", "pads", "lead", "arp"],
  horns: ["horns", "brass", "sax", "trumpet", "trombone"],
  strings: ["strings", "violin", "cello", "viola"],
  vocals: ["vocals", "vocal", "vox"],
  fx: ["fx", "riser", "impact", "transition", "texture"],
  [FULL_MIX_ROLE]: ["songstarter", "songstarters", "construction", "fullmix"],
};

const STOP_WORDS = new Set(["the", "and", "with", "for", "some", "that", "this", "very", "into", "over", "under"]);
const KEY_TEXT = /^[a-g](#|b)?\s*(major|minor|maj|min|m|dorian|mixolydian|lydian|phrygian)?$/i;
const BAR_COUNT = /\b\d+\s*bars?\b/i;

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9#]+/)
    .filter(Boolean);
}

function instrumentPhrase(role: string): string {
  return INSTRUMENT[role] ?? `${role} loop`;
}

/** Descriptor words that add signal: not key text, bar counts, genres, role words or filler. */
function usable(word: string, ctx: SlotContext): boolean {
  const w = word.trim();
  if (w.length < 3 || STOP_WORDS.has(w.toLowerCase())) return false;
  if (KEY_TEXT.test(w) || BAR_COUNT.test(w)) return false;
  if (w.toLowerCase() === keyName(ctx.slot.key).toLowerCase()) return false;
  const lower = w.toLowerCase();
  if (ctx.genres.some((g) => g.toLowerCase() === lower)) return false;
  if (lower === ctx.role || (ROLE_WORDS[ctx.role] ?? []).includes(lower)) return false;
  return true;
}

function distinct(words: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    const key = w.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(w.trim());
  }
  return out;
}

function phrase(parts: readonly (string | undefined)[]): string {
  return distinct(parts.filter((p): p is string => Boolean(p && p.trim()))).join(", ");
}

/**
 * Short Splice queries for a slot, instrument first, then a couple of
 * descriptors, then a genre. Never the layout's comma-joined `slot.query`,
 * which returns the wrong instrument (docs/splice-integration.md).
 */
export function composeQueries(ctx: SlotContext): string[] {
  const instrument = instrumentPhrase(ctx.role);
  const genre = ctx.genres[0];
  const moods = distinct([...ctx.soundHints, ...ctx.sectionDescriptors, ...ctx.descriptors]).filter((w) => usable(w, ctx));
  const queries: string[] = [];

  queries.push(phrase([instrument, ...moods.slice(0, 2), genre]));

  const briefWords = tokens(ctx.partBrief)
    .filter((w) => !KEY_TEXT.test(w) && !STOP_WORDS.has(w))
    .slice(0, 6);
  if (briefWords.length) {
    const roleWords = ROLE_WORDS[ctx.role] ?? [ctx.role];
    if (!briefWords.some((w) => roleWords.includes(w))) briefWords.push(roleWords[0] ?? ctx.role);
    if ((ctx.role === "drums" || ctx.role === "percussion") && !briefWords.includes("grooves")) briefWords.push("grooves");
    queries.push(phrase([briefWords.join(" "), genre]));
  }

  const sectionWords = distinct([...ctx.sectionDescriptors, ...tokens(ctx.sectionBrief)]).filter((w) => usable(w, ctx));
  if (sectionWords.length) queries.push(phrase([instrument, ...sectionWords.slice(0, 2), genre]));

  if (ctx.genres[1]) queries.push(phrase([instrument, ...moods.slice(0, 1), ctx.genres[1]]));

  return distinct(queries).slice(0, MAX_QUERIES_PER_SLOT);
}

// ---- scoring ---------------------------------------------------------------

const SCALES: Record<KeyMode, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
};

function pitchClass(root: string): number {
  return KEY_ROOTS.indexOf(root as (typeof KEY_ROOTS)[number]);
}

/** Pitch classes (0 = C) in a key's scale. */
export function scalePitchClasses(key: MusicalKey): Set<number> {
  const root = pitchClass(key.root);
  return new Set(SCALES[key.mode].map((i) => (root + i) % 12));
}

/** The major/minor flavour of a mode, which is what Splice's tags distinguish. */
export function parallelMode(mode: KeyMode): "major" | "minor" {
  return mode === "major" || mode === "mixolydian" || mode === "lydian" ? "major" : "minor";
}

function sameSet(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

export const KEY_WEIGHT = 25;

/**
 * How well a sound's key suits the slot's, 0..25. Same root in the parallel
 * mode beats a relative key: a C dorian brief wants C minor loops, not
 * A#/Bb major ones.
 */
export function keyScore(slotKey: MusicalKey, sound: SoundKey | null): number {
  if (!sound) return 5;
  const sameRoot = sound.root === slotKey.root;
  if (sound.mode === null) {
    if (sameRoot) return 20;
    return scalePitchClasses(slotKey).has(pitchClass(sound.root)) ? 8 : 0;
  }
  if (sameRoot && sound.mode === parallelMode(slotKey.mode)) return KEY_WEIGHT;
  if (sameSet(scalePitchClasses(slotKey), scalePitchClasses({ root: sound.root, mode: sound.mode }))) return 18;
  if (sameRoot) return 10;
  return 0;
}

/** Whole bars a loop spans at its own tempo, or null when it is not a clean bar count. */
export function soundBars(sound: Pick<Sound, "bpm" | "durationSec">, sig: TimeSignature): number | null {
  if (sound.bpm === null || sound.durationSec === null || sound.bpm <= 0) return null;
  const bars = (sound.durationSec * sound.bpm) / 60 / beatsPerBar(sig);
  const rounded = Math.round(bars);
  if (rounded < 1 || Math.abs(bars - rounded) > 0.2) return null;
  return rounded;
}

function bpmDistance(sound: Pick<Sound, "bpm">, target: number): number {
  return sound.bpm === null ? Number.POSITIVE_INFINITY : Math.abs(sound.bpm - target);
}

function bpmScore(sound: Pick<Sound, "bpm">, bpm: SampleSlot["bpm"]): number {
  if (sound.bpm === null) return 0;
  const half = Math.max(1, Math.max(bpm.target - bpm.min, bpm.max - bpm.target));
  const direct = Math.abs(sound.bpm - bpm.target);
  const stretched = Math.min(Math.abs(sound.bpm * 2 - bpm.target), Math.abs(sound.bpm / 2 - bpm.target));
  const score = (d: number) => (d <= 1 ? 30 : 30 * Math.max(0, 1 - d / (2 * half)));
  return stretched < direct ? score(stretched) * 0.6 : score(direct);
}

function barsScore(bars: number | null, loopBars: number): number {
  if (bars === null) return 6;
  if (bars === loopBars) return 20;
  if (loopBars % bars === 0) return 14;
  if (bars % loopBars === 0) return 8;
  return 0;
}

function roleScore(ctx: SlotContext, sound: Pick<Sound, "tags" | "fileName">): number {
  const hay = new Set([...sound.tags.flatMap(tokens), ...tokens(sound.fileName)]);
  const words = ROLE_WORDS[ctx.role] ?? [ctx.role];
  let score = words.some((w) => hay.has(w)) ? 10 : 0;
  if ((ctx.role === "drums" || ctx.role === "percussion") && (hay.has("fill") || hay.has("fills"))) score -= 5;
  return score;
}

function tagScore(ctx: SlotContext, sound: Pick<Sound, "tags">): number {
  const mine = new Set(ctx.slot.tags.map((t) => t.toLowerCase()));
  const overlap = sound.tags.filter((t) => mine.has(t.toLowerCase())).length;
  return 5 * Math.min(1, overlap / 2);
}

/** What sharing the anchor's pack (MCP's label) is worth: sounds from one label are made to sit together. */
export const SAME_PACK_SCORE = 8;

function packScore(ctx: SlotContext, sound: Pick<Sound, "pack">): number {
  const pack = ctx.anchor?.pack.trim().toLowerCase();
  return pack && sound.pack.trim().toLowerCase() === pack ? SAME_PACK_SCORE : 0;
}

/** The roles a sound's tags and file name name, by `ROLE_WORDS`; empty when it names none. */
export function rolesOf(sound: Pick<Sound, "tags" | "fileName">): Set<string> {
  const hay = new Set([...sound.tags.flatMap(tokens), ...tokens(sound.fileName)]);
  const roles = new Set<string>();
  for (const [role, words] of Object.entries(ROLE_WORDS)) if (words.some((w) => hay.has(w))) roles.add(role);
  return roles;
}

/**
 * Whether a hit from `find_compatible_sounds` may stand for this slot's role. Its query steers
 * weakly — "percussion grooves" comes back mostly synths — so a hit that names some other role and
 * never this one is dropped; a hit that names no role at all is left to the scoring.
 */
export function fitsRole(ctx: Pick<SlotContext, "role">, sound: Pick<Sound, "tags" | "fileName">): boolean {
  const roles = rolesOf(sound);
  return roles.size === 0 || roles.has(ctx.role);
}

/** Score a sound for a slot; `hits` is how many of the slot's queries returned it. */
export function scoreSound(ctx: SlotContext, sound: Sound, hits = 1): number {
  let score = bpmScore(sound, ctx.slot.bpm);
  if (!UNPITCHED_ROLES.has(ctx.role)) score += keyScore(ctx.slot.key, sound.key);
  score += barsScore(soundBars(sound, ctx.timeSignature), ctx.slot.loopBars);
  score += roleScore(ctx, sound);
  score += tagScore(ctx, sound);
  score += packScore(ctx, sound);
  score += 3 * Math.min(2, Math.max(0, hits - 1));
  return Math.round(score * 10) / 10;
}

/** Merge the hits of every query for a slot into the best few candidates, best first. */
export function rankCandidates(ctx: SlotContext, results: readonly (readonly Sound[])[]): SpliceCandidate[] {
  const hits = new Map<string, number>();
  const sounds = new Map<string, Sound>();
  for (const list of results) {
    const seenHere = new Set<string>();
    for (const sound of list) {
      if (sound.type !== "loop" || seenHere.has(sound.uuid)) continue;
      seenHere.add(sound.uuid);
      hits.set(sound.uuid, (hits.get(sound.uuid) ?? 0) + 1);
      if (!sounds.has(sound.uuid)) sounds.set(sound.uuid, sound);
    }
  }
  const target = ctx.slot.bpm.target;
  return [...sounds.values()]
    .map((sound) => ({ sound, hits: hits.get(sound.uuid) ?? 1, score: scoreSound(ctx, sound, hits.get(sound.uuid) ?? 1) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.hits - a.hits ||
        bpmDistance(a.sound, target) - bpmDistance(b.sound, target) ||
        a.sound.uuid.localeCompare(b.sound.uuid),
    )
    .slice(0, MAX_CANDIDATES)
    .map(({ sound, score }) => ({
      uuid: sound.uuid,
      fileName: sound.fileName,
      url: sound.url,
      bpm: sound.bpm,
      key: sound.key,
      durationSec: sound.durationSec,
      pack: sound.pack,
      tags: sound.tags,
      bars: soundBars(sound, ctx.timeSignature),
      score,
    }));
}

// ---- orchestration ---------------------------------------------------------

export interface ResolveDeps {
  /**
   * `similarSounds` and `compatibleSounds` are what a song built on a sound searches with; a port
   * without them (a test's fake) still resolves such a song, by text alone, with the pin kept.
   */
  splice: Pick<SplicePort, "searchSounds"> & Partial<Pick<SplicePort, "similarSounds" | "compatibleSounds">>;
  log: Logger;
  signal: AbortSignal;
  concurrency?: number;
  /** Called each time a slot's candidates are in, with the song so far and the slot as it now stands; record and publish it here. */
  onSlot?: (song: Song, slot: SampleSlot) => Promise<void>;
  /**
   * Search only these slots. The rest come back exactly as they went in and are never reported
   * failed: this is how a part just added gets its sounds without every other slot being re-ranked
   * (and its pick possibly changed) behind the drummer's back. Absent means every slot.
   */
  only?: readonly string[];
  /**
   * Drops a hit before it can be ranked. This is the **one** place a ban is applied to a search:
   * a banned pack never becomes a candidate, so a slot whose pick was from it is re-picked from
   * what is left (`choosePick` keeps a pick only while it is still in the list). A slot whose
   * every hit is banned lands in `failedSlotIds` and keeps its old candidates, exactly as if
   * Splice had found nothing. Absent means nothing is banned.
   */
  isBanned?: (sound: Pick<Sound, "pack">) => boolean;
}

export interface ResolveResult {
  song: Song;
  /**
   * Slots this search found nothing for — every query failed, or answered nothing usable. Their
   * previous candidates are kept, less any a ban now covers (a banned pick never survives).
   */
  failedSlotIds: string[];
  /**
   * The failed slots that found nothing because Splice **refused** at least one of their searches
   * (rate limit, outage) — not because there was nothing to find. A subset of `failedSlotIds`; the
   * drummer is told to search again, where "found nothing" would mean try other words.
   */
  refusedSlotIds: string[];
  /** True when any refusal was Splice's per-minute limit, so the answer can say "wait a minute". */
  rateLimited: boolean;
}

/** Which uuid a slot should download after a fresh set of candidates. */
function choosePick(slot: SampleSlot, candidates: SpliceCandidate[]): string | null {
  const has = (uuid: string | null | undefined) => uuid != null && candidates.some((c) => c.uuid === uuid);
  if (has(slot.pickedUuid)) return slot.pickedUuid;
  if (has(slot.resolved?.soundUuid)) return slot.resolved!.soundUuid;
  return candidates[0]?.uuid ?? null;
}

/** The anchor as the resolver scores sounds. */
function anchorSound(anchor: SongAnchor): Sound {
  return {
    uuid: anchor.uuid,
    fileName: anchor.fileName,
    bpm: anchor.bpm,
    key: anchor.key,
    durationSec: anchor.durationSec,
    type: anchor.type,
    pack: anchor.pack,
    tags: anchor.tags,
    url: anchor.url,
  };
}

/** One search for one slot: what it asks (for the log line) and how. */
interface SearchJob {
  slotIndex: number;
  what: string;
  run: () => Promise<Sound[]>;
}

/**
 * One Splice call per distinct question within a resolve. The slots of one part ask the same
 * compatible question, the anchor's slots the same similar one, and parts often share text
 * queries; Splice allows 60 calls a minute, so asking each once is what keeps a song's search
 * inside it. A failed call is shared too: every slot that asked it sees the failure.
 */
type Ask = (key: string, run: () => Promise<Sound[]>) => Promise<Sound[]>;

function memo(): Ask {
  const asked = new Map<string, Promise<Sound[]>>();
  return (key, run) => {
    let p = asked.get(key);
    if (!p) {
      p = run();
      asked.set(key, p);
    }
    return p;
  };
}

/**
 * The searches for one slot. A plain slot asks Splice its short text queries. A song built on a
 * sound searches around it: the slots of the part that plays it ask for sounds *like* it (its
 * alternatives — the anchor itself is pinned, not searched for), and every other slot gives up its
 * last text query for one asking Splice what fits *with* it. A compatible hit Splice would have to
 * pitch to fit is dropped: nothing in Live will pitch it for us, so it would not fit as downloaded.
 */
function slotSearches(ctx: SlotContext, slotIndex: number, splice: ResolveDeps["splice"], ask: Ask, signal: AbortSignal): SearchJob[] {
  const range = { bpmMin: ctx.slot.bpm.min, bpmMax: ctx.slot.bpm.max, type: "loop" as const };
  const opts = { ...range, signal };
  const at = `${range.bpmMin}-${range.bpmMax}`;
  const anchor = ctx.anchor;
  if (anchor && ctx.playsAnchor) {
    const similar = splice.similarSounds?.bind(splice);
    return similar
      ? [{ slotIndex, what: `sounds like ${anchor.fileName}`, run: () => ask(`similar|${anchor.uuid}|${at}`, () => similar(anchor.uuid, { ...opts, allowSamePack: true })) }]
      : [];
  }
  const compatible = anchor ? splice.compatibleSounds?.bind(splice) : undefined;
  const queries = composeQueries(ctx).slice(0, compatible ? MAX_QUERIES_PER_SLOT - 1 : MAX_QUERIES_PER_SLOT);
  const jobs: SearchJob[] = queries.map((query) => ({
    slotIndex,
    what: JSON.stringify(query),
    run: () => ask(`search|${query.toLowerCase()}|${at}`, () => splice.searchSounds(query, opts)),
  }));
  if (anchor && compatible) {
    const query = instrumentPhrase(ctx.role);
    jobs.push({
      slotIndex,
      what: `${query} that fits ${anchor.fileName}`,
      run: async () =>
        (await ask(`compatible|${anchor.uuid}|${query}|${at}`, () => compatible([anchor.uuid], { ...opts, query })))
          .filter((s) => ("pitchShift" in s ? s.pitchShift === null || s.pitchShift === 0 : true))
          .filter((s) => fitsRole(ctx, s)),
    });
  }
  return jobs;
}

/**
 * Search Splice for every slot (or just `deps.only`) and store ranked
 * candidates on the song. Free: nothing here spends a credit. `resolved`
 * (what is on disk) is left alone; a slot's pick survives when it is still
 * among the new candidates. The anchor of a song built on a sound is put back
 * first on its part's slots every time, re-read from the song on each call, so
 * no search can lose it — unless its pack is banned: a ban is a ban.
 */
export async function resolveSong(song: Song, deps: ResolveDeps): Promise<ResolveResult> {
  // The whole slot array goes back out; only the targets are searched and written into it.
  const slots: SampleSlot[] = [...song.plan.slots];
  const targets = slots.map((slot, at) => ({ slot, at })).filter(({ slot }) => deps.only === undefined || deps.only.includes(slot.id));
  const contexts = targets.map(({ slot }) => slotContext(song, slot));
  // Jobs are ordered slot by slot, so slots finish roughly in order and can be published as they do.
  const ask = memo();
  const perSlot = contexts.map((ctx, slotIndex) => slotSearches(ctx, slotIndex, deps.splice, ask, deps.signal));
  const jobs = perSlot.flat();
  const results: Sound[][][] = contexts.map(() => []);
  const refused = contexts.map(() => false);
  let rateLimited = false;
  const remaining = perSlot.map((list) => list.length);
  const failedSlotIds: string[] = [];
  const refusedSlotIds: string[] = [];
  const withSlots = () => SongSchema.parse({ ...song, plan: { ...song.plan, slots } });
  const write = async (slotIndex: number, slot: SampleSlot) => {
    slots[targets[slotIndex]!.at] = slot;
    if (deps.onSlot) await deps.onSlot(withSlots(), slot);
  };

  const finishSlot = async (slotIndex: number) => {
    const ctx = contexts[slotIndex]!;
    const banned = deps.isBanned;
    const hits = banned ? results[slotIndex]!.map((list) => list.filter((sound) => !banned(sound))) : results[slotIndex]!;
    const pin = ctx.playsAnchor && ctx.anchor && !banned?.(ctx.anchor) ? ctx.anchor : undefined;
    const ranked = rankCandidates(ctx, hits);
    if (pin || ranked.length > 0) {
      const candidates = pin
        ? [anchorCandidate(pin, ctx.timeSignature, scoreSound(ctx, anchorSound(pin))), ...ranked.filter((c) => c.uuid !== pin.uuid)].slice(0, MAX_CANDIDATES)
        : ranked;
      await write(slotIndex, { ...ctx.slot, candidates, pickedUuid: choosePick(ctx.slot, candidates) });
      return;
    }
    // Nothing usable: every query failed, answered nothing, or the ban took all of it. The old
    // candidates stay — but never a banned one, so a ban always takes its pack's pick away (the
    // anchor's included) even when nothing new turned up to replace it.
    failedSlotIds.push(ctx.slot.id);
    if (refused[slotIndex]) refusedSlotIds.push(ctx.slot.id);
    const kept = banned ? ctx.slot.candidates.filter((c) => !banned(c)) : ctx.slot.candidates;
    if (kept.length !== ctx.slot.candidates.length) await write(slotIndex, { ...ctx.slot, candidates: kept, pickedUuid: choosePick(ctx.slot, kept) });
  };

  // A slot with nothing to search finishes up front: the anchor's needs no search to be found, and any other found nothing.
  for (let i = 0; i < contexts.length; i++) if (remaining[i] === 0) await finishSlot(i);

  await mapLimit(jobs, deps.concurrency ?? SEARCH_CONCURRENCY, async ({ slotIndex, what, run }) => {
    if (deps.signal.aborted) throw new Error("aborted");
    try {
      results[slotIndex]!.push(await run());
    } catch (err) {
      if (deps.signal.aborted) throw err;
      refused[slotIndex] = true;
      if (isRateLimited(err) || (err as { rateLimited?: unknown } | null)?.rateLimited === true) rateLimited = true;
      deps.log.warn(`splice search failed for ${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (--remaining[slotIndex]! === 0) await finishSlot(slotIndex);
  });

  const order = (a: string, b: string) => song.plan.slots.findIndex((s) => s.id === a) - song.plan.slots.findIndex((s) => s.id === b);
  failedSlotIds.sort(order);
  refusedSlotIds.sort(order);
  return { song: withSlots(), failedSlotIds, refusedSlotIds, rateLimited };
}

/**
 * Set a slot's pick to one of its candidates. Pure; throws on an unknown slot
 * or uuid, and — given `isBanned` — on a candidate from a banned pack, since a
 * ban made after the search leaves that candidate in the list until the next.
 */
export function pickCandidate(song: Song, slotId: string, soundUuid: string, isBanned?: (sound: Pick<Sound, "pack">) => boolean): Song {
  const slot = song.plan.slots.find((s) => s.id === slotId);
  if (!slot) throw new SlotNotFoundError(slotId);
  const candidate = slot.candidates.find((c) => c.uuid === soundUuid);
  if (!candidate) throw new NotACandidateError(slotId, soundUuid);
  if (isBanned?.(candidate)) throw new BannedPackError(slotId, soundUuid, candidate.pack);
  const slots = song.plan.slots.map((s) => (s.id === slotId ? { ...s, pickedUuid: soundUuid } : s));
  return SongSchema.parse({ ...song, plan: { ...song.plan, slots } });
}
