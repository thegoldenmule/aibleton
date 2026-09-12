import { z } from "zod";
import type { SampleSlot, Song } from "./songs.ts";

/**
 * Splice packs the drummer never wants to hear from again — a global aggregate
 * like bands and recipes, keyed by the pack's **name**, because a name is all
 * Splice's search gives us (`Sound.pack`, off the `**Pack:**` line; no id or
 * url). `packKey` folds case, spacing and punctuation so two spellings are one
 * ban. The empty pack can never be banned and never matches one: banning
 * "nothing" would ban every unlabelled loop at once. One filter point
 * (`resolveSong`, before ranking) and one refusal (`pickCandidate`).
 */

/** Lowercase letters and digits only: what two spellings of the same pack share. */
export function packKey(pack: string): string {
  return pack.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * The ban's document id, and therefore its filename: `pack-<packKey>`, cut to
 * the 64 characters a document id may have. Deterministic per pack so a second
 * ban of the same pack is an upsert, not a duplicate.
 */
export function banId(pack: string): string {
  return `pack-${packKey(pack)}`.slice(0, 64);
}

export const BanRecordSchema = z
  .object({
    id: z.string().min(1),
    /** Only packs can be banned today; the tag is here so a sound-level ban can join without a migration. */
    kind: z.literal("pack"),
    /** The pack name as Splice printed it, trimmed. The key is derived from it, never stored. */
    pack: z.string().trim().min(1),
    /** Why, in the drummer's words. Optional and short: this is a label, not a review. */
    reason: z.string().trim().max(200).optional(),
    /** The sound the ban was made from, when it was made from one — the clip the drummer was looking at. */
    from: z.object({ soundUuid: z.string().min(1), fileName: z.string() }).optional(),
    bannedAt: z.number(),
  })
  .refine((ban) => packKey(ban.pack).length > 0, { message: "pack name has no letters or digits to key on", path: ["pack"] })
  .refine((ban) => ban.id === banId(ban.pack), { message: "id must be banId(pack)", path: ["id"] });
export type BanRecord = z.infer<typeof BanRecordSchema>;

/** True when `pack` is banned. The empty pack never is: an unlabelled loop is not a pack. */
export function isBannedPack(pack: string, bans: readonly Pick<BanRecord, "pack">[]): boolean {
  const key = packKey(pack);
  if (key.length === 0) return false;
  return bans.some((ban) => packKey(ban.pack) === key);
}

/**
 * The slots whose current pick comes from a banned pack, in plan order. A ban
 * made after a search leaves the pick in place until the next search replaces
 * it; this is what the app marks (`⊘`) and counts in the meantime.
 */
export function bannedPicks(song: Pick<Song, "plan">, bans: readonly Pick<BanRecord, "pack">[]): SampleSlot[] {
  if (bans.length === 0) return [];
  return song.plan.slots.filter((slot) => {
    const pick = slot.pickedUuid === null ? undefined : slot.candidates.find((c) => c.uuid === slot.pickedUuid);
    return pick !== undefined && isBannedPack(pick.pack, bans);
  });
}
