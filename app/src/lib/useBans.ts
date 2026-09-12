"use client";

import { useCallback, useState } from "react";
import { banId, type BanRecord } from "@aibleton/protocol";
import { deleteBan, listBans, putBan } from "./bans";
import { errorMessage } from "./errors";
import { useMate } from "./useMate";

export interface BansView {
  bans: BanRecord[];
  /** True until the opening snapshot lands. */
  loading: boolean;
  /** True while a ban or unban is in flight. */
  busy: boolean;
  lastError: string | null;
  refresh: () => Promise<void>;
  /** Bans a pack by name. `from` is the sound the drummer was looking at, kept so the card can say where the ban came from. */
  ban: (pack: string, opts?: { reason?: string; from?: BanRecord["from"] }) => Promise<BanRecord>;
  /** The unban, by the ban's id. True when there was one to lift. */
  unban: (id: string) => Promise<boolean>;
}

/** One empty list, so a library that has not arrived yet does not re-render the page every time. */
const NO_BANS: BanRecord[] = [];

/**
 * Holds the ban list and the two things that can be done to it. The list is
 * not this hook's state: bans ride the one `/events` stream and `useMate()`
 * holds the fold, so a ban made on the song page is already on the bans page
 * when you walk there. Neither call touches a song; the song page follows a
 * ban with its own search.
 */
export function useBans(): BansView {
  const { bans, patchBans, replaceBans } = useMate();
  const [busy, setBusy] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  /** Manual re-fetch. Nothing calls it on a schedule — the stream is the loader. */
  const refresh = useCallback(async () => {
    try {
      replaceBans(await listBans());
      setLastError(null);
    } catch (err) {
      setLastError(errorMessage(err));
    }
  }, [replaceBans]);

  const ban = useCallback(
    async (pack: string, opts: { reason?: string; from?: BanRecord["from"] } = {}) => {
      setBusy(true);
      try {
        const saved = await putBan({
          id: banId(pack),
          kind: "pack",
          pack: pack.trim(),
          bannedAt: Date.now(),
          ...(opts.reason?.trim() ? { reason: opts.reason.trim() } : {}),
          ...(opts.from ? { from: opts.from } : {}),
        });
        setLastError(null);
        // The response, not the request: it carries mate's normalisation, and the fold's
        // same-reference rule lets the streamed event land on top of it as a no-op.
        patchBans({ type: "ban.saved", ban: saved });
        return saved;
      } catch (err) {
        setLastError(errorMessage(err));
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [patchBans],
  );

  const unban = useCallback(
    async (id: string) => {
      setBusy(true);
      try {
        const deleted = await deleteBan(id);
        setLastError(null);
        // Only a real delete is an event; mate appends nothing for an id it never held.
        if (deleted) patchBans({ type: "ban.deleted", id });
        return deleted;
      } catch (err) {
        setLastError(errorMessage(err));
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [patchBans],
  );

  return { bans: bans ?? NO_BANS, loading: bans === null, busy, lastError, refresh, ban, unban };
}
