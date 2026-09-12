"use client";

import type { BanRecord } from "@aibleton/protocol";
import { ErrorNote } from "../../components/ui/ErrorNote";
import { WorkspacePanel } from "../../components/WorkspacePanel";
import { shortName } from "../../lib/format";
import { useBans } from "../../lib/useBans";

/**
 * The Splice packs the drummer has banned: one card each, newest first, with
 * the sound the ban was made from when there was one. The only gesture is the
 * unban, and it is a single click — banning took two, and a ban is cheap to
 * make again from any clip. Nothing here touches a song: lifting a ban lets the
 * pack back into the *next* search, and a song's picks stay where they are.
 */
export default function BansPage() {
  const { bans, loading, busy, lastError, unban } = useBans();

  async function lift(id: string) {
    try {
      await unban(id);
    } catch {
      /* surfaced through useBans().lastError */
    }
  }

  return (
    <WorkspacePanel title="banned packs" meta={loading ? "loading…" : `${bans.length} ${bans.length === 1 ? "pack" : "packs"}`}>
      <ErrorNote message={lastError} />

      {loading ? (
        <p className="text-xs text-muted">Loading…</p>
      ) : bans.length === 0 ? (
        <p className="text-xs text-muted">
          {lastError
            ? "Could not load the banned packs — see the error above."
            : "Nothing banned. Click a clip on the song page and use “ban pack” under its candidates: none of that pack's loops will come back from a search until you unban it here."}
        </p>
      ) : (
        <div className="@container flex min-h-0 flex-1 flex-col">
          <ul className="grid min-h-0 min-w-0 flex-1 auto-rows-min grid-cols-1 gap-2 overflow-y-auto @min-[47rem]:grid-cols-2 @min-[62rem]:grid-cols-3">
            {bans.map((ban) => (
              <BanCard key={ban.id} ban={ban} busy={busy} onUnban={() => void lift(ban.id)} />
            ))}
          </ul>
        </div>
      )}
    </WorkspacePanel>
  );
}

function BanCard({ ban, busy, onUnban }: { ban: BanRecord; busy: boolean; onUnban: () => void }) {
  return (
    <li className="flex flex-col gap-1.5 rounded-sm border border-line bg-panel p-2.5">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h4 className="flex items-center gap-1.5 truncate text-sm font-medium" title={ban.pack}>
            <span className="text-audio" aria-hidden="true">
              ⊘
            </span>
            <span className="truncate">{ban.pack}</span>
          </h4>
          <span className="font-mono text-[10px] text-muted/70" title={new Date(ban.bannedAt).toLocaleString()}>
            banned {new Date(ban.bannedAt).toLocaleDateString()}
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onUnban}
          className="shrink-0 rounded-sm border border-line px-2 py-0.5 text-[11px] text-muted hover:border-accent-2/60 hover:text-accent-2 disabled:cursor-not-allowed disabled:opacity-40"
          title="Let this pack back into the next search. Picks already in a song stay as they are."
        >
          unban
        </button>
      </div>
      {ban.reason ? <p className="text-xs text-foreground/80">{ban.reason}</p> : null}
      {ban.from ? (
        <p className="truncate font-mono text-[10px] text-muted" title={ban.from.fileName}>
          from {shortName(ban.from.fileName)}
        </p>
      ) : null}
    </li>
  );
}
