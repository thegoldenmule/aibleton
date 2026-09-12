import { z } from "zod";
import { BandPartSchema } from "./bands.ts";
import type { SongHistory } from "./api.ts";
import { eventTypesOf, logEntrySchema, sameDocument, type LogEntry } from "./log.ts";
import { InvalidPartError, LastPartError, OccurrenceNotFoundError, PartNotFoundError, applyAddedPart, removePart, setPlacement } from "./song-edit.ts";
import { SongSchema, SpliceCandidateSchema, type Song } from "./songs.ts";

/**
 * What can happen to one song. Unlike the four library logs this one is
 * **fine-grained**: a song mutates incrementally, and undo is the reason it is
 * a log at all, so each event is one decision. The payload rule: anything a
 * later event refers to by id, or that came from outside (the model, Splice,
 * Live), is written down; anything derivable from state already in the log is
 * not. Growth: a resolve writes ~5 KB per slot and nothing is compacted, so a
 * long-lived song can reach ~1 MB — acceptable for a per-song file today.
 */

const Step = z.string().min(1);
const Seq = z.number().int().nonnegative();

/**
 * `slot.picked` and `placement.set` carry the *arguments* of an edit — the fold
 * re-runs the pure function the service validated with — while `part.added`
 * carries the *result* (minted part, decided occurrences) and `slot.resolved`
 * the candidates Splice answered with, because a fold must not depend on
 * minting or the network. An opening carries the whole song: the brief is model
 * output and the template and band copies are the snapshot the song promised.
 */
export const SongEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("song.composed"), song: SongSchema, step: Step }),
  z.object({ type: z.literal("song.adopted"), song: SongSchema, step: Step }),
  z.object({
    type: z.literal("slot.resolved"),
    slotId: z.string().min(1),
    candidates: z.array(SpliceCandidateSchema),
    /** `choosePick` runs in the service, so the pick this search landed on rides along. */
    pickedUuid: z.string().nullable(),
    step: Step,
  }),
  z.object({ type: z.literal("slot.picked"), slotId: z.string().min(1), uuid: z.string().min(1), step: Step }),
  z.object({ type: z.literal("placement.set"), partId: z.string().min(1), occurrence: z.number().int().min(0), plays: z.boolean(), step: Step }),
  z.object({ type: z.literal("part.added"), part: BandPartSchema, occurrences: z.array(z.number().int().min(0)), step: Step }),
  z.object({ type: z.literal("part.removed"), partId: z.string().min(1), step: Step }),
  z.object({ type: z.literal("song.reverted"), toSeq: Seq }),
  z.object({ type: z.literal("song.deleted") }),
  z.object({ type: z.literal("track.arranged"), partId: z.string().min(1), liveName: z.string().min(1) }),
  z.object({ type: z.literal("track.deleted"), liveName: z.string().min(1) }),
  /** Keyed by uuid, not slot: the file belongs to the sound, and every slot picking it is downloaded. */
  z.object({ type: z.literal("slot.downloaded"), soundUuid: z.string().min(1), fileName: z.string(), localPath: z.string().min(1) }),
]);
export type SongEvent = z.infer<typeof SongEventSchema>;

/** Every `SongEvent` type, derived from the union so it cannot fall behind it. */
export const SONG_EVENT_TYPES: readonly SongEvent["type"][] = eventTypesOf(SongEventSchema);

/** One line of `<songsDir>/<id>.jsonl`. `seq` is dense per song and only ever grows. */
export const SongLogEntrySchema = logEntrySchema(SongEventSchema);
export type SongLogEntry = LogEntry<SongEvent>;

/** The first line: the plan and the bookkeeping are seeded from its song. */
export const OPENING_SONG_EVENT_TYPES = ["song.composed", "song.adopted"] as const;
/** The undoable edits, grouped into steps by the `step` id the service minted — one per service call. */
export const PLAN_SONG_EVENT_TYPES = ["slot.resolved", "slot.picked", "placement.set", "part.added", "part.removed"] as const;
/** Facts about Live and disk. Never undone: an overlay derives `liveName`, `retiredTracks` and `resolved` from them. */
export const BOOKKEEPING_SONG_EVENT_TYPES = ["track.arranged", "track.deleted", "slot.downloaded"] as const;
/** `song.reverted` moves the undo pointer; `song.deleted` ends the log, recorded before the files go so an interrupted delete finishes on the next open. */
export const CONTROL_SONG_EVENT_TYPES = ["song.reverted", "song.deleted"] as const;

export type OpeningSongEventType = (typeof OPENING_SONG_EVENT_TYPES)[number];
export type PlanSongEventType = (typeof PLAN_SONG_EVENT_TYPES)[number];
export type BookkeepingSongEventType = (typeof BOOKKEEPING_SONG_EVENT_TYPES)[number];
export type ControlSongEventType = (typeof CONTROL_SONG_EVENT_TYPES)[number];

/**
 * Compile-time guard: a new `SongEvent` variant leaves `Unclassified`
 * non-empty, so this line stops typechecking until the variant is put in one
 * of the four lists above. Which class an event is decides how the fold treats
 * it, and that is not something a new event may skip.
 */
type Unclassified = Exclude<SongEvent["type"], OpeningSongEventType | PlanSongEventType | BookkeepingSongEventType | ControlSongEventType>;
const _exhaustive: Unclassified extends never ? true : never = true;
void _exhaustive;

export type OpeningSongEvent = Extract<SongEvent, { type: OpeningSongEventType }>;
export type PlanSongEvent = Extract<SongEvent, { type: PlanSongEventType }>;

export function isOpeningSongEvent(event: SongEvent): event is OpeningSongEvent {
  return (OPENING_SONG_EVENT_TYPES as readonly string[]).includes(event.type);
}

export function isPlanSongEvent(event: SongEvent): event is PlanSongEvent {
  return (PLAN_SONG_EVENT_TYPES as readonly string[]).includes(event.type);
}

// ---- state ------------------------------------------------------------------

/** One undo unit: the plan events one service call wrote, under the `step` it minted. */
export interface SongStep {
  id: string;
  firstSeq: number;
  lastSeq: number;
  /** When the step began: the `at` of its first line. */
  at: number;
  label: string;
  events: LogEntry<PlanSongEvent>[];
}

/** A downloaded sound: what `slot.downloaded` recorded, and what the overlay puts on every slot picking it. */
export interface SongDownload {
  soundUuid: string;
  fileName: string;
  localPath: string;
}

export interface SongLogState {
  /** The projection: plan plus overlay. Null before the opening and after `song.deleted`. */
  song: Song | null;
  /** The plan events alone, before the overlay. Internal to the fold; read it in tests. */
  plan: Song | null;
  /** The opening's song, stripped, from which a revert rebuilds the plan. */
  opening: Song | null;
  /** The opening's step. A plan event under it extends the floor rather than starting a step. */
  floorStep: string | null;
  /** The seq undoing everything returns to: the last floor line. */
  floorSeq: number;
  floor: LogEntry<PlanSongEvent>[];
  /** Steps in effect, oldest first; undo takes `live.at(-1)`. */
  live: SongStep[];
  /** Steps reverted away, the most recently reverted **last**; redo takes `redo.at(-1)`. */
  redo: SongStep[];
  /** Live track name per part, from `track.arranged`; dropped by `track.deleted`. */
  arranged: Record<string, string>;
  /** Retired names the opening carried that no part of the plan owns. */
  orphans: string[];
  downloads: Record<string, SongDownload>;
  /** The seq of the last line that changed this state. */
  lastSeq: number;
  deleted: boolean;
}

export function emptySongLog(): SongLogState {
  return {
    song: null,
    plan: null,
    opening: null,
    floorStep: null,
    floorSeq: 0,
    floor: [],
    live: [],
    redo: [],
    arranged: {},
    orphans: [],
    downloads: {},
    lastSeq: 0,
    deleted: false,
  };
}

// ---- overlay ----------------------------------------------------------------

type Bookkeeping = Pick<SongLogState, "arranged" | "orphans" | "downloads">;

/** The song with its Live and disk bookkeeping removed: what the plan events describe. */
function strip(song: Song): Song {
  return {
    ...song,
    plan: {
      ...song.plan,
      tracks: song.plan.tracks.map((t) => ({ ...t, liveName: null })),
      retiredTracks: [],
      slots: song.plan.slots.map((s) => ({ ...s, resolved: null })),
    },
  };
}

/**
 * The bookkeeping laid over the plan. A part's track is whatever Live name was
 * arranged for it; an arranged name no part owns any more is retired (so a
 * removed part's track is deleted, and undoing the removal gets it back
 * unless `track.deleted` has already dropped it); a slot is downloaded iff
 * its own pick is — wherever that pick was downloaded, so re-picking a sound
 * another slot has on disk is free without any copying between slots.
 */
function overlay(plan: Song, bk: Bookkeeping): Song {
  const owned = new Set(plan.plan.tracks.map((t) => t.partId));
  const retiredTracks: string[] = [];
  for (const name of [...bk.orphans, ...Object.entries(bk.arranged).filter(([partId]) => !owned.has(partId)).map(([, name]) => name)]) {
    if (!retiredTracks.includes(name)) retiredTracks.push(name);
  }
  return {
    ...plan,
    plan: {
      ...plan.plan,
      tracks: plan.plan.tracks.map((t) => ({ ...t, liveName: bk.arranged[t.partId] ?? null })),
      retiredTracks,
      slots: plan.plan.slots.map((s) => ({ ...s, resolved: s.pickedUuid ? (bk.downloads[s.pickedUuid] ?? null) : null })),
    },
  };
}

// ---- labels -----------------------------------------------------------------

/**
 * What a step is called in the history list. Past tense: it has happened.
 * `before` is the plan the step's first event applied to; only `slot.picked`
 * reads it, for the file name of the chosen candidate.
 */
export function labelFor(events: readonly PlanSongEvent[], before: Song): string {
  const added = events.find((e) => e.type === "part.added");
  if (added) return `added ${added.part.name} (${added.part.role})`;
  if (events.length > 0 && events.every((e) => e.type === "slot.resolved")) {
    return `searched ${events.length} slot${events.length === 1 ? "" : "s"}`;
  }
  const first = events[0];
  if (!first) return "changed nothing";
  switch (first.type) {
    case "slot.picked": {
      const slot = before.plan.slots.find((s) => s.id === first.slotId);
      const fileName = slot?.candidates.find((c) => c.uuid === first.uuid)?.fileName ?? first.uuid;
      return `picked ${fileName} for ${first.slotId}`;
    }
    case "placement.set":
      return first.plays ? `brought ${first.partId} in for ${first.occurrence + 1}` : `rested ${first.partId} in ${first.occurrence + 1}`;
    case "part.removed":
      return `dropped ${first.partId}`;
    case "slot.resolved":
      return `searched 1 slot`;
    case "part.added":
      return `added ${first.part.name} (${first.part.role})`;
    default: {
      const never: never = first;
      return never;
    }
  }
}

// ---- the fold ---------------------------------------------------------------

/**
 * One plan event onto the plan. Returns the **same reference** for anything
 * that changes nothing — an unknown slot, a pick not among the candidates, a
 * cell already as asked, a part already there or already gone — so the store
 * can drop the line and a replay of one is free. The edit functions throw for
 * what the service would have refused; here that is a no-op, because a line
 * already on disk is not something a fold can reject.
 */
function applyPlan(plan: Song, event: PlanSongEvent): Song {
  switch (event.type) {
    case "slot.resolved": {
      const slot = plan.plan.slots.find((s) => s.id === event.slotId);
      if (!slot) return plan;
      if (slot.pickedUuid === event.pickedUuid && sameDocument(slot.candidates, event.candidates)) return plan;
      const slots = plan.plan.slots.map((s) => (s.id === event.slotId ? { ...s, candidates: event.candidates, pickedUuid: event.pickedUuid } : s));
      return { ...plan, plan: { ...plan.plan, slots } };
    }
    case "slot.picked": {
      const slot = plan.plan.slots.find((s) => s.id === event.slotId);
      if (!slot || slot.pickedUuid === event.uuid || !slot.candidates.some((c) => c.uuid === event.uuid)) return plan;
      const slots = plan.plan.slots.map((s) => (s.id === event.slotId ? { ...s, pickedUuid: event.uuid } : s));
      return { ...plan, plan: { ...plan.plan, slots } };
    }
    case "placement.set":
      return lenient(plan, () => setPlacement(plan, event.partId, event.occurrence, event.plays));
    case "part.added":
      return lenient(plan, () => applyAddedPart(plan, event.part, event.occurrences));
    case "part.removed":
      return lenient(plan, () => removePart(plan, event.partId));
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** Run an edit; its own refusals fold to a no-op, anything else is a bug and propagates. */
function lenient(plan: Song, edit: () => Song): Song {
  try {
    return edit();
  } catch (err) {
    if (err instanceof PartNotFoundError || err instanceof LastPartError || err instanceof OccurrenceNotFoundError || err instanceof InvalidPartError) return plan;
    throw err;
  }
}

/** The plan as the live list says it is: the opening, the floor, then every live step in order. */
function rebuild(state: SongLogState): Song {
  let plan = state.opening!;
  for (const entry of state.floor) plan = applyPlan(plan, entry.event);
  for (const step of state.live) for (const entry of step.events) plan = applyPlan(plan, entry.event);
  return plan;
}

/**
 * The one fold of a song's log. Mate's store folds each line as it is
 * written, and a replay of the file folds the same way; the two cannot drift.
 * Pure, never mutates `state`, and returns the **same reference** when a line
 * changes nothing — the store drops such a line rather than writing it.
 */
export function applySongEvent(state: SongLogState, entry: SongLogEntry): SongLogState {
  const { event, seq, at } = entry;
  if (state.deleted) return state;

  if (isOpeningSongEvent(event)) {
    if (state.song !== null) return state;
    const { song } = event;
    const arranged: Record<string, string> = {};
    for (const track of song.plan.tracks) if (track.liveName !== null) arranged[track.partId] = track.liveName;
    const downloads: Record<string, SongDownload> = {};
    for (const slot of song.plan.slots) {
      if (slot.resolved?.localPath) downloads[slot.resolved.soundUuid] = { soundUuid: slot.resolved.soundUuid, fileName: slot.resolved.fileName, localPath: slot.resolved.localPath };
    }
    const bk: Bookkeeping = { arranged, orphans: [...song.plan.retiredTracks], downloads };
    const plan = strip(song);
    return { ...state, ...bk, song: overlay(plan, bk), plan, opening: plan, floorStep: event.step, floorSeq: seq, lastSeq: seq };
  }

  if (state.song === null || state.plan === null) return state;

  if (isPlanSongEvent(event)) {
    const next = applyPlan(state.plan, event);
    if (next === state.plan) return state;
    const line: LogEntry<PlanSongEvent> = { seq, at, event };
    const base = { ...state, plan: next, song: overlay(next, state), lastSeq: seq };
    // The compose-time search shares the opening's step: it extends the floor, never a live step,
    // so undoing everything returns the searched song rather than an empty one.
    if (event.step === state.floorStep) return { ...base, floorSeq: seq, floor: [...state.floor, line] };
    const top = state.live.at(-1);
    if (top && top.id === event.step) {
      const events = [...top.events, line];
      const extended: SongStep = { ...top, lastSeq: seq, events, label: labelFor(events.map((e) => e.event), state.plan) };
      return { ...base, live: [...state.live.slice(0, -1), extended] };
    }
    // A new step is a new branch: whatever was reverted away is dead for good, like git.
    const step: SongStep = { id: event.step, firstSeq: seq, lastSeq: seq, at, label: labelFor([event], state.plan), events: [line] };
    return { ...base, live: [...state.live, step], redo: [] };
  }

  switch (event.type) {
    case "song.reverted": {
      const moved = revert(state, event.toSeq);
      if (moved === null) return state;
      const plan = rebuild(moved);
      return { ...moved, plan, song: overlay(plan, moved), lastSeq: seq };
    }
    case "track.arranged": {
      const arranged = { ...state.arranged, [event.partId]: event.liveName };
      return { ...state, arranged, song: overlay(state.plan, { ...state, arranged }), lastSeq: seq };
    }
    case "track.deleted": {
      const arranged = Object.fromEntries(Object.entries(state.arranged).filter(([, name]) => name !== event.liveName));
      const orphans = state.orphans.filter((name) => name !== event.liveName);
      const bk = { arranged, orphans, downloads: state.downloads };
      return { ...state, ...bk, song: overlay(state.plan, bk), lastSeq: seq };
    }
    case "slot.downloaded": {
      const downloads = { ...state.downloads, [event.soundUuid]: { soundUuid: event.soundUuid, fileName: event.fileName, localPath: event.localPath } };
      return { ...state, downloads, song: overlay(state.plan, { ...state, downloads }), lastSeq: seq };
    }
    case "song.deleted":
      return { ...state, song: null, deleted: true, lastSeq: seq };
    default: {
      const never: never = event;
      return never;
    }
  }
}

/**
 * Move the pointer. `toSeq` names a live step's last line (or the floor) to
 * undo back to, or a reverted step's last line to redo forward to. Anything
 * else — a dead branch, a line inside a step — is nothing, and `null` says so.
 */
function revert(state: SongLogState, toSeq: number): SongLogState | null {
  const i = toSeq === state.floorSeq ? -1 : state.live.findIndex((s) => s.lastSeq === toSeq);
  if (i !== -1 || toSeq === state.floorSeq) {
    const undone = state.live.slice(i + 1);
    if (undone.length === 0) return null;
    return { ...state, live: state.live.slice(0, i + 1), redo: [...state.redo, ...undone.reverse()] };
  }
  const j = state.redo.findIndex((s) => s.lastSeq === toSeq);
  if (j === -1) return null;
  return { ...state, live: [...state.live, ...state.redo.slice(j).reverse()], redo: state.redo.slice(0, j) };
}

/** Replay a whole log. `foldSongLog(entries)` equals folding them one by one. */
export function foldSongLog(entries: readonly SongLogEntry[]): SongLogState {
  let state = emptySongLog();
  for (const entry of entries) state = applySongEvent(state, entry);
  return state;
}

/** The app's picture of the two stacks: labels and times, no songs. */
export function historyOf(state: SongLogState, songId: string): SongHistory {
  return {
    songId,
    undo: state.live.map(({ at, label }) => ({ at, label })),
    redo: state.redo.map(({ at, label }) => ({ at, label })),
  };
}

/** The `toSeq` an undo writes: the previous live step's last line, or the floor. Null with nothing to undo. */
export function undoTarget(state: SongLogState): number | null {
  if (state.live.length === 0) return null;
  return state.live.at(-2)?.lastSeq ?? state.floorSeq;
}

/** The `toSeq` a redo writes: the most recently reverted step's last line. Null with nothing to redo. */
export function redoTarget(state: SongLogState): number | null {
  return state.redo.at(-1)?.lastSeq ?? null;
}
