"use client";

import { useEffect, useRef } from "react";
import { clipRefKey } from "@aibleton/protocol";
import { ComposingState } from "../components/ComposingState";
import { EmptyState } from "../components/EmptyState";
import { SongTransport } from "../components/SongTransport";
import { SongView } from "../components/SongView";
import { WorkspacePanel } from "../components/WorkspacePanel";
import { FALLBACK_ADAPTERS } from "../lib/status";
import { useBans } from "../lib/useBans";
import { useMate } from "../lib/useMate";
import { useClipSelection } from "../lib/workspace";

/** The bandmate's picture of the song it is working on. Ableton shows Ableton's. */
export default function SongPage() {
  const {
    state,
    lastError,
    activity,
    downloadProgress,
    resolveSounds,
    pickSound,
    downloadSounds,
    addPart,
    removePart,
    setPlaying,
    buildInLive,
  } = useMate();

  const { bans, ban } = useBans();

  const daw = state?.daw ?? null;
  const song = state?.song ?? null;
  const { clips, toggle, clear, prune } = useClipSelection();
  // A ref names a placement; when the song rests or drops it, the ref goes too, and a new song starts
  // with none — the same band composes the same ids, so keys matching is no proof the clip is the same.
  const songId = song?.id ?? null;
  const lastSongId = useRef(songId);
  const placementKeys = song ? song.plan.placements.map((p) => `${clipRefKey(p)}:${p.slotId}`).join("|") : "";
  useEffect(() => {
    if (songId !== lastSongId.current) {
      lastSongId.current = songId;
      clear();
      return;
    }
    const keep = new Set(placementKeys.split("|"));
    prune((ref) => keep.has(`${clipRefKey(ref)}:${ref.slotId}`));
  }, [songId, placementKeys, clear, prune]);
  const adapters = state?.adapters ?? FALLBACK_ADAPTERS;
  // One busy signal from the server, split back out for the buttons that each mean one thing.
  // Whoever asked for the work — this tab, another one, or the bandmate itself — it shows here.
  const resolving = activity?.kind === "resolve";
  const downloading = activity?.kind === "download";
  const arranging = activity?.kind === "arrange";
  // A part coming in, going out or changing where it plays: brief, but a second edit must wait for it.
  const editing = activity?.kind === "edit";

  return (
    <WorkspacePanel
      title="song"
      meta={
        <div className="flex flex-wrap items-baseline justify-end gap-x-3 gap-y-1">
          {song ? <span>{song.plan.tracks.length} tracks · composed {new Date(song.createdAt).toLocaleTimeString()}</span> : null}
          <SongTransport plan={song?.plan ?? null} transport={daw?.transport ?? null} />
        </div>
      }
    >
      {!state ? (
        <EmptyState error={lastError} />
      ) : activity?.kind === "compose" ? (
        <ComposingState activity={activity} />
      ) : song ? (
        <SongView
          key={song.id}
          song={song}
          session={daw}
          spliceStub={adapters.splice === "stub"}
          abletonStub={adapters.ableton === "stub"}
          resolving={resolving}
          downloading={downloading}
          arranging={arranging}
          editing={editing}
          downloadProgress={downloadProgress}
          selection={clips}
          bans={bans}
          // Search is free, so a ban is followed by the search that makes it count: the pack's picks
          // drop out and the slots re-pick from what is left.
          onBanPack={async (pack, from) => {
            await ban(pack, { from });
            await resolveSounds(song.id);
          }}
          onSelectClip={toggle}
          onClearSelection={clear}
          onResolve={() => resolveSounds(song.id)}
          onPick={(slotId, soundUuid) => pickSound(song.id, slotId, soundUuid)}
          onDownload={() => downloadSounds(song.id)}
          onArrange={() => buildInLive(song.id)}
          onAddPart={(body) => addPart(song.id, body)}
          onRemoveTrack={(partId) => removePart(song.id, partId)}
          onSetPlaying={(partId, occurrence, plays) => setPlaying(song.id, partId, occurrence, plays)}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center text-xs text-muted">
          <p>No song yet.</p>
          <p>Tell your bandmate what you want to play and it will pick a template and a band and lay out a song.</p>
        </div>
      )}
    </WorkspacePanel>
  );
}
