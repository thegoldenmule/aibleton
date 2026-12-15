import { useState } from "react";
import { clipRefKey, ROLES, sampleSlotId, songAnchor, slotDownloaded, type AddPartRequest, type ClipRef, type DawPlacementStatus, type DawSlotStatus, type DawStatus, type Placement, type SampleSlot, type Song } from "@aibleton/protocol";
import { letterClass } from "./FormStrip";
import { roleClass } from "./BandRoster";
import { shortName } from "../lib/format";

/** Narrowest an occurrence column may get, so a 1-bar section still shows its letter. */
const MIN_COL_PX = 72;
const PX_PER_BAR = 14;
const HEADER_PX = 200;

/**
 * The song as it will be arranged: one column per form occurrence, one row per
 * track, in each cell the part x section slot looped to fill the occurrence.
 * Clicking a cell — clip or rest — selects it for the bandmate ("this"); shift-
 * or meta-click adds more ("these"); the grid itself or Escape clears. Clips of
 * the same slot light up fainter: a pick is per part x section. A click on a rest
 * never adds a part; the "play" button on a selected rest does, as "rest" on a
 * clip sits it out. The dashed row under the tracks adds a part where the lineup
 * rule puts it. Scrolls horizontally on its own; vertical scroll is the column's.
 */
export function SongArrangement({
  song,
  daw,
  selection,
  bannedSlotIds,
  onSelect,
  onClearSelection,
  busy,
  resolving,
  onAddPart,
  onRemoveTrack,
  onSetPlaying,
}: {
  song: Song;
  /** What of the song is in the Live set, from the session snapshot. */
  daw: DawStatus;
  /** The cells the drummer has clicked, clips and rests, in click order. */
  selection: readonly ClipRef[];
  /** Slots whose pick is from a pack banned since the last search; their clips wear a `⊘` until a search replaces them. */
  bannedSlotIds: ReadonlySet<string>;
  /** A cell was clicked; `additive` when shift or meta was held. */
  onSelect: (ref: ClipRef, additive: boolean) => void;
  onClearSelection: () => void;
  busy: boolean;
  /** True while Splice is being searched: clips still without candidates pulse. */
  resolving: boolean;
  /** Brings a new player into the song. Rejects when mate refused, so the row keeps what was typed. */
  onAddPart: (body: AddPartRequest) => Promise<void>;
  /** Drops a part and all its clips, e.g. the drums when the drummer is the one playing. */
  onRemoveTrack: (partId: string) => void;
  /** Brings a part in for one occurrence, or rests it. */
  onSetPlaying: (partId: string, occurrence: number, plays: boolean) => void;
}) {
  const { plan } = song;
  const [confirmPartId, setConfirmPartId] = useState<string | null>(null);
  const [newRole, setNewRole] = useState<string>(ROLES[0]);
  const [newName, setNewName] = useState("");
  // Guards the double click that lands before mate's `edit` activity has come back down the stream.
  const [adding, setAdding] = useState(false);
  const canRemove = plan.tracks.length > 1;

  const addPart = () => {
    const name = newName.trim();
    setAdding(true);
    onAddPart({ role: newRole, ...(name ? { name } : {}) })
      .then(() => setNewName(""))
      .catch(() => undefined)
      .finally(() => setAdding(false));
  };
  const slotById = new Map(plan.slots.map((s) => [s.id, s]));
  const anchored = songAnchor(song);
  const dawSlot = new Map(daw.slots.map((s) => [s.slotId, s]));
  const dawTrack = new Map(daw.tracks.map((t) => [t.partId, t]));
  const dawPlacements = new Map<string, DawPlacementStatus[]>();
  for (const p of daw.placements) {
    const key = `${p.slotId}:${p.occurrence}`;
    dawPlacements.set(key, [...(dawPlacements.get(key) ?? []), p]);
  }
  const byTrack = new Map<string, Map<number, Placement>>();
  for (const p of plan.placements) {
    let row = byTrack.get(p.partId);
    if (!row) byTrack.set(p.partId, (row = new Map()));
    row.set(p.occurrence, p);
  }
  const selectedKeys = new Set(selection.map(clipRefKey));
  const selectedSlots = new Set(selection.map((ref) => ref.slotId));

  const colStyle = (bars: number) => ({ flexGrow: bars, flexBasis: 0, minWidth: Math.max(MIN_COL_PX, bars * PX_PER_BAR) });

  return (
    <div
      className="shrink-0 select-none overflow-x-auto outline-none"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClearSelection();
      }}
      onClick={(e) => {
        // The grid itself, not a clip, one of the buttons on it or the add-part form: a click on nothing clears.
        if (!(e.target as HTMLElement).closest("button, a, [data-clip], [data-form]")) onClearSelection();
      }}
    >
      <div className="flex min-w-max flex-col gap-1.5">
        {/* Header: the form, aligned with the columns below. */}
        <div className="grid gap-2" style={{ gridTemplateColumns: `${HEADER_PX}px 1fr` }}>
          <div className="flex items-end px-2 text-[10px] uppercase tracking-wider text-muted">bar</div>
          <div className="flex gap-1">
            {plan.timeline.map((occ) => (
              <div
                key={occ.index}
                className={`flex h-9 items-center justify-between rounded-sm border px-2 ${letterClass(occ.label)}`}
                style={colStyle(occ.bars)}
                title={`${occ.label} · ${occ.bars} bars · starts at bar ${occ.startBar + 1}`}
              >
                <span className="font-mono text-sm font-semibold leading-none">{occ.label}</span>
                <span className="font-mono text-[10px] leading-none opacity-70">
                  {occ.startBar + 1}–{occ.startBar + occ.bars}
                </span>
              </div>
            ))}
          </div>
        </div>

        {plan.tracks.map((track) => {
          const row = byTrack.get(track.partId);
          const live = dawTrack.get(track.partId);
          return (
            <div key={track.partId} className="grid gap-2" style={{ gridTemplateColumns: `${HEADER_PX}px 1fr` }}>
              <div className="flex flex-col justify-between rounded-sm border border-line bg-panel-2 px-2 py-1.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-mono text-[10px] text-muted">{track.index + 1}</span>
                  <span className="truncate text-sm font-medium" title={track.name}>
                    {track.name}
                  </span>
                  {anchored?.partId === track.partId ? (
                    <a
                      href={anchored.anchor.url}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 rounded-sm border border-accent/60 px-1 text-[9px] font-semibold uppercase tracking-wide text-accent"
                      title={`The song is built on this sound: ${anchored.anchor.fileName}`}
                    >
                      linked
                    </a>
                  ) : null}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className={`rounded-sm border px-1 text-[10px] font-semibold ${roleClass(track.role)}`}>{track.role}</span>
                  <span className="rounded-sm bg-audio/20 px-1 text-[10px] font-semibold tracking-wide text-audio">AUDIO</span>
                  {live?.index !== null && live?.index !== undefined ? (
                    <span className="rounded-sm border border-accent-2/60 px-1 font-mono text-[9px] text-accent-2" title={`In Live as track ${live.index + 1}, ${live.name ?? ""}`}>
                      ▶ {live.index + 1}
                    </span>
                  ) : null}
                  <span className="ml-auto flex items-center gap-1">
                    {confirmPartId === track.partId ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmPartId(null);
                            onRemoveTrack(track.partId);
                          }}
                          className="rounded-sm border border-audio/60 px-1.5 text-[10px] font-medium text-audio disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          remove
                        </button>
                        <button type="button" onClick={() => setConfirmPartId(null)} className="rounded-sm border border-line px-1.5 text-[10px] text-muted">
                          keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={busy || !canRemove}
                        onClick={() => setConfirmPartId(track.partId)}
                        className="rounded-sm border border-line px-1.5 text-[10px] text-muted hover:border-audio/60 hover:text-audio disabled:cursor-not-allowed disabled:opacity-40"
                        title={canRemove ? "Remove this track and all its clips from the song" : "A song needs at least one track"}
                      >
                        ✕
                      </button>
                    )}
                  </span>
                </div>
              </div>
              <div className="flex gap-1">
                {plan.timeline.map((occ) => {
                  const placement = row?.get(occ.index);
                  const slot = placement ? slotById.get(placement.slotId) : undefined;
                  // Every cell has a ref: a rest's slot id is the one set_placement would make for it.
                  const ref: ClipRef =
                    placement && slot
                      ? { partId: placement.partId, occurrence: placement.occurrence, slotId: placement.slotId }
                      : { partId: track.partId, occurrence: occ.index, slotId: sampleSlotId(track.partId, occ.label), kind: "rest" };
                  const selected = selectedKeys.has(clipRefKey(ref));
                  return (
                    <div key={occ.index} className="flex gap-px" style={colStyle(occ.bars)}>
                      {placement && slot ? (
                        Array.from({ length: placement.repeats }, (_, i) => (
                          <Clip
                            key={i}
                            slot={slot}
                            placement={placement}
                            repeat={i}
                            label={occ.label}
                            selected={selected}
                            kin={!selected && selectedSlots.has(slot.id)}
                            banned={bannedSlotIds.has(slot.id)}
                            searching={resolving && slot.candidates.length === 0}
                            live={dawSlot.get(slot.id) ?? null}
                            copies={dawPlacements.get(`${slot.id}:${occ.index}`) ?? []}
                            onSelect={(additive) => onSelect(ref, additive)}
                            onRest={busy ? null : () => onSetPlaying(track.partId, occ.index, false)}
                          />
                        ))
                      ) : (
                        <RestCell
                          partName={track.name}
                          label={occ.label}
                          selected={selected}
                          onSelect={(additive) => onSelect(ref, additive)}
                          onPlay={busy ? null : () => onSetPlaying(track.partId, occ.index, true)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}

        {/* Footer: a new part. The right cell stays empty; once added, the part gets a row of its own above. */}
        <form
          data-form
          className="grid gap-2"
          style={{ gridTemplateColumns: `${HEADER_PX}px 1fr` }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && !adding) addPart();
          }}
        >
          <div className="flex flex-col gap-1.5 rounded-sm border border-dashed border-line/70 bg-panel-2/40 px-2 py-1.5">
            <div className="flex items-center gap-1.5">
              <label htmlFor="add-part-role" className="text-[10px] uppercase tracking-wider text-muted">
                add
              </label>
              <select
                id="add-part-role"
                value={newRole}
                disabled={busy || adding}
                onChange={(e) => setNewRole(e.target.value)}
                className="min-w-0 flex-1 rounded-sm border border-line bg-panel-2 px-1.5 py-0.5 font-mono text-xs outline-none focus:border-accent disabled:cursor-not-allowed disabled:opacity-40"
                title="What the new part plays"
              >
                {ROLES.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                id="add-part-name"
                value={newName}
                disabled={busy || adding}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="name (Rhodes, shaker…)"
                aria-label="Stage name for the new part, optional"
                className="min-w-0 flex-1 rounded-sm border border-line bg-panel-2 px-1.5 py-0.5 font-mono text-xs outline-none placeholder:text-muted/50 focus:border-accent disabled:cursor-not-allowed disabled:opacity-40"
              />
              <button
                type="submit"
                disabled={busy || adding}
                className="rounded-sm border border-accent-2/60 px-1.5 py-0.5 text-[10px] font-medium text-accent-2 disabled:cursor-not-allowed disabled:opacity-40"
                title="Bring this part into the song: a track at the end, a slot wherever the lineup puts it, and a free Splice search for those slots"
              >
                add part
              </button>
            </div>
          </div>
          <div />
        </form>
      </div>
    </div>
  );
}

/**
 * An empty cell: the part rests in this occurrence. It selects like a clip, and
 * only once selected does it grow the "play" button that brings the part in —
 * so a stray click on a gap can never spend a Splice search.
 */
function RestCell({
  partName,
  label,
  selected,
  onSelect,
  onPlay,
}: {
  partName: string;
  label: string;
  /** This rest is in the selection. */
  selected: boolean;
  /** `additive` when shift or meta was held. */
  onSelect: (additive: boolean) => void;
  /** Brings the part in for this occurrence; null while an edit cannot be made. */
  onPlay: (() => void) | null;
}) {
  return (
    <div
      data-clip
      className={`group relative flex h-14 min-w-0 flex-1 overflow-hidden rounded-sm border border-dashed hover:border-line${selected ? " border-line ring-1 ring-accent" : " border-line/70"}`}
      title={`${partName} rests here\nclick to select the rest for the bandmate; shift-click for more; “play” on a selected rest brings ${partName} in for this ${label}`}
    >
      <button
        type="button"
        onClick={(e) => onSelect(e.shiftKey || e.metaKey)}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 cursor-pointer items-end px-1.5 py-1 text-left text-[10px] text-muted/50"
      >
        <span className={selected ? "opacity-100" : "opacity-0 group-hover:opacity-100"}>rest</span>
      </button>
      {selected ? (
        <span className="absolute right-1 top-1 flex items-center gap-1">
          <button
            type="button"
            disabled={!onPlay}
            onClick={(e) => {
              e.stopPropagation();
              onPlay?.();
            }}
            className="rounded-sm border border-current/40 bg-panel/70 px-1 text-[10px] leading-tight text-muted opacity-60 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
            title={`Bring ${partName} in for this ${label}: a clip here, sharing the section's pick`}
          >
            play
          </button>
        </span>
      ) : null}
    </div>
  );
}

function Clip({
  slot,
  placement,
  repeat,
  label,
  selected,
  kin,
  banned,
  searching,
  live,
  copies,
  onSelect,
  onRest,
}: {
  slot: SampleSlot;
  placement: Placement;
  repeat: number;
  label: string;
  /** This clip is in the selection. */
  selected: boolean;
  /** Not selected itself, but a selected clip plays the same slot — the pick they share. */
  kin: boolean;
  /** The pick is from a banned pack: the next search replaces it. */
  banned: boolean;
  /** Splice has not answered for this slot yet. */
  searching: boolean;
  /** The slot's session clip in Live, if the snapshot is known. */
  live: DawSlotStatus | null;
  /** The arrangement copies Live has, or is due, for this occurrence. Live's own clip length decides how many. */
  copies: DawPlacementStatus[];
  /** `additive` when shift or meta was held. */
  onSelect: (additive: boolean) => void;
  /** Rests the part for this occurrence; null while an edit cannot be made. */
  onRest: (() => void) | null;
}) {
  const first = repeat === 0;
  const pick = slot.candidates.find((c) => c.uuid === slot.pickedUuid) ?? null;
  const previewUrl = first && pick && pick.url ? pick.url : null;
  const onDisk = slotDownloaded(slot);
  const inLive = live?.state === "in-live";
  const placedCopies = copies.filter((c) => c.placed).length;
  const allPlaced = inLive && copies.length > 0 && placedCopies === copies.length;
  const ring = selected ? " ring-1 ring-accent" : kin ? " ring-1 ring-accent/40" : "";
  const title = [
    slot.id,
    pick ? pick.fileName : "no pick yet",
    `${placement.loopBars}-bar loop, ${repeat + 1} of ${placement.repeats}`,
    slot.query,
    live && live.state !== "waiting" ? `Live: ${live.state}${live.lengthBeats !== null ? `, ${live.lengthBeats} beats` : ""}${copies.length ? `, ${placedCopies}/${copies.length} copies placed` : ""}` : "",
    banned && pick ? `⊘ ${pick.pack} is banned — find sounds again to replace this pick` : "",
    "click to select for the bandmate; shift-click for more",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div
      data-clip
      className={`relative flex h-14 min-w-0 flex-1 overflow-hidden rounded-sm border ${letterClass(label)}${onDisk ? " border-b-4 border-b-accent-2" : ""}${ring}${searching ? " animate-pulse border-dashed" : ""}`}
      title={onDisk ? `${title}\non disk: ${slot.resolved?.localPath ?? ""}` : title}
    >
      <button
        type="button"
        onClick={(e) => onSelect(e.shiftKey || e.metaKey)}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 cursor-pointer flex-col justify-between px-1.5 py-1 text-left"
      >
        <span className={`w-full truncate text-[11px] font-medium leading-tight${first ? (previewUrl ? " pr-24" : " pr-9") : ""}`}>
          {first && banned ? (
            <span className="text-audio" aria-label="from a banned pack">
              ⊘{" "}
            </span>
          ) : null}
          {first ? (pick ? shortName(pick.fileName) : searching ? "searching Splice…" : slot.id) : "↻"}
        </span>
        <span className="font-mono text-[10px] opacity-80">
          {placement.loopBars} bar{placement.loopBars === 1 ? "" : "s"}
          {placement.repeats > 1 ? ` · ${repeat + 1}/${placement.repeats}` : ""}
          {allPlaced ? " · ▶" : onDisk ? " · ✓" : slot.pickedUuid ? " · ○" : searching ? " · …" : " · ?"}
        </span>
      </button>
      {first && allPlaced ? (
        <span className="absolute bottom-1 right-1 rounded-sm bg-accent-2 px-1 text-[9px] font-semibold leading-tight text-black" title="In the Live set: session clip and arrangement copies">
          ▶ in Live
        </span>
      ) : first && inLive ? (
        <span className="absolute bottom-1 right-1 rounded-sm border border-accent-2/60 bg-panel/70 px-1 text-[9px] font-semibold leading-tight text-accent-2" title={`Session clip in Live; ${placedCopies}/${copies.length} arrangement copies placed`}>
          ▶ {placedCopies}/{copies.length}
        </span>
      ) : onDisk && first ? (
        <span className="absolute bottom-1 right-1 rounded-sm bg-accent-2 px-1 text-[9px] font-semibold leading-tight text-black" title="Downloaded from Splice">
          ✓ on disk
        </span>
      ) : null}
      {first ? (
        <span className="absolute right-1 top-1 flex items-center gap-1">
          {previewUrl ? (
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="rounded-sm border border-current/40 bg-panel/70 px-1 text-[10px] leading-tight opacity-80 hover:opacity-100"
              title="Open on splice.com to listen"
            >
              preview ↗
            </a>
          ) : null}
          <button
            type="button"
            disabled={!onRest}
            onClick={(e) => {
              e.stopPropagation();
              onRest?.();
            }}
            className="rounded-sm border border-current/40 bg-panel/70 px-1 text-[10px] leading-tight opacity-60 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
            title={`Rest ${placement.partId} for this ${label}: the part sits out this occurrence`}
          >
            rest
          </button>
        </span>
      ) : null}
    </div>
  );
}
