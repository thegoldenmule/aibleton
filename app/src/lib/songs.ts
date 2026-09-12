import {
  ActiveSongResponseSchema,
  AddPartResponseSchema,
  ArrangeSongResponseSchema,
  DeleteSongResponseSchema,
  DownloadSongResponseSchema,
  ResolveSongResponseSchema,
  SongHistoryResponseSchema,
  SongListResponseSchema,
  SongResponseSchema,
  UndoSongResponseSchema,
  type AddPartRequest,
  type ArrangeSongResponse,
  type DownloadSongResponse,
  type PickSlotRequest,
  type ResolveSongResponse,
  type SetPlacementRequest,
  type Song,
  type SongHistory,
  type UndoSongResponse,
} from "@aibleton/protocol";
import { request } from "./mate";

/** Saved songs, newest first. */
export async function listSongs(): Promise<Song[]> {
  const { songs } = await request("/songs", SongListResponseSchema);
  return songs;
}

/** Makes a saved song the active one. */
export async function activateSong(id: string): Promise<Song> {
  const { song } = await request(`/songs/${encodeURIComponent(id)}/activate`, SongResponseSchema, { method: "POST" });
  return song;
}

/** Clears the active song; returns what was active, if anything. */
export async function clearActiveSong(): Promise<Song | null> {
  const { song } = await request("/songs/active", ActiveSongResponseSchema, { method: "DELETE" });
  return song;
}

/** True when a song was there to delete. */
export async function deleteSong(id: string): Promise<boolean> {
  const { deleted } = await request(`/songs/${encodeURIComponent(id)}`, DeleteSongResponseSchema, { method: "DELETE" });
  return deleted;
}

/** Searches Splice for every slot and stores ranked candidates on the song. Free. */
export function resolveSong(id: string): Promise<ResolveSongResponse> {
  return request(`/songs/${encodeURIComponent(id)}/resolve`, ResolveSongResponseSchema, { method: "POST" });
}

/** Chooses which candidate a slot downloads. */
export async function pickSlot(id: string, body: PickSlotRequest): Promise<Song> {
  const { song } = await request(`/songs/${encodeURIComponent(id)}/pick`, SongResponseSchema, { method: "POST", body: JSON.stringify(body) });
  return song;
}

/** Spends Splice credits: downloads every pending pick. Partial failure comes back as `failed`. */
export function downloadSong(id: string): Promise<DownloadSongResponse> {
  return request(`/songs/${encodeURIComponent(id)}/download`, DownloadSongResponseSchema, { method: "POST" });
}

/** Reconciles the Live set with what the song has on disk: tracks, session clips, arrangement copies, and the removal of mate's own leftovers. Safe to repeat. */
export function arrangeSong(id: string): Promise<ArrangeSongResponse> {
  return request(`/songs/${encodeURIComponent(id)}/arrange`, ArrangeSongResponseSchema, { method: "POST" });
}

/** Brings a part in for one occurrence of the form, or rests it. */
export async function setPlacement(id: string, body: SetPlacementRequest): Promise<Song> {
  const { song } = await request(`/songs/${encodeURIComponent(id)}/placements`, SongResponseSchema, { method: "PUT", body: JSON.stringify(body) });
  return song;
}

/**
 * Brings a new player into the song: a part on the band, a track at the end of the plan, and a
 * free Splice search for its slots alone. Without `occurrences` the lineup rule decides where it plays.
 */
export async function addPart(id: string, body: AddPartRequest): Promise<Song> {
  const { song } = await request(`/songs/${encodeURIComponent(id)}/parts`, AddPartResponseSchema, { method: "POST", body: JSON.stringify(body) });
  return song;
}

/** Drops a part from the song: its track, slots and placements. The last part cannot be removed. */
export async function removePart(id: string, partId: string): Promise<Song> {
  const { song } = await request(`/songs/${encodeURIComponent(id)}/parts/${encodeURIComponent(partId)}`, SongResponseSchema, { method: "DELETE" });
  return song;
}

/** Takes back the last recorded change to the song, whoever made it. An empty stack is a 409, which surfaces as a thrown error. */
export function undoSong(id: string): Promise<UndoSongResponse> {
  return request(`/songs/${encodeURIComponent(id)}/undo`, UndoSongResponseSchema, { method: "POST" });
}

/** Puts back the last change undone. Any new change since has cleared it (409). */
export function redoSong(id: string): Promise<UndoSongResponse> {
  return request(`/songs/${encodeURIComponent(id)}/redo`, UndoSongResponseSchema, { method: "POST" });
}

/** The song's undo and redo stacks, labels and times only. The stream carries the same picture for the active song. */
export async function getSongHistory(id: string): Promise<SongHistory> {
  const { history } = await request(`/songs/${encodeURIComponent(id)}/history`, SongHistoryResponseSchema);
  return history;
}
