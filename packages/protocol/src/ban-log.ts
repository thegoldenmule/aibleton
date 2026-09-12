import { z } from "zod";
import { BanRecordSchema, type BanRecord } from "./bans.ts";
import { eventTypesOf, logEntrySchema, removeById, upsertById, type DocumentKeys, type LogEntry } from "./log.ts";

/**
 * What can happen to the ban list. Coarse like every library: a ban is one
 * small record written whole, so `saved` carries the document and `deleted`
 * the id. The ban's id is derived from the pack name, which is why banning
 * a pack twice folds to one record.
 */
export const BanEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ban.saved"), ban: BanRecordSchema }),
  z.object({ type: z.literal("ban.deleted"), id: z.string() }),
]);
export type BanEvent = z.infer<typeof BanEventSchema>;

/** Every `BanEvent` type, derived from the union so it cannot fall behind it. */
export const BAN_EVENT_TYPES: readonly BanEvent["type"][] = eventTypesOf(BanEventSchema);

/** Both survive a restart: a ban the drummer made and then lost would come back as the sound they banned. */
export const DURABLE_BAN_EVENT_TYPES = ["ban.saved", "ban.deleted"] as const;

/** Events that describe *now* and are never written down. Empty, as for the other libraries. */
export const VOLATILE_BAN_EVENT_TYPES = [] as const;

export type DurableBanEventType = (typeof DURABLE_BAN_EVENT_TYPES)[number];
export type VolatileBanEventType = (typeof VOLATILE_BAN_EVENT_TYPES)[number];

/** Compile-time guard: a new variant stops typechecking until it is classified above. */
type Unclassified = Exclude<BanEvent["type"], DurableBanEventType | VolatileBanEventType>;
const _exhaustive: Unclassified extends never ? true : never = true;
void _exhaustive;

/** The on-disk form, identical to the live form today; the seam for the day it is not. */
export const JournaledBanEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ban.saved"), ban: BanRecordSchema }),
  z.object({ type: z.literal("ban.deleted"), id: z.string() }),
]);
export type JournaledBanEvent = z.infer<typeof JournaledBanEventSchema>;

/** One line of `bans.jsonl`. `seq` is dense per log and only ever grows. */
export const BanLogEntrySchema = logEntrySchema(JournaledBanEventSchema);
export type BanLogEntry = LogEntry<JournaledBanEvent>;

/** The durable projection of a ban event. */
export function toJournaledBan(event: BanEvent): JournaledBanEvent {
  switch (event.type) {
    case "ban.saved":
      return { type: "ban.saved", ban: event.ban };
    case "ban.deleted":
      return { type: "ban.deleted", id: event.id };
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** The event a ban log line stands for. */
export function fromJournaledBan(event: JournaledBanEvent): BanEvent {
  switch (event.type) {
    case "ban.saved":
      return { type: "ban.saved", ban: event.ban };
    case "ban.deleted":
      return { type: "ban.deleted", id: event.id };
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** Newest ban first, with the id breaking a shared millisecond. */
const BAN_KEYS: DocumentKeys<BanRecord> = { idOf: (ban) => ban.id, sortKey: (ban) => ban.bannedAt };

/**
 * The one fold of `BanEvent` into the list. Mate's store, the replay of
 * `bans.jsonl` and the app's SSE fold all run this, so the three pictures
 * cannot drift. Same reference back when an event changes nothing, which is
 * what reconcile and the app's local patch both rely on.
 */
export function applyBanEvent(bans: readonly BanRecord[], event: BanEvent): readonly BanRecord[] {
  switch (event.type) {
    case "ban.saved":
      return upsertById(bans, event.ban, BAN_KEYS);
    case "ban.deleted":
      return removeById(bans, event.id, BAN_KEYS.idOf);
    default: {
      const never: never = event;
      void never;
      return bans;
    }
  }
}

/** The whole list in one frame: the SSE `bans.snapshot` payload and, via `BanListResponseSchema`, the body of `GET /bans`. */
export const BanLibrarySchema = z.object({ bans: z.array(BanRecordSchema) });
export type BanLibrary = z.infer<typeof BanLibrarySchema>;
