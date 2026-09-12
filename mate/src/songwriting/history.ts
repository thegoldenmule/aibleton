import { SongSchema } from "@aibleton/protocol";
import type { Song } from "@aibleton/protocol";
import { reuseDownloadedFrom } from "./download.ts";

/**
 * The pure half of undo. `undoKey` decides whether a service call was a step at
 * all: Live and disk bookkeeping never count, because a track name or a file on
 * disk is a fact about the world, not a decision about the song. `carryForward`
 * decides what restoring a snapshot means once the world has moved on: the plan
 * from the snapshot, the bookkeeping from the song as it is now.
 */

/** JSON with keys in a fixed order, so two songs built by different paths compare by content. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The song with its Live and disk bookkeeping stripped: `tracks[].liveName`,
 * `plan.retiredTracks` and `slots[].resolved`. Two songs with the same key are
 * the same decision, whatever has happened in Live or on disk since.
 */
export function undoKey(song: Song): string {
  const { plan, ...rest } = song;
  const { retiredTracks: _retired, ...planRest } = plan;
  return canonical({
    ...rest,
    plan: {
      ...planRest,
      tracks: plan.tracks.map(({ liveName: _liveName, ...track }) => track),
      slots: plan.slots.map(({ resolved: _resolved, ...slot }) => slot),
    },
  });
}

/**
 * The snapshot as it should be saved *now*: its plan, with the bookkeeping the
 * current song has accumulated since. A part in both keeps the Live track it
 * has now; a part only the snapshot has (undoing a removal) gets its track back
 * only while that track is still retired and waiting to be deleted; a part only
 * the current song has (undoing an add) leaves its track behind as retired; and
 * a pick that is on disk in either song stays downloaded — the file went nowhere.
 */
export function carryForward(snapshot: Song, current: Song): Song {
  const currentByPart = new Map(current.plan.tracks.map((t) => [t.partId, t]));
  const snapshotParts = new Set(snapshot.plan.tracks.map((t) => t.partId));
  const retired = new Set(current.plan.retiredTracks);

  const tracks = snapshot.plan.tracks.map((track) => {
    const now = currentByPart.get(track.partId);
    if (now) return { ...track, liveName: now.liveName };
    if (track.liveName !== null && retired.has(track.liveName)) return track;
    return { ...track, liveName: null };
  });
  const carried = new Set(tracks.map((t) => t.liveName).filter((name): name is string => name !== null));

  const retiredTracks: string[] = [];
  for (const name of [
    ...current.plan.retiredTracks,
    ...current.plan.tracks.filter((t) => !snapshotParts.has(t.partId)).map((t) => t.liveName),
  ]) {
    if (name !== null && !carried.has(name) && !retiredTracks.includes(name)) retiredTracks.push(name);
  }

  const restored: Song = { ...snapshot, plan: { ...snapshot.plan, tracks, retiredTracks } };
  return SongSchema.parse(reuseDownloadedFrom(restored, current));
}
