import { useState } from "react";
import { bannedPicks, dawStatus, formTotalBars, isRestRef, keyName, parseForm, pendingDownloadUuids, slotDownloaded, type AddPartRequest, type BanRecord, type ClipRef, type DownloadProgress, type DawState, type Song, type SongHistory } from "@aibleton/protocol";
import { shortName } from "../lib/format";
import { CandidateList } from "./CandidateList";
import { FormStrip } from "./FormStrip";
import { SongArrangement } from "./SongArrangement";
import { SongHistoryList } from "./SongHistoryList";

interface Props {
  song: Song;
  /** Ableton's picture of the set, for what of the song is in Live already. */
  session: DawState | null;
  /** True when mate's Splice port is the fixture stub: downloads write placeholder files and spend nothing. */
  spliceStub: boolean;
  /** True when mate's Ableton port is the in-memory stub: "Live" is a pretend set. */
  abletonStub: boolean;
  resolving: boolean;
  downloading: boolean;
  arranging: boolean;
  /** True while mate is changing the plan: a part coming in, going out or moving. */
  editing: boolean;
  downloadProgress: DownloadProgress | null;
  /** The song's undo and redo stacks as mate announced them; null before the first announcement. */
  history: SongHistory | null;
  /** Takes back the last step, whoever made it; rejects when the stack is empty. */
  onUndo: () => Promise<void>;
  onRedo: () => Promise<void>;
  /** The clips the drummer has clicked for the bandmate, in click order; the candidates shown are the last one's slot. */
  selection: readonly ClipRef[];
  /** The banned Splice packs, for marking picks a ban has caught up with. */
  bans: readonly BanRecord[];
  /** Bans a pack and searches again, so its picks are replaced. */
  onBanPack: (pack: string, from: { soundUuid: string; fileName: string }) => Promise<void>;
  onSelectClip: (ref: ClipRef, additive: boolean) => void;
  onClearSelection: () => void;
  onResolve: () => Promise<void>;
  onPick: (slotId: string, soundUuid: string) => Promise<void>;
  onDownload: () => Promise<void>;
  onArrange: () => Promise<void>;
  /** Brings a new player into the song; rejects when mate refused, so the row keeps what was typed. */
  onAddPart: (body: AddPartRequest) => Promise<void>;
  onRemoveTrack: (partId: string) => Promise<void>;
  /** Brings a part in for one occurrence of the form, or rests it. */
  onSetPlaying: (partId: string, occurrence: number, plays: boolean) => Promise<void>;
}

/**
 * The active song as the session mate intends to build: the brief in a row of
 * chips, the form as a roadmap, then the arrangement — every track laid out
 * along the form with its looped clips in each occurrence. Clicking a clip
 * selects it for the bandmate and opens its slot's Splice candidates below.
 * This is mate's state, not Ableton's.
 */
export function SongView({
  song,
  session,
  spliceStub,
  abletonStub,
  resolving,
  downloading,
  arranging,
  editing,
  downloadProgress,
  history,
  onUndo,
  onRedo,
  selection,
  bans,
  onBanPack,
  onSelectClip,
  onClearSelection,
  onResolve,
  onPick,
  onDownload,
  onArrange,
  onAddPart,
  onRemoveTrack,
  onSetPlaying,
}: Props) {
  const { brief, plan } = song;
  const totalBars = formTotalBars(parseForm(song.template.form));
  const [confirmDownload, setConfirmDownload] = useState(false);

  const credits = pendingDownloadUuids(plan).length;
  const hasCandidates = plan.slots.some((s) => s.candidates.length > 0);
  const picked = plan.slots.filter((s) => s.pickedUuid !== null).length;
  const onDisk = plan.slots.filter(slotDownloaded).length;
  const busy = resolving || downloading || arranging || editing;
  const daw = dawStatus(song, session);
  const tracksInLive = daw.tracks.filter((t) => t.index !== null).length;
  const slotsInLive = daw.slots.filter((s) => s.state === "in-live").length;
  const placed = daw.placements.filter((p) => p.placed).length;
  const liveDone = daw.steps.length === 0;
  // The candidates below are for the slot of the clip clicked last: with several selected, that is the one under the mouse.
  // Picks a ban has caught up with: still in the song until the next search replaces them.
  const bannedSlotIds = new Set(bannedPicks(song, bans).map((s) => s.id));
  const bannedClips = plan.placements.filter((p) => bannedSlotIds.has(p.slotId)).length;
  // A rest last has no slot to list candidates for (its slot may not exist yet), so the list hides.
  const lastClip = selection[selection.length - 1];
  const selected = lastClip && !isRestRef(lastClip) ? plan.slots.find((s) => s.id === lastClip.slotId) ?? null : null;
  const selectedTrack = selected ? plan.tracks.find((t) => t.partId === selected.partId) ?? null : null;

  const swallow = (p: Promise<void>) => p.catch(() => undefined);
  const progress = downloading && downloadProgress?.songId === song.id ? downloadProgress : null;
  const progressText = progress
    ? progress.current
      ? `getting ${progress.done + progress.failed + 1} of ${progress.total} · ${shortName(progress.current.fileName)}`
      : `${progress.done} of ${progress.total} done${progress.failed ? `, ${progress.failed} failed` : ""}`
    : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex shrink-0 flex-col gap-2 rounded-sm border border-line bg-panel-2 p-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold">{song.name}</h3>
          <span className="min-w-0 truncate text-xs text-muted" title={song.request.text}>
            “{song.request.text}”
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy || !history || history.undo.length === 0}
              onClick={() => void swallow(onUndo())}
              className="rounded-sm border border-line bg-panel-2 px-2 py-1 font-mono text-xs text-muted disabled:cursor-not-allowed disabled:opacity-40"
              title={history?.undo.length ? `undo: ${history.undo[history.undo.length - 1]!.label} (⌘Z)` : "Nothing to undo"}
              aria-label="undo"
            >
              ↶{history && history.undo.length > 0 ? ` ${history.undo.length}` : ""}
            </button>
            <button
              type="button"
              disabled={busy || !history || history.redo.length === 0}
              onClick={() => void swallow(onRedo())}
              className="rounded-sm border border-line bg-panel-2 px-2 py-1 font-mono text-xs text-muted disabled:cursor-not-allowed disabled:opacity-40"
              title={history?.redo.length ? `redo: ${history.redo[history.redo.length - 1]!.label} (⇧⌘Z)` : "Nothing to redo"}
              aria-label="redo"
            >
              ↷{history && history.redo.length > 0 ? ` ${history.redo.length}` : ""}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void swallow(onResolve())}
              className="rounded-sm border border-accent-2/60 bg-panel-2 px-2.5 py-1 text-xs font-medium text-accent-2 disabled:cursor-not-allowed disabled:opacity-40"
              title="Search Splice for every slot. Free."
            >
              {resolving ? "finding…" : hasCandidates ? "find again" : "find sounds"}
            </button>
            {confirmDownload ? (
              <>
                <span className="text-[11px] text-audio">
                  spend {credits} credit{credits === 1 ? "" : "s"}?
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDownload(false);
                    void swallow(onDownload());
                  }}
                  className="rounded-sm border border-audio/60 px-2 py-0.5 text-[11px] font-medium text-audio disabled:cursor-not-allowed disabled:opacity-40"
                >
                  confirm
                </button>
                <button type="button" onClick={() => setConfirmDownload(false)} className="rounded-sm border border-line px-2 py-0.5 text-[11px] text-muted">
                  cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy || !hasCandidates || credits === 0}
                onClick={() => setConfirmDownload(true)}
                className="rounded-sm bg-accent px-2.5 py-1 text-xs font-semibold text-black disabled:cursor-not-allowed disabled:opacity-40"
                title={
                  !hasCandidates
                    ? "Find sounds first"
                    : credits === 0
                      ? "Every pick is already on disk"
                      : "Download every picked sound. One Splice credit per new sound."
                }
              >
                {downloading ? "getting…" : `get sounds (${credits} credit${credits === 1 ? "" : "s"})`}
              </button>
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-muted">
          <span className="uppercase tracking-wider text-muted/70">live</span>
          <span title="Tracks the bandmate created in the set, named with a [mate] suffix">
            {tracksInLive}/{plan.tracks.length} tracks
          </span>
          <span title="Session clips holding a downloaded sound">
            {slotsInLive}/{plan.slots.length} clips
          </span>
          <span title="Copies laid along the arrangement">
            {placed}/{daw.placements.length} placed
          </span>
          {daw.notes.length ? (
            <span className="truncate text-audio" title={daw.notes.join("\n")}>
              {daw.notes[0]}
              {daw.notes.length > 1 ? ` (+${daw.notes.length - 1})` : ""}
            </span>
          ) : null}
          <button
            type="button"
            disabled={busy || onDisk === 0 || (liveDone && session !== null)}
            onClick={() => void swallow(onArrange())}
            className="ml-auto rounded-sm border border-accent-2/60 bg-panel-2 px-2.5 py-1 text-xs font-medium text-accent-2 disabled:cursor-not-allowed disabled:opacity-40"
            title={
              onDisk === 0
                ? "Get sounds first: only downloaded sounds go into Live"
                : liveDone && session !== null
                  ? "Everything on disk is in Live"
                  : "Create the song's tracks in Live and put every downloaded sound in place; take out mate's own stale copies and retired tracks. Never touches your own tracks or clips."
            }
          >
            {arranging ? "building…" : liveDone && session !== null && slotsInLive > 0 ? "in Live ✓" : "build in Live"}
          </button>
          {abletonStub ? <span className="text-muted/70">ableton stub: a pretend set</span> : null}
        </div>
        {downloading ? (
          <div className="flex items-center gap-2 font-mono text-[10px] text-muted" role="status" aria-live="polite">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
            <span className="truncate">{progressText ?? "asking Splice…"}</span>
            {progress?.lastError ? (
              <span className="truncate text-audio" title={progress.lastError}>
                failed: {progress.lastError}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip tone="accent-2">{keyName(plan.key)}</Chip>
          <Chip>{totalBars} bars</Chip>
          {brief.genres.map((genre) => (
            <Chip key={`g-${genre}`} tone="midi">
              {genre}
            </Chip>
          ))}
          {brief.descriptors.map((word) => (
            <Chip key={`d-${word}`}>{word}</Chip>
          ))}
          {brief.swing !== null ? <Chip>swing {Math.round(brief.swing * 100)}%</Chip> : null}
        </div>
        {bannedClips > 0 ? (
          <p className="text-[11px] text-audio" role="status">
            ⊘ {bannedClips} clip{bannedClips === 1 ? " is" : "s are"} from banned packs — find again to replace {bannedClips === 1 ? "it" : "them"}
          </p>
        ) : null}
        <FormStrip form={song.template.form} sections={song.template.sections} showLegend={false} />
        <p className="text-[11px] text-muted">
          <span className="text-foreground/80">{song.template.name}</span> × <span className="text-foreground/80">{song.band.name}</span>
          {brief.templateFeedback.notes || brief.bandFeedback.notes ? (
            <span title={[brief.templateFeedback.notes, brief.bandFeedback.notes].filter(Boolean).join("\n")}> · notes</span>
          ) : null}
          {spliceStub ? <span className="font-mono text-[10px] text-muted/70"> · splice stub: placeholder files, no credits spent</span> : null}
        </p>
        <SongHistoryList history={history} />
      </div>

      <SongArrangement
        song={song}
        daw={daw}
        selection={selection}
        bannedSlotIds={bannedSlotIds}
        onSelect={onSelectClip}
        onClearSelection={onClearSelection}
        busy={busy}
        resolving={resolving}
        onAddPart={onAddPart}
        onRemoveTrack={(partId) => swallow(onRemoveTrack(partId))}
        onSetPlaying={(partId, occurrence, plays) => swallow(onSetPlaying(partId, occurrence, plays))}
      />

      {selected ? (
        <CandidateList
          slot={selected}
          track={selectedTrack}
          busy={busy}
          bans={bans}
          onPick={(uuid) => swallow(onPick(selected.id, uuid))}
          onBanPack={(pack, from) => swallow(onBanPack(pack, from))}
        />
      ) : null}

      <p className="shrink-0 text-[10px] text-muted/70">
        {plan.slots.length} sample slots · {picked} picked · {onDisk} on disk · {slotsInLive} in Live · “?” no pick yet, “○” picked, “✓” on disk, “▶” in Live · click a clip to select it, shift-click for more, Esc clears · click an empty cell to select the rest, “play” on it brings the part in, “rest” sits a clip out, the last row adds a part
      </p>
    </div>
  );
}

/** Full class strings only — Tailwind cannot see interpolated names. */
const CHIP_CLASS: Record<string, string> = {
  accent: "border-accent/60 bg-accent/15 text-accent",
  "accent-2": "border-accent-2/60 bg-accent-2/15 text-accent-2",
  midi: "border-midi/60 bg-midi/15 text-midi",
  plain: "border-line bg-panel text-muted",
};

function Chip({ children, tone = "plain" }: { children: React.ReactNode; tone?: keyof typeof CHIP_CLASS }) {
  return <span className={`rounded-sm border px-1.5 py-0.5 font-mono text-[10px] ${CHIP_CLASS[tone]}`}>{children}</span>;
}
