import { useState } from "react";
import { isBannedPack, keyName, type BanRecord, type SampleSlot, type SongTrack, type SpliceCandidate } from "@aibleton/protocol";
import { roleClass } from "./BandRoster";

interface Props {
  slot: SampleSlot;
  track: SongTrack | null;
  busy: boolean;
  /** The banned packs: rows from one are tagged and cannot be used, and the header offers to ban the pick's. */
  bans: readonly BanRecord[];
  onPick: (soundUuid: string) => void;
  /** Bans the picked candidate's pack, then searches again. Null when there is nothing to ban from. */
  onBanPack: ((pack: string, from: { soundUuid: string; fileName: string }) => void) | null;
}

function keyLabel(key: SpliceCandidate["key"]): string {
  if (!key) return "—";
  return key.mode ? `${key.root} ${key.mode}` : key.root;
}

/**
 * One slot's Splice candidates, best first. Preview is a link to the sound's
 * page on splice.com: mate never plays audio, and Splice's search results
 * carry none. "use" changes which candidate the slot downloads. The header
 * names the pick's pack and is where a pack gets banned — two clicks, because
 * a ban drops every loop from that pack out of every future search.
 */
export function CandidateList({ slot, track, busy, bans, onPick, onBanPack }: Props) {
  const [confirmBan, setConfirmBan] = useState(false);
  const pick = slot.candidates.find((c) => c.uuid === slot.pickedUuid) ?? null;
  // A pick with no pack has nothing to ban: Splice printed no name, so there is no key to file it under.
  const pickPack = pick && pick.pack ? pick.pack : null;
  const pickBanned = pickPack !== null && isBannedPack(pickPack, bans);

  return (
    <div className="flex shrink-0 flex-col gap-1.5 rounded-sm border border-line bg-panel-2 p-2.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-mono text-xs font-medium">{slot.id}</span>
        {track ? <span className={`rounded-sm border px-1 font-mono text-[9px] ${roleClass(track.role)}`}>{track.role}</span> : null}
        <span className="font-mono text-[10px] text-muted">
          wants {slot.loopBars} bar{slot.loopBars === 1 ? "" : "s"} · {slot.bpm.target} bpm ({slot.bpm.min}–{slot.bpm.max}) · {keyName(slot.key)}
        </span>
        {pickPack ? (
          <span className="ml-auto flex items-center gap-1.5 font-mono text-[10px] text-muted">
            <span title="The Splice pack the picked sound comes from">
              from <span className="text-foreground/80">{pickPack}</span>
            </span>
            {pickBanned ? (
              <span className="rounded-sm border border-audio/60 px-1 text-[10px] text-audio" title="This pack is banned; the next search drops it">
                ⊘ banned
              </span>
            ) : onBanPack && pick ? (
              confirmBan ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmBan(false);
                      onBanPack(pickPack, { soundUuid: pick.uuid, fileName: pick.fileName });
                    }}
                    className="rounded-sm border border-audio/60 px-2 py-0.5 text-[11px] font-medium text-audio disabled:cursor-not-allowed disabled:opacity-40"
                    title={`Never search “${pickPack}” again, then find sounds again to replace its picks`}
                  >
                    ban?
                  </button>
                  <button type="button" onClick={() => setConfirmBan(false)} className="rounded-sm border border-line px-2 py-0.5 text-[11px] text-muted">
                    cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmBan(true)}
                  className="rounded-sm border border-line px-2 py-0.5 text-[11px] text-muted hover:border-audio/60 hover:text-audio disabled:cursor-not-allowed disabled:opacity-40"
                  title="Ban this pack: none of its loops come back from any search. Undo on the banned packs page."
                >
                  ban pack
                </button>
              )
            ) : null}
          </span>
        ) : null}
      </div>
      {slot.candidates.length === 0 ? (
        <p className="text-xs text-muted">no candidates yet — find sounds first</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {slot.candidates.map((c) => {
            const picked = c.uuid === slot.pickedUuid;
            const onDisk = slot.resolved?.soundUuid === c.uuid && slot.resolved.localPath !== null;
            const banned = isBannedPack(c.pack, bans);
            return (
              <li
                key={c.uuid}
                className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm border px-2 py-1 ${picked ? "border-accent/60 bg-accent/10" : "border-line bg-panel"}${banned ? " opacity-60" : ""}`}
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={c.fileName}>
                  {c.fileName}
                </span>
                <span className="font-mono text-[10px] text-muted">
                  {c.bpm ?? "?"} bpm · {keyLabel(c.key)} · {c.bars ?? "?"} bars · score {c.score}
                </span>
                <span
                  className={`rounded-sm border px-1 font-mono text-[9px] ${banned ? "border-audio/60 text-audio" : "border-line text-muted"}`}
                  title={banned ? `${c.pack}: banned — the next search drops it` : c.pack ? `Splice pack: ${c.pack}` : "Splice gave no pack for this sound"}
                >
                  {banned ? "⊘ " : ""}
                  {c.pack || "no pack"}
                </span>
                {onDisk ? <span className="font-mono text-[10px] text-accent-2">✓ on disk</span> : null}
                {c.url ? (
                  <a
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-sm border border-line px-2 py-0.5 text-[11px] text-muted hover:text-foreground"
                    title="Open on splice.com to listen"
                  >
                    preview ↗
                  </a>
                ) : null}
                <button
                  type="button"
                  disabled={busy || picked || banned}
                  onClick={() => onPick(c.uuid)}
                  className="rounded-sm border border-accent/60 px-2 py-0.5 text-[11px] font-medium text-accent disabled:cursor-not-allowed disabled:opacity-40"
                  title={banned ? "From a banned pack" : undefined}
                >
                  {picked ? "picked" : "use"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
