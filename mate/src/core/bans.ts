import { BanRecordSchema, JournaledBanEventSchema, applyBanEvent, fromJournaledBan, toJournaledBan } from "@aibleton/protocol";
import type { BanEvent, BanRecord, JournaledBanEvent } from "@aibleton/protocol";
import type { Logger } from "../log.ts";
import { DocumentStore } from "./document-store.ts";
import type { EventBus } from "./events.ts";
import { isValidDocumentId } from "./ids.ts";
import { LibraryStore, openLibrary, type LibraryOptions, type OpenLibrary } from "./library.ts";

/** True when `id` is safe to use as a ban filename. `banId(pack)` always is; a path parameter may not be. */
export function isValidBanId(id: string): boolean {
  return isValidDocumentId(id);
}

export interface BanStoreOptions {
  /** Directory holding one `<id>.json` per ban. Created lazily. */
  dir: string;
}

/**
 * File-backed ban storage: one JSON file per ban — **the projection**, not the
 * truth. `bans.jsonl` is the truth and `openLibrary` rebuilds the missing files
 * from it at each open.
 */
export class BanStore extends DocumentStore<BanRecord> {
  constructor(opts: BanStoreOptions) {
    super({
      dir: opts.dir,
      schema: BanRecordSchema,
      idOf: (ban) => ban.id,
      kind: "ban",
      sortKey: (ban) => ban.bannedAt,
    });
  }
}

/** The ban library: the fold of `bans.jsonl`, with the record files behind it. */
export type BanLibrary = LibraryStore<BanRecord, BanEvent, JournaledBanEvent>;

export interface BanLibraryOptions {
  /** Directory holding one `<id>.json` per ban: the projection. */
  dir: string;
  /** The ban log, `<config.libraryDir>/bans.jsonl`. Deliberately outside `dir`. */
  path: string;
  events: EventBus<BanEvent>;
  /** The only clock the library has; it never reads the system one. */
  now: () => number;
  log?: Logger;
}

/** Everything `LibraryStore` needs to be a ban library, in one place. */
export function banLibraryOptions(opts: BanLibraryOptions): LibraryOptions<BanRecord, BanEvent, JournaledBanEvent> {
  return {
    events: opts.events,
    docs: new BanStore({ dir: opts.dir }),
    path: opts.path,
    fold: applyBanEvent,
    saved: (ban) => ({ type: "ban.saved", ban }),
    deleted: (id) => ({ type: "ban.deleted", id }),
    toJournaled: toJournaledBan,
    fromJournaled: fromJournaledBan,
    eventSchema: JournaledBanEventSchema,
    mentions: (event) => (event.type === "ban.saved" ? event.ban.id : event.id),
    idOf: (ban) => ban.id,
    createdAt: (ban) => ban.bannedAt,
    schema: BanRecordSchema,
    kind: "ban",
    now: opts.now,
    ...(opts.log ? { log: opts.log } : {}),
  };
}

/** Open the ban library: replay `bans.jsonl`, then reconcile `dir` against it. */
export function createBanLibrary(opts: BanLibraryOptions): Promise<OpenLibrary<BanRecord, BanEvent, JournaledBanEvent>> {
  return openLibrary(banLibraryOptions(opts));
}
