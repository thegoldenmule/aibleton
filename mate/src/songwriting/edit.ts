import { SongSchema, partId as mintPartId, sampleSlotId } from "@aibleton/protocol";
import type { BandPart, SampleSlot, Song, SongTrack } from "@aibleton/protocol";
import { buildPlacement, buildSlot } from "./layout.ts";
import { songLineup } from "./lineup.ts";

/** Structural edits to a composed song. Pure; every edit re-validates through the schema. */

export class PartNotFoundError extends Error {
  constructor(readonly partId: string) {
    super(`no part ${JSON.stringify(partId)} in the song`);
  }
}

export class LastPartError extends Error {
  constructor() {
    super("a song needs at least one part");
  }
}

export class OccurrenceNotFoundError extends Error {
  constructor(readonly occurrence: number) {
    super(`no occurrence ${occurrence} in the form`);
  }
}

export class InvalidPartError extends Error {
  constructor(reason: string) {
    super(reason);
  }
}

/**
 * Drop a part from the song: its track, every slot and placement it owned,
 * and its entry in the song's copy of the band. Remaining tracks keep their
 * order and are re-indexed. The brief is left as the model wrote it, so a
 * later `addPart` of the same player finds its notes still there. The Live
 * track it built, if it had one, goes onto `plan.retiredTracks`: that list is
 * the only thing that ever makes `dawStatus` delete a track, so the song says
 * which tracks were its own rather than anything being inferred from the set.
 */
export function removePart(song: Song, partId: string): Song {
  const dropped = song.plan.tracks.find((t) => t.partId === partId);
  if (!dropped) throw new PartNotFoundError(partId);
  if (song.plan.tracks.length === 1) throw new LastPartError();
  const keep = <T extends { partId: string }>(items: readonly T[]) => items.filter((item) => item.partId !== partId);
  const { retiredTracks } = song.plan;
  const retired = dropped.liveName !== null && !retiredTracks.includes(dropped.liveName) ? [...retiredTracks, dropped.liveName] : retiredTracks;
  return SongSchema.parse({
    ...song,
    band: { ...song.band, parts: song.band.parts.filter((p) => p.id !== partId) },
    plan: {
      ...song.plan,
      tracks: keep(song.plan.tracks).map((track, index) => ({ ...track, index })),
      slots: keep(song.plan.slots),
      placements: keep(song.plan.placements),
      retiredTracks: retired,
    },
  });
}

/** What a new part needs: a role at least. Everything else has a sensible default. */
export interface AddPartInput {
  /** Usually one of `ROLES` (bass, keys, percussion…), but free text: the resolver has a fallback query for anything. */
  role: string;
  /** The stage name; the role when omitted. */
  name?: string;
  /** What Splice is searched for; made from the name and role when omitted. */
  brief?: string;
  /**
   * Timeline indexes the part plays in. Omitted, the lineup rule decides (and
   * a part the rule would leave out everywhere plays everywhere instead); an
   * empty list is a part on the stage plot that plays nowhere yet.
   */
  occurrences?: readonly number[];
}

export interface AddPartResult {
  song: Song;
  /** The part as it went into the song's band, with its freshly minted id. */
  part: BandPart;
  /** The slots that came with it, one per section it plays in: what to search Splice for. */
  slotIds: string[];
}

/**
 * Bring a new player into the song: a `BandPart` on the song's copy of the
 * band, a track at the end of the plan (no Live track yet — the next arrange
 * makes one), a slot for every section it plays in and a placement for every
 * occurrence. The inverse of `removePart`, and the way a dropped part comes
 * back: the id is minted from role and name the way staffing does it, so a
 * part removed and added again gets the same slug, with `-2` only when that
 * name is still taken. Nothing is searched here; the slot ids say what to.
 */
export function addPart(song: Song, input: AddPartInput): AddPartResult {
  const role = input.role.trim();
  if (!role) throw new InvalidPartError("a part needs a role");
  const name = input.name?.trim() || role;
  const brief = input.brief?.trim() || (name === role ? role : `${name} (${role})`);
  const { plan } = song;

  const taken = new Set([...song.band.parts.map((p) => p.id), ...plan.tracks.map((t) => t.partId)]);
  // "bass" for a bass called bass, "bass-p" for one called p: the same slugs staffing hands out.
  const part: BandPart = { id: mintPartId(role, name === role ? "" : name, taken), role, name, brief };
  const band = { ...song.band, parts: [...song.band.parts, part] };
  const track: SongTrack = { index: plan.tracks.length, partId: part.id, name, role, kind: "audio", liveName: null };

  const occurrences = input.occurrences === undefined ? ruleOccurrences(song, band, part.id) : explicitOccurrences(song, input.occurrences);

  const slots: SampleSlot[] = [];
  const placements = occurrences.map((occ) => {
    const id = sampleSlotId(part.id, occ.label);
    let slot = slots.find((s) => s.id === id);
    if (!slot) {
      slot = buildSlot(song.template, song.brief, part, occ.label);
      slots.push(slot);
    }
    return buildPlacement(slot, occ);
  });

  const next = SongSchema.parse({
    ...song,
    band,
    plan: { ...plan, tracks: [...plan.tracks, track], slots: [...plan.slots, ...slots], placements: [...plan.placements, ...placements] },
  });
  return { song: next, part, slotIds: slots.map((s) => s.id) };
}

/** Where the lineup rule puts a part the brief never saw; everywhere, when the rule would leave it out entirely. */
function ruleOccurrences(song: Song, band: Song["band"], partId: string): Song["plan"]["timeline"] {
  const lineup = songLineup(song.template, band, song.brief);
  const played = song.plan.timeline.filter((occ) => lineup[occ.index]?.has(partId));
  return played.length > 0 ? played : song.plan.timeline;
}

/** The occurrences asked for, in timeline order and once each. @throws OccurrenceNotFoundError */
function explicitOccurrences(song: Song, indexes: readonly number[]): Song["plan"]["timeline"] {
  const wanted = new Set(indexes);
  for (const index of wanted) if (!song.plan.timeline.some((o) => o.index === index)) throw new OccurrenceNotFoundError(index);
  return song.plan.timeline.filter((occ) => wanted.has(occ.index));
}

/**
 * Bring a part in for one occurrence of the form, or rest it. Coming in
 * reuses the part's slot for that section when it has one (same sound as
 * the other occurrences) and otherwise makes a fresh, unresolved one.
 * Resting drops the placement, and the slot with it when no occurrence
 * plays it any more: its candidates and pick go, the file on disk stays.
 * A no-op when the cell is already as asked.
 */
export function setPlacement(song: Song, partId: string, occurrence: number, plays: boolean): Song {
  const part = song.band.parts.find((p) => p.id === partId);
  if (!part || !song.plan.tracks.some((t) => t.partId === partId)) throw new PartNotFoundError(partId);
  const occ = song.plan.timeline.find((o) => o.index === occurrence);
  if (!occ) throw new OccurrenceNotFoundError(occurrence);
  const { plan } = song;
  const has = plan.placements.some((p) => p.partId === partId && p.occurrence === occurrence);
  if (has === plays) return song;

  const slotId = sampleSlotId(partId, occ.label);
  if (plays) {
    const existing = plan.slots.find((s) => s.id === slotId);
    const slot = existing ?? buildSlot(song.template, song.brief, part, occ.label);
    const placements = [...plan.placements, buildPlacement(slot, occ)].sort((a, b) => a.partId.localeCompare(b.partId) || a.occurrence - b.occurrence);
    return SongSchema.parse({ ...song, plan: { ...plan, slots: existing ? plan.slots : [...plan.slots, slot], placements } });
  }
  const placements = plan.placements.filter((p) => !(p.partId === partId && p.occurrence === occurrence));
  const stillPlayed = placements.some((p) => p.slotId === slotId);
  return SongSchema.parse({ ...song, plan: { ...plan, slots: stillPlayed ? plan.slots : plan.slots.filter((s) => s.id !== slotId), placements } });
}
