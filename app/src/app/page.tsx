"use client";

import { useEffect, useRef } from "react";
import { clipRefKey, isRestRef, sampleSlotId, type ClipRef } from "@aibleton/protocol";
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
    undo,
    redo,
  } = useMate();

  const { bans, ban } = useBans();

  const daw = state?.daw ?? null;
  const song = state?.song ?? null;
  const { clips, toggle, clear, reconcile } = useClipSelection();
  // A ref names a cell, and the song moving under it changes what the cell is, not whether it is selected:
  // a clip that was rested becomes a rest, a rest the part now plays becomes a clip, and only a part or
  // occurrence that is gone drops it. A new song starts with none — the same band composes the same ids,
  // so keys matching is no proof the cell is the same. Idempotent, so running per plan is harmless.
  const songId = song?.id ?? null;
  const plan = song?.plan ?? null;
  const lastSongId = useRef(songId);
  useEffect(() => {
    if (songId !== lastSongId.current) {
      lastSongId.current = songId;
      clear();
      return;
    }
    if (!plan) return;
    const placed = new Map(plan.placements.map((p) => [clipRefKey(p), p.slotId]));
    const parts = new Set(plan.tracks.map((t) => t.partId));
    reconcile((ref): ClipRef | null => {
      const occ = plan.timeline[ref.occurrence];
      if (!occ || !parts.has(ref.partId)) return null;
      const slotId = placed.get(clipRefKey(ref));
      if (slotId !== undefined) return !isRestRef(ref) && ref.slotId === slotId ? ref : { partId: ref.partId, occurrence: ref.occurrence, slotId };
      const restId = sampleSlotId(ref.partId, occ.label);
      return isRestRef(ref) && ref.slotId === restId ? ref : { partId: ref.partId, occurrence: ref.occurrence, slotId: restId, kind: "rest" };
    });
  }, [songId, plan, clear, reconcile]);
  const adapters = state?.adapters ?? FALLBACK_ADAPTERS;
  // One busy signal from the server, split back out for the buttons that each mean one thing.
  // Whoever asked for the work — this tab, another one, or the bandmate itself — it shows here.
  const resolving = activity?.kind === "resolve";
  const downloading = activity?.kind === "download";
  const arranging = activity?.kind === "arrange";
  // A part coming in, going out or changing where it plays: brief, but a second edit must wait for it.
  const editing = activity?.kind === "edit";
  const history = state?.songHistory ?? null;
  // ⌘Z / ⌃Z undoes and ⇧⌘Z / ⌘Y redoes, the same as the ↶/↷ buttons: disabled the same way, and
  // left alone while the drummer is typing in a field so the browser's own undo still works there.
  const busy = resolving || downloading || arranging || editing;
  useEffect(() => {
    if (!songId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      const wantsUndo = key === "z" && !e.shiftKey;
      const wantsRedo = (key === "z" && e.shiftKey) || key === "y";
      if (!wantsUndo && !wantsRedo) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (busy) return;
      const stack = wantsUndo ? history?.undo : history?.redo;
      if (!stack || stack.length === 0) return;
      e.preventDefault();
      void (wantsUndo ? undo(songId) : redo(songId)).catch(() => undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [songId, history, busy, undo, redo]);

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
          history={history}
          onUndo={() => undo(song.id)}
          onRedo={() => redo(song.id)}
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
