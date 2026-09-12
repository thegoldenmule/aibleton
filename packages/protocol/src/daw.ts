import { formLabels, parseForm } from "./form.ts";
import { beatsPerBar, slotDownloaded } from "./songs.ts";
import type { SampleSlot, Song, SongOccurrence } from "./songs.ts";
import type { ArrangementClip, Clip, DawState, Track } from "./state.ts";

/**
 * How a song maps onto the Live set. Live exposes no stable ids, so everything
 * mate owns carries the `[mate]` suffix in its name: its tracks, and its clips
 * (Live copies the name onto every arrangement copy); an arrangement clip is
 * addressed by (track, start beat within 1e-3, name). `dawStatus` is the pure
 * reconcile of a song against a snapshot: it removes as well as adds, but only
 * things with the suffix, and a track only when the song retired it
 * (`plan.retiredTracks`) — an unknown `[mate]` track may be another song's.
 * mate runs the steps (`songwriting/arrange.ts`); the app renders the status.
 */

/** Marks a track or clip as one mate created. Anything without it is the drummer's and is never touched. */
export const MATE_TRACK_SUFFIX = " [mate]";

export function mateTrackName(base: string): string {
  const b = base.trim();
  return b.endsWith(MATE_TRACK_SUFFIX) ? b : `${b}${MATE_TRACK_SUFFIX}`;
}

export function isMateTrack(track: Pick<Track, "name">): boolean {
  return track.name.endsWith(MATE_TRACK_SUFFIX);
}

/** A clip mate imported, or an arrangement copy Live made from one: the suffix rides on the name. */
export function isMateClip(clip: Pick<Clip, "name"> | Pick<ArrangementClip, "name">): boolean {
  return clip.name.endsWith(MATE_TRACK_SUFFIX);
}

/** Indexes of the tracks mate owns in a snapshot. */
export function ownedTrackIndexes(session: Pick<DawState, "tracks"> | null | undefined): Set<number> {
  const out = new Set<number>();
  for (const t of session?.tracks ?? []) if (isMateTrack(t)) out.add(t.index);
  return out;
}

/** `"Bass [mate]"`, or `"Bass 2 [mate]"` when that name is taken, and so on. */
export function uniqueTrackName(base: string, taken: ReadonlySet<string>): string {
  const b = base.trim().replace(/\s*\[mate\]$/, "");
  for (let n = 1; ; n++) {
    const candidate = mateTrackName(n === 1 ? b : `${b} ${n}`);
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Session scene (clip slot row) for a section label: labels in form order, one scene each. -1 when unknown.
 * A form with more sections than the set has scenes is reported (`no-scene`), not fixed: the fork can add a
 * scene (`create_scene`), but the set's scene count is the drummer's layout, so mate does not grow it on its own.
 */
export function sceneIndexOf(song: Pick<Song, "template">, label: string): number {
  return formLabels(parseForm(song.template.form)).indexOf(label);
}

/**
 * Name for the session clip holding a slot's sample. Live copies it onto every arrangement clip made
 * from it, so the `[mate]` suffix is what marks those copies as mate's to remove or trim later.
 */
export function liveClipName(slot: Pick<SampleSlot, "label" | "resolved">): string {
  const file = slot.resolved?.fileName ?? "";
  return `${slot.label} · ${file.replace(/\.[A-Za-z0-9]{1,5}$/, "") || slot.resolved?.soundUuid || "sample"}${MATE_TRACK_SUFFIX}`;
}

/** What the connected Remote Script can do beyond adding; all four come from the vendored fork. */
export interface AbletonCapabilities {
  deleteTrack: boolean;
  deleteArrangementClip: boolean;
  trimArrangementClip: boolean;
  createScene: boolean;
}

export const ALL_CAPABILITIES: Readonly<AbletonCapabilities> = Object.freeze({ deleteTrack: true, deleteArrangementClip: true, trimArrangementClip: true, createScene: true });
export const NO_CAPABILITIES: Readonly<AbletonCapabilities> = Object.freeze({ deleteTrack: false, deleteArrangementClip: false, trimArrangementClip: false, createScene: false });

/** One thing mate must do in Live to bring the set closer to the song. */
export type ArrangeStep =
  | { type: "setTempo"; bpm: number }
  | { type: "createTrack"; partId: string; name: string }
  | { type: "importClip"; partId: string; slotId: string; track: number; scene: number; path: string; name: string }
  /** The slot's scene holds a different sample (a re-pick): delete it, then import. */
  | { type: "replaceClip"; partId: string; slotId: string; track: number; scene: number; path: string; name: string }
  /** A mate clip sits in a scene no slot of that part uses any more (the part rested that section everywhere). */
  | { type: "removeClip"; track: number; scene: number; name: string; path: string | null }
  /** A mate copy in the arrangement that no placement wants: an old pick, a rested occurrence, a shorter form. */
  | { type: "deleteArrangementClip"; track: number; atBeat: number; name: string; path: string | null }
  | { type: "placeClip"; partId: string; slotId: string; track: number; scene: number; atBeat: number }
  /** A copy that overruns where its section ends (the tail fill, or a clip longer than the section). */
  | { type: "trimArrangementClip"; partId: string; slotId: string; track: number; atBeat: number; endBeat: number }
  | { type: "createLocator"; name: string; atBeat: number }
  /** A track the song retired (its part was removed). Always last, highest index first, since indexes shift. */
  | { type: "deleteTrack"; track: number; name: string };

export type DawTrackState =
  /** Found in the set under its name. */
  | "in-live"
  /** Not in the set (yet, or any more); it will be created. */
  | "pending"
  /** Listed in `plan.retiredTracks` and still in the set; it will be deleted. */
  | "retired";

export interface DawTrackStatus {
  /** The part this track plays; null for a retired track, whose part is gone from the song. */
  partId: string | null;
  /** The Live track name, chosen when the track is created. */
  name: string | null;
  /** Index in the snapshot, or null when the track is not in Live (yet, or any more). */
  index: number | null;
  state: DawTrackState;
}

export type DawSlotState =
  /** The sample is not on disk, so there is nothing to import. */
  | "waiting"
  /** The part's track has fewer scenes than the form has sections; mate does not add scenes on its own. */
  | "no-scene"
  /** On disk but not in Live: the track or the clip is still to come. */
  | "pending"
  /** The scene holds a different sample; it will be replaced. */
  | "stale"
  | "in-live";

export interface DawSlotStatus {
  slotId: string;
  partId: string;
  scene: number;
  state: DawSlotState;
  /** Clip length Live reports after import; null until then. Live's auto-warp decides it, mate cannot. */
  lengthBeats: number | null;
  /** What the plan wanted: loopBars in beats. */
  expectedBeats: number;
}

export interface DawPlacementStatus {
  slotId: string;
  partId: string;
  occurrence: number;
  repeat: number;
  atBeat: number;
  placed: boolean;
  /** Only on a copy that must end before the clip does (the tail of a section): true once Live has it that short. */
  trimmed?: boolean;
}

export interface DawStatus {
  tracks: DawTrackStatus[];
  slots: DawSlotStatus[];
  placements: DawPlacementStatus[];
  /** Everything still to do, in an order that is safe to run top to bottom against this snapshot. */
  steps: ArrangeStep[];
  /** Things mate cannot fix through Live's MCP server, for the drummer. */
  notes: string[];
}

export interface DawStatusOptions {
  /** What the connected Live can do; defaults to everything. A missing capability turns its steps into notes. */
  can?: AbletonCapabilities;
}

const EPS = 1e-3;

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < EPS;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Live may report a resolved or relocated path; the file name is the fallback identity. */
function samePath(a: string | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a === b || baseName(a) === baseName(b);
}

function findTrack(session: DawState, name: string | null): Track | null {
  if (!name) return null;
  return session.tracks.find((t) => t.name === name && isMateTrack(t)) ?? null;
}

/** Locator label for an occurrence: `a1`, `b1`, `a2`... counting occurrences of each label. */
export function locatorName(timeline: readonly SongOccurrence[], occurrence: SongOccurrence): string {
  const n = timeline.filter((o) => o.label === occurrence.label && o.index <= occurrence.index).length;
  return `${occurrence.label}${n}`;
}

/** One arrangement copy the plan wants on a track, and the clip found there if any. */
interface ExpectedCopy {
  slotId: string;
  partId: string;
  occurrence: number;
  repeat: number;
  scene: number;
  atBeat: number;
  /** Where the copy must end: the clip's own length, or the section's end when that comes first. */
  endBeat: number;
  /** True when `endBeat` is short of the clip's length, so the copy needs a trim once placed. */
  needsTrim: boolean;
  found: ArrangementClip | null;
}

/**
 * Reconcile a song against a Live snapshot. Pure. With no snapshot every slot
 * is pending and there are no steps: nothing can be planned blind.
 */
export function dawStatus(song: Song, session: DawState | null | undefined, opts: DawStatusOptions = {}): DawStatus {
  const { plan } = song;
  const can = opts.can ?? ALL_CAPABILITIES;
  const bpb = beatsPerBar(plan.timeSignature);
  const notes: string[] = [];
  const steps: ArrangeStep[] = [];

  const tracks: DawTrackStatus[] = plan.tracks.map((t) => ({ partId: t.partId, name: t.liveName, index: null, state: "pending" }));
  const slots: DawSlotStatus[] = plan.slots.map((s) => ({
    slotId: s.id,
    partId: s.partId,
    scene: sceneIndexOf(song, s.label),
    state: slotDownloaded(s) ? "pending" : "waiting",
    lengthBeats: null,
    expectedBeats: s.loopBars * bpb,
  }));
  const placements: DawPlacementStatus[] = plan.placements.flatMap((p) =>
    Array.from({ length: p.repeats }, (_, repeat) => ({
      slotId: p.slotId,
      partId: p.partId,
      occurrence: p.occurrence,
      repeat,
      atBeat: p.startBeat + repeat * p.loopBars * bpb,
      placed: false,
    })),
  );
  if (!session) return { tracks, slots, placements, steps, notes: ["no Ableton snapshot yet"] };

  // Tracks: found by the name mate gave them; missing ones are created at the end of the set.
  const firstRun = plan.tracks.every((t) => t.liveName === null);
  if (firstRun && !near(session.transport.tempo, plan.bpm)) steps.push({ type: "setTempo", bpm: plan.bpm });
  const taken = new Set(session.tracks.map((t) => t.name));
  const liveTracks = new Map<string, Track>();
  for (const [i, t] of plan.tracks.entries()) {
    const live = findTrack(session, t.liveName);
    if (live) {
      tracks[i]!.index = live.index;
      tracks[i]!.state = "in-live";
      liveTracks.set(t.partId, live);
      continue;
    }
    const name = t.liveName ?? uniqueTrackName(t.name, taken);
    taken.add(name);
    tracks[i]!.name = name;
    if (t.liveName) notes.push(`track ${JSON.stringify(t.liveName)} is no longer in the set; it will be created again`);
    steps.push({ type: "createTrack", partId: t.partId, name });
  }

  // Session clips: one scene per section label, holding the slot's downloaded sample.
  const slotById = new Map(plan.slots.map((s) => [s.id, s]));
  const liveClips = new Map<string, Clip>();
  const replaced: ArrangeStep[] = [];
  const imported: ArrangeStep[] = [];
  for (const status of slots) {
    if (status.state === "waiting") continue;
    const slot = slotById.get(status.slotId)!;
    const track = liveTracks.get(slot.partId);
    if (!track) continue; // pending: the track comes first
    if (status.scene < 0 || status.scene >= track.clipSlots.length) {
      status.state = "no-scene";
      notes.push(`${track.name} has ${track.clipSlots.length} scenes but section ${slot.label} needs scene ${status.scene + 1}; add a scene in Live`);
      continue;
    }
    const path = slot.resolved!.localPath!;
    const clip = track.clipSlots[status.scene]!.clip;
    const base = { partId: slot.partId, slotId: slot.id, track: track.index, scene: status.scene, path, name: liveClipName(slot) };
    if (!clip) {
      imported.push({ type: "importClip", ...base });
    } else if (samePath(clip.filePath, path)) {
      status.state = "in-live";
      status.lengthBeats = clip.length;
      liveClips.set(slot.id, clip);
      if (clip.length > 0 && !near(clip.length % status.expectedBeats, 0) && !near(status.expectedBeats % clip.length, 0)) {
        notes.push(`${clip.name || slot.id}: Live made it ${clip.length} beats, the plan wanted ${status.expectedBeats}; check its warp markers`);
      }
    } else {
      status.state = "stale";
      replaced.push({ type: "replaceClip", ...base });
    }
  }
  steps.push(...replaced, ...imported);

  // Session clips mate made in a scene no slot of that part uses any more: the part rests that section everywhere now.
  const removed: ArrangeStep[] = [];
  for (const t of plan.tracks) {
    const live = liveTracks.get(t.partId);
    if (!live) continue;
    const wanted = new Set(plan.slots.filter((s) => s.partId === t.partId).map((s) => sceneIndexOf(song, s.label)));
    for (const cs of live.clipSlots) {
      if (cs.clip && isMateClip(cs.clip) && !wanted.has(cs.index)) {
        removed.push({ type: "removeClip", track: live.index, scene: cs.index, name: cs.clip.name, path: cs.clip.filePath ?? null });
      }
    }
  }
  steps.push(...removed);

  // Arrangement: per track, the copies the plan wants (back to back at the clip's real length, the last one cut
  // to the section's end) against the mate clips that are there. A copy is identified by name and start beat.
  const deletes: ArrangeStep[] = [];
  const blockedDeletes = new Map<string, number>();
  const placementSteps: ArrangeStep[] = [];
  const blockedTrims = new Map<string, number>();
  const byPlacement = new Map<string, DawPlacementStatus[]>();
  for (const p of placements) {
    const key = `${p.slotId}:${p.occurrence}`;
    byPlacement.set(key, [...(byPlacement.get(key) ?? []), p]);
  }
  const placementsOut: DawPlacementStatus[] = [];
  for (const t of plan.tracks) {
    const live = liveTracks.get(t.partId);
    const own = plan.placements.filter((p) => p.partId === t.partId);
    if (!live) {
      for (const p of own) placementsOut.push(...(byPlacement.get(`${p.slotId}:${p.occurrence}`) ?? []));
      continue;
    }
    const expected: ExpectedCopy[] = [];
    // Names whose session clip is not in Live yet: their copies cannot be judged, so they are left as they are.
    const unjudged = new Set<string>();
    const judged = new Set<string>();
    for (const p of own) {
      const slot = slotById.get(p.slotId)!;
      const name = liveClipName(slot);
      const clip = liveClips.get(p.slotId);
      if (!clip) {
        unjudged.add(name);
        placementsOut.push(...(byPlacement.get(`${p.slotId}:${p.occurrence}`) ?? []));
        continue;
      }
      judged.add(name);
      const length = clip.length > 0 ? clip.length : p.loopBars * bpb;
      const occurrenceEnd = p.startBeat + p.lengthBeats;
      const full = Math.floor(p.lengthBeats / length + EPS);
      const tail = p.lengthBeats - full * length;
      const copies = full + (tail > EPS ? 1 : 0);
      for (let repeat = 0; repeat < copies; repeat++) {
        const atBeat = p.startBeat + repeat * length;
        const endBeat = Math.min(atBeat + length, occurrenceEnd);
        expected.push({
          slotId: p.slotId,
          partId: p.partId,
          occurrence: p.occurrence,
          repeat,
          scene: sceneIndexOf(song, slot.label),
          atBeat,
          endBeat,
          needsTrim: endBeat < atBeat + length - EPS,
          found: null,
        });
      }
    }
    const copyName = new Map(expected.map((e) => [e.slotId, liveClipName(slotById.get(e.slotId)!)]));
    let foreign = 0;
    for (const c of live.arrangementClips) {
      if (!isMateClip(c)) {
        foreign++;
        continue;
      }
      if (unjudged.has(c.name) && !judged.has(c.name)) continue;
      const match = expected.find((e) => copyName.get(e.slotId) === c.name && near(e.atBeat, c.startTime));
      if (match) match.found = c;
      else if (can.deleteArrangementClip) deletes.push({ type: "deleteArrangementClip", track: live.index, atBeat: c.startTime, name: c.name, path: c.filePath ?? null });
      else blockedDeletes.set(live.name, (blockedDeletes.get(live.name) ?? 0) + 1);
    }
    if (foreign > 0) notes.push(`${live.name} has ${foreign} clip${foreign === 1 ? "" : "s"} mate did not make; left alone`);

    // Time order per track, each tail copy trimmed right after it is placed, so it never cuts the copy that follows.
    expected.sort((a, b) => a.atBeat - b.atBeat);
    for (const e of expected) {
      const placed = e.found !== null;
      const overruns = e.found !== null && e.found.endTime > e.endBeat + EPS;
      const status: DawPlacementStatus = { slotId: e.slotId, partId: e.partId, occurrence: e.occurrence, repeat: e.repeat, atBeat: e.atBeat, placed };
      if (e.needsTrim) status.trimmed = placed && !overruns;
      placementsOut.push(status);
      if (!placed) placementSteps.push({ type: "placeClip", partId: e.partId, slotId: e.slotId, track: live.index, scene: e.scene, atBeat: e.atBeat });
      if (!placed ? e.needsTrim : overruns) {
        if (can.trimArrangementClip) placementSteps.push({ type: "trimArrangementClip", partId: e.partId, slotId: e.slotId, track: live.index, atBeat: e.atBeat, endBeat: e.endBeat });
        else blockedTrims.set(live.name, (blockedTrims.get(live.name) ?? 0) + 1);
      }
    }
  }
  steps.push(...deletes, ...placementSteps);
  for (const [name, n] of blockedDeletes) notes.push(`${n} old cop${n === 1 ? "y" : "ies"} on ${name} need the fork's Remote Script to delete (delete_arrangement_clip); cut them by hand`);
  for (const [name, n] of blockedTrims) notes.push(`${n} cop${n === 1 ? "y" : "ies"} on ${name} overrun${n === 1 ? "s" : ""} the section; trimming needs the fork's Remote Script (set_arrangement_clip_end)`);

  // Locators along the form, when the source reports them (the stub and the real server both do).
  if (session.locators) {
    for (const occ of plan.timeline) {
      const name = locatorName(plan.timeline, occ);
      if (!session.locators.some((l) => near(l.time, occ.startBeat))) steps.push({ type: "createLocator", name, atBeat: occ.startBeat });
    }
  }

  // Retired tracks: only names the song itself listed, only when still in the set as a `[mate]` track, and never
  // a name a plan track uses now. Last, highest index first, because every delete shifts the indexes above it.
  const inUse = new Set(plan.tracks.map((t) => t.liveName).filter((n): n is string => n !== null));
  const retired: Extract<ArrangeStep, { type: "deleteTrack" }>[] = [];
  for (const name of new Set(plan.retiredTracks)) {
    if (inUse.has(name)) continue;
    const live = findTrack(session, name);
    if (!live) continue;
    tracks.push({ partId: null, name, index: live.index, state: "retired" });
    if (can.deleteTrack) retired.push({ type: "deleteTrack", track: live.index, name });
    else notes.push(`track ${JSON.stringify(name)} is retired; deleting it needs the fork's Remote Script (delete_track)`);
  }
  retired.sort((a, b) => b.track - a.track);
  steps.push(...retired);

  return { tracks, slots, placements: placementsOut, steps, notes };
}

/** True when every downloaded slot is in Live with all its placements, and nothing of mate's is left over. */
export function fullyArranged(status: DawStatus): boolean {
  return status.steps.length === 0 && status.slots.some((s) => s.state === "in-live");
}
