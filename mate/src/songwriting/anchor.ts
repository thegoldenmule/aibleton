import { FULL_MIX_ROLE, MAX_BPM, MAX_LOOP_BARS, MIN_BPM, SongAnchorSchema, loopBarsAt, partId } from "@aibleton/protocol";
import type { Band, BandPart, BpmRange, BriefPart, LoopBars, SongAnchor, SongBrief } from "@aibleton/protocol";
import type { Sound } from "../ports/splice/types.ts";
import { ROLE_WORDS } from "./resolve.ts";

/**
 * A song built on one Splice sound: the decisions that make it the song's centre rather than a
 * hint. Pure. The service looks the sound up; compose calls these to choose who plays it, to pin
 * the brief to it, and to know which genre a band should be staffed for.
 */

/** A one-shot cannot carry a section; the service turns this into a sentence for the drummer. */
export class AnchorNotALoopError extends Error {
  constructor(readonly fileName: string) {
    super(`${fileName} is a one-shot, and a song can only be built on a loop`);
  }
}

/** The looked-up sound as the song writes it down. @throws AnchorNotALoopError */
export function toAnchor(sound: Sound): SongAnchor {
  if (sound.type !== "loop") throw new AnchorNotALoopError(sound.fileName);
  return SongAnchorSchema.parse({
    uuid: sound.uuid,
    fileName: sound.fileName,
    url: sound.url,
    bpm: sound.bpm,
    key: sound.key,
    durationSec: sound.durationSec,
    pack: sound.pack,
    ...(sound.packTitle ? { packTitle: sound.packTitle } : {}),
    tags: sound.tags,
    genres: sound.genres ?? [],
    bars: loopBarsAt(sound, { numerator: 4, denominator: 4 }),
    type: "loop",
  });
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * The role a sound plays, from its tags and file name. A songstarter or construction-kit loop is
 * a whole mix (`FULL_MIX_ROLE`) whatever instruments it names; otherwise the role whose words it
 * carries most, tags before the file name. A loop that names no instrument is treated as a full
 * mix too — doubling an unknown sound with a band part is the worse guess.
 */
export function anchorRole(anchor: Pick<SongAnchor, "tags" | "fileName">): string {
  const tagWords = anchor.tags.flatMap(words);
  const all = [...tagWords, ...words(anchor.fileName)];
  const joined = anchor.tags.map((t) => t.toLowerCase()).join(" | ");
  if (all.some((w) => ROLE_WORDS[FULL_MIX_ROLE]!.includes(w)) || /full mix|song starter|construction kit/.test(joined)) return FULL_MIX_ROLE;
  let best: string | null = null;
  let top = 0;
  for (const [role, roleWords] of Object.entries(ROLE_WORDS)) {
    if (role === FULL_MIX_ROLE) continue;
    // A tag says what the sound is; a file name only hints. Tags count double.
    const score = tagWords.filter((w) => roleWords.includes(w)).length * 2 + words(anchor.fileName).filter((w) => roleWords.includes(w)).length;
    if (score > top) {
      top = score;
      best = role;
    }
  }
  return best ?? FULL_MIX_ROLE;
}

/** What the anchor's part is called on the stage plot and in Live. */
function anchorPartName(role: string): string {
  return role === FULL_MIX_ROLE ? "songstarter" : `linked ${role}`;
}

export interface AnchorPart {
  /** The band with the anchor's part in it: the part the band already had, or a new one first in line. */
  band: Band;
  part: BandPart;
  /** True when the part was minted for the anchor rather than found on the band. */
  added: boolean;
}

/**
 * Who plays the anchor. A band part of the anchor's role takes it (the one whose name the sound's
 * words mention, else the first); a band without one gets a part minted for it, first in track
 * order, because it is the song's centre. A full mix always gets its own part: no band player is
 * a whole mix. The band returned is a copy; the library's record is untouched.
 */
export function anchorPart(band: Band, anchor: SongAnchor): AnchorPart {
  const role = anchorRole(anchor);
  const soundWords = new Set([...anchor.tags.flatMap(words), ...words(anchor.fileName)]);
  const sameRole = band.parts.filter((p) => p.role === role);
  const existing = sameRole.find((p) => words(p.name).some((w) => soundWords.has(w))) ?? sameRole[0];
  if (role !== FULL_MIX_ROLE && existing) return { band, part: existing, added: false };
  const name = anchorPartName(role);
  const part: BandPart = {
    id: partId(role, name, new Set(band.parts.map((p) => p.id))),
    role,
    name,
    brief: `The linked Splice loop ${anchor.fileName}${anchor.packTitle ? ` from ${anchor.packTitle}` : anchor.pack ? ` from ${anchor.pack}` : ""}`,
  };
  return { band: { ...band, parts: [part, ...band.parts] }, part, added: true };
}

/** The anchor's tempo, halved or doubled only to fit the song's range. Null when the sound has none. */
export function anchorBpm(anchor: Pick<SongAnchor, "bpm">): number | null {
  if (anchor.bpm === null || anchor.bpm <= 0) return null;
  let bpm = anchor.bpm;
  while (bpm > MAX_BPM) bpm /= 2;
  while (bpm < MIN_BPM) bpm *= 2;
  return Math.round(bpm);
}

/** Narrowest and widest search window kept around a pinned tempo. */
const MIN_WINDOW = 8;
const MAX_WINDOW = 20;

/** The model's window width, kept, but centred on the anchor's tempo. */
function pinnedRange(range: BpmRange, target: number): BpmRange {
  const width = Math.min(MAX_WINDOW, Math.max(MIN_WINDOW, range.max - range.min));
  const min = Math.max(MIN_BPM, target - Math.floor(width / 2));
  const max = Math.min(MAX_BPM, target + Math.ceil(width / 2));
  return { min: Math.min(min, target), max: Math.max(max, target), target };
}

/**
 * The anchor's loop length: its own whole bars, as they are — a 6- or 12-bar songstarter loops at
 * 6 or 12, because snapping it to 4/8/16 would cut it short or overlap its copies. Null when the
 * bars are unknown or longer than any slot holds (`MAX_LOOP_BARS`), and the song then holds no loop.
 */
export function anchorLoopBars(anchor: Pick<SongAnchor, "bars">): LoopBars | null {
  if (anchor.bars === null || anchor.bars < 1 || anchor.bars > MAX_LOOP_BARS) return null;
  return anchor.bars;
}

/**
 * The brief as the anchor dictates it, whatever the model said: the anchor's tempo and key (the
 * key's root always, its mode when the sound has one), its part kept and looping at the sound's
 * own length, and `brief.anchor` naming that part. Deterministic and applied by compose to every
 * briefer's answer, so a scripted brief is pinned exactly as a model's is.
 */
export function pinBriefToAnchor(brief: SongBrief, anchor: SongAnchor, partId: string): SongBrief {
  const target = anchorBpm(anchor);
  const loopBars = anchorLoopBars(anchor);
  const note = brief.parts.find((p) => p.partId === partId);
  const pinnedPart = {
    partId,
    keep: true,
    brief: note?.brief ?? null,
    soundHints: note?.soundHints ?? [],
    loopBars: loopBars ?? note?.loopBars ?? 8,
  };
  return {
    ...brief,
    bpm: target === null ? brief.bpm : pinnedRange(brief.bpm, target),
    key: anchor.key ? { root: anchor.key.root, mode: anchor.key.mode ?? brief.key.mode } : brief.key,
    parts: note ? brief.parts.map((p) => (p.partId === partId ? pinnedPart : p)) : [pinnedPart, ...brief.parts],
    anchor: { partId },
  };
}

/**
 * How many band parts may play beside a full-mix anchor. A songstarter already carries groove,
 * bass and harmony; a whole band on top of it doubles everything, so the band is cut down to a
 * couple of parts that add what such a loop usually lacks.
 */
export const FULL_MIX_COMPANIONS = 2;

/**
 * Roles in the order they add something to a songstarter, best first: hand percussion and a top
 * line are what one usually lacks; bass and harmony are what it already has; drums come last
 * because the drummer is playing them. A role not listed ranks with synth.
 */
const COMPANION_ORDER = ["percussion", "vocals", "horns", "strings", "fx", "synth", "guitar", "keys", "bass", "drums"] as const;

function companionRank(role: string): number {
  const i = (COMPANION_ORDER as readonly string[]).indexOf(role);
  return i >= 0 ? i : COMPANION_ORDER.indexOf("synth");
}

export interface Thinned {
  brief: SongBrief;
  /** The band parts the cap took out (set `keep: false`), in band order. */
  dropped: BandPart[];
}

/**
 * Cut the band down around a full-mix anchor, deterministically, whatever the brief said: of the
 * parts the brief kept, at most `FULL_MIX_COMPANIONS` stay — the ones it kept explicitly first,
 * then by `COMPANION_ORDER`, then in band order — and the rest are set `keep: false`, so
 * `applyFeedback` takes them off the song's band copy (no track, no slot, no empty row). Parts the
 * brief adds count toward the same cap. A brief whose anchor is not a full mix comes back as it was.
 */
export function thinAroundFullMix(brief: SongBrief, band: Band, partId: string): Thinned {
  const anchorPart = band.parts.find((p) => p.id === partId);
  if (!anchorPart || anchorPart.role !== FULL_MIX_ROLE) return { brief, dropped: [] };
  const notes = new Map(brief.parts.map((p) => [p.partId, p]));
  const kept = band.parts
    .map((part, index) => ({ part, index, note: notes.get(part.id) }))
    .filter(({ part, note }) => part.id !== partId && note?.keep !== false)
    .sort((x, y) => Number(x.note === undefined) - Number(y.note === undefined) || companionRank(x.part.role) - companionRank(y.part.role) || x.index - y.index);
  const stay = new Set(kept.slice(0, FULL_MIX_COMPANIONS).map(({ part }) => part.id));
  const dropped = kept.filter(({ part }) => !stay.has(part.id)).sort((x, y) => x.index - y.index).map(({ part }) => part);
  if (dropped.length === 0 && brief.bandFeedback.addParts.length <= FULL_MIX_COMPANIONS - stay.size) return { brief, dropped };
  const out = new Set(dropped.map((p) => p.id));
  const off = (part: BandPart): BriefPart => ({ partId: part.id, keep: false, brief: null, soundHints: [], loopBars: 8 });
  const parts = brief.parts.map((p) => (out.has(p.partId) ? { ...p, keep: false } : p));
  for (const part of dropped) if (!notes.has(part.id)) parts.push(off(part));
  return {
    brief: {
      ...brief,
      parts,
      bandFeedback: { ...brief.bandFeedback, addParts: brief.bandFeedback.addParts.slice(0, Math.max(0, FULL_MIX_COMPANIONS - stay.size)) },
    },
    dropped,
  };
}
