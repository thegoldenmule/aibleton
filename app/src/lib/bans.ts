import { BanListResponseSchema, BanResponseSchema, DeleteBanResponseSchema, type BanRecord } from "@aibleton/protocol";
import { request } from "./mate";

/**
 * The Splice packs the drummer has banned. A ban is keyed by the pack's name
 * (`banId(pack)`), so the client says which record it is writing: `PUT`, never
 * `POST`. Nothing here touches a song — banning changes what the *next* search
 * may return, and the song page follows a ban with a search of its own.
 */

/** Every ban mate holds, newest first. */
export async function listBans(): Promise<BanRecord[]> {
  const { bans } = await request("/bans", BanListResponseSchema);
  return bans;
}

/** Writes a whole ban record under its own id. Banning a pack twice is one ban. */
export async function putBan(ban: BanRecord): Promise<BanRecord> {
  const { ban: saved } = await request(`/bans/${encodeURIComponent(ban.id)}`, BanResponseSchema, {
    method: "PUT",
    body: JSON.stringify({ ban }),
  });
  return saved;
}

/** The unban. True when there was a ban to lift. */
export async function deleteBan(id: string): Promise<boolean> {
  const { deleted } = await request(`/bans/${encodeURIComponent(id)}`, DeleteBanResponseSchema, { method: "DELETE" });
  return deleted;
}
