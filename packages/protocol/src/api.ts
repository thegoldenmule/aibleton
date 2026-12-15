import { z } from "zod";
import { ActivitySchema, AdapterStatusSchema, PhaseSchema, DawStateSchema, TranscriptEntrySchema } from "./state.ts";
import { CommandSummarySchema, ExternalCommandSchema } from "./commands.ts";
import { TemplateSchema } from "./templates.ts";
import { TemplateLibrarySchema } from "./template-log.ts";
import { BandRecipeSchema, BandSchema } from "./bands.ts";
import { RecipeLibrarySchema } from "./recipe-log.ts";
import { BanRecordSchema } from "./bans.ts";
import { BanLibrarySchema } from "./ban-log.ts";
import { BandLibrarySchema } from "./band-log.ts";
import { SongSchema } from "./songs.ts";
import { SongLogEntrySchema } from "./song-log.ts";
import { SessionSummarySchema } from "./sessions.ts";

export const HealthResponseSchema = z.object({ ok: z.literal(true), uptimeMs: z.number() });
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/** One step on a song's undo stack, as the app shows it: when, and what the step was called. The snapshot itself stays in mate. */
export const SongHistoryEntrySchema = z.object({ at: z.number(), label: z.string().min(1) });
export type SongHistoryEntry = z.infer<typeof SongHistoryEntrySchema>;

/**
 * A song's undo and redo stacks, oldest first: the **last** `undo` entry is
 * what undo restores next, the last `redo` entry what redo puts back. Per song
 * id — undoing which song is active is not on this stack.
 */
export const SongHistorySchema = z.object({
  songId: z.string().min(1),
  undo: z.array(SongHistoryEntrySchema),
  redo: z.array(SongHistoryEntrySchema),
});
export type SongHistory = z.infer<typeof SongHistorySchema>;

export const StateResponseSchema = z.object({
  daw: DawStateSchema.nullable(),
  phase: PhaseSchema,
  error: z.string().nullable(),
  goal: z.string().nullable(),
  adapters: AdapterStatusSchema,
  recentCommands: z.array(CommandSummarySchema),
  lastMessage: z.string().nullable(),
  /** The active song: mate's own picture of the session, or null before one is composed. */
  song: SongSchema.nullable(),
  /** The conversation so far, oldest first. */
  transcript: z.array(TranscriptEntrySchema),
  /** The one slow thing mate is doing, or null at rest. The app's only busy signal. */
  activity: ActivitySchema.nullable(),
  /** Requests that arrived mid-turn and are waiting their turn, oldest first. */
  queued: z.array(CommandSummarySchema),
  /** The active song's undo stack, or null when there is no song (or it has not been announced yet). */
  songHistory: SongHistorySchema.nullable(),
});
export type StateResponse = z.infer<typeof StateResponseSchema>;

export const PostCommandRequestSchema = z.object({ command: ExternalCommandSchema });
export type PostCommandRequest = z.infer<typeof PostCommandRequestSchema>;

export const PostCommandResponseSchema = z.object({ id: z.string(), queued: z.number() });
export type PostCommandResponse = z.infer<typeof PostCommandResponseSchema>;

export const AdaptersResponseSchema = AdapterStatusSchema;
export type AdaptersResponse = z.infer<typeof AdaptersResponseSchema>;

export const RecentCommandsResponseSchema = z.object({ commands: z.array(CommandSummarySchema) });
export type RecentCommandsResponse = z.infer<typeof RecentCommandsResponseSchema>;

/** Body of `GET /templates`: the same shape the SSE `templates.snapshot` frame carries, by construction. */
export const TemplateListResponseSchema = TemplateLibrarySchema;
export type TemplateListResponse = z.infer<typeof TemplateListResponseSchema>;

export const TemplateResponseSchema = z.object({ template: TemplateSchema });
export type TemplateResponse = z.infer<typeof TemplateResponseSchema>;

/** Body of `POST /templates`. The client supplies a whole template; the store upserts it. */
export const PutTemplateRequestSchema = z.object({ template: TemplateSchema });
export type PutTemplateRequest = z.infer<typeof PutTemplateRequestSchema>;

/**
 * Body of `POST /templates/generate`. Every field is optional; `seed` is chosen
 * from the clock when omitted and surfaces in the default template name. With a
 * `genre` the form is **written** for it by the model (slow), the way compose
 * writes one for a genre no saved form fits, and filed under it: `bpm` and `name`
 * still apply, `bars` becomes the loop every section must hold whole, and the
 * layout knobs (`seed`, `alphabet`, `count`, `home`, `maxRun`) are the model's to choose.
 */
export const GenerateTemplateRequestSchema = z.object({
  genre: z.string().trim().min(1).optional(),
  seed: z.number().int().optional(),
  alphabet: z.number().int().min(2).max(6).optional(),
  count: z.number().int().min(1).max(64).optional(),
  home: z.string().regex(/^[a-z]$/).optional(),
  maxRun: z.number().int().min(1).optional(),
  bars: z.number().int().min(1).optional(),
  name: z.string().min(1).optional(),
  bpm: z.number().positive().optional(),
});
export type GenerateTemplateRequest = z.infer<typeof GenerateTemplateRequestSchema>;

export const DeleteTemplateResponseSchema = z.object({ deleted: z.boolean() });
export type DeleteTemplateResponse = z.infer<typeof DeleteTemplateResponseSchema>;

/** Body of `GET /bands`: the same shape the SSE `bands.snapshot` frame carries, by construction. */
export const BandListResponseSchema = BandLibrarySchema;
export type BandListResponse = z.infer<typeof BandListResponseSchema>;

export const BandResponseSchema = z.object({ band: BandSchema });
export type BandResponse = z.infer<typeof BandResponseSchema>;

/** Body of `POST /bands`. The client supplies a whole band; the store upserts it. */
export const PutBandRequestSchema = z.object({ band: BandSchema });
export type PutBandRequest = z.infer<typeof PutBandRequestSchema>;

/**
 * Body of `POST /bands/generate`. Every field is optional; `seed` is chosen from
 * the clock when omitted, and an omitted `genre` is picked from the seed so an
 * empty request still yields a coherent band. A genre with no recipe yet has
 * one written by the model first, which takes a while.
 */
export const GenerateBandRequestSchema = z.object({
  seed: z.number().int().optional(),
  genre: z.string().trim().min(1).optional(),
  /** Total parts. Clamped to what the genre's recipe can staff. */
  size: z.number().int().min(1).max(16).optional(),
  name: z.string().min(1).optional(),
});
export type GenerateBandRequest = z.infer<typeof GenerateBandRequestSchema>;

export const DeleteBandResponseSchema = z.object({ deleted: z.boolean() });
export type DeleteBandResponse = z.infer<typeof DeleteBandResponseSchema>;

/** Body of `GET /recipes`: the same shape the SSE `recipes.snapshot` frame carries, by construction. */
export const RecipeListResponseSchema = RecipeLibrarySchema;
export type RecipeListResponse = z.infer<typeof RecipeListResponseSchema>;

export const RecipeResponseSchema = z.object({ recipe: BandRecipeSchema });
export type RecipeResponse = z.infer<typeof RecipeResponseSchema>;

/**
 * Response of `DELETE /recipes/:id`. Deleting a recipe is the re-roll gesture:
 * the next band staffed for that genre has a fresh one written. There is no
 * `POST` — recipes are written by the model, never by hand.
 */
export const DeleteRecipeResponseSchema = z.object({ deleted: z.boolean() });
export type DeleteRecipeResponse = z.infer<typeof DeleteRecipeResponseSchema>;

/** Body of `GET /bans`: the same shape the SSE `bans.snapshot` frame carries, by construction. */
export const BanListResponseSchema = BanLibrarySchema;
export type BanListResponse = z.infer<typeof BanListResponseSchema>;

export const BanResponseSchema = z.object({ ban: BanRecordSchema });
export type BanResponse = z.infer<typeof BanResponseSchema>;

/**
 * Body of `PUT /bans/:id`. The client supplies the whole record — its `id` is
 * `banId(pack)` and must match the path — and the store upserts it, so banning
 * a pack twice is one ban. Never a brain tool: banning is the drummer's own
 * button on a clip.
 */
export const PutBanRequestSchema = z.object({ ban: BanRecordSchema });
export type PutBanRequest = z.infer<typeof PutBanRequestSchema>;

/** Response of `DELETE /bans/:id`: the unban. Single-click in the app; a ban is cheap to make again. */
export const DeleteBanResponseSchema = z.object({ deleted: z.boolean() });
export type DeleteBanResponse = z.infer<typeof DeleteBanResponseSchema>;

/**
 * Body of `POST /songs/compose`. `seed` drives the deterministic template and
 * band picks and is chosen from the clock when omitted. `basedOn` is a Splice
 * sample link (or its 64-hex hash) the song is built on; a link that names no
 * sound is a 422 and nothing is composed.
 */
export const ComposeSongRequestSchema = z.object({
  text: z.string().min(1),
  seed: z.number().int().optional(),
  name: z.string().min(1).optional(),
  basedOn: z.string().min(1).optional(),
});
export type ComposeSongRequest = z.infer<typeof ComposeSongRequestSchema>;

export const SongListResponseSchema = z.object({ songs: z.array(SongSchema) });
export type SongListResponse = z.infer<typeof SongListResponseSchema>;

export const SongResponseSchema = z.object({ song: SongSchema });
export type SongResponse = z.infer<typeof SongResponseSchema>;

export const DeleteSongResponseSchema = z.object({ deleted: z.boolean() });
export type DeleteSongResponse = z.infer<typeof DeleteSongResponseSchema>;

/** Response of `DELETE /songs/active`: the song that was active, or null. */
export const ActiveSongResponseSchema = z.object({ song: SongSchema.nullable() });
export type ActiveSongResponse = z.infer<typeof ActiveSongResponseSchema>;

/** Body of `POST /songs/:id/pick`. `soundUuid` must be one of the slot's candidates. */
export const PickSlotRequestSchema = z.object({ slotId: z.string().min(1), soundUuid: z.string().min(1) });
export type PickSlotRequest = z.infer<typeof PickSlotRequestSchema>;

/** Body of `PUT /songs/:id/placements`: whether a part plays in one occurrence of the form. */
export const SetPlacementRequestSchema = z.object({ partId: z.string().min(1), occurrence: z.number().int().min(0), plays: z.boolean() });
export type SetPlacementRequest = z.infer<typeof SetPlacementRequestSchema>;

/**
 * Body of `POST /songs/:id/parts`: a new part for the active song. Only `role`
 * is needed; `name` defaults to it and `brief` to the two. `occurrences` are
 * timeline indexes: omitted, the lineup rule decides where the part plays; an
 * empty list is a part that plays nowhere yet (no slots, nothing searched).
 */
export const AddPartRequestSchema = z.object({
  role: z.string().trim().min(1),
  name: z.string().trim().min(1).optional(),
  brief: z.string().trim().min(1).optional(),
  occurrences: z.array(z.number().int().min(0)).optional(),
});
export type AddPartRequest = z.infer<typeof AddPartRequestSchema>;

/**
 * Response of `POST /songs/:id/parts`: the song with the part in it and its
 * slots searched, the id the part was given, and which of *its* slots found
 * nothing — the rest of the song was not searched.
 */
export const AddPartResponseSchema = z.object({
  song: SongSchema,
  partId: z.string().min(1),
  failedSlotIds: z.array(z.string()),
  /** Of `failedSlotIds`, the slots Splice refused to search (try again) rather than found nothing for (try other words). */
  refusedSlotIds: z.array(z.string()).default([]),
  /** True when a refusal was Splice's per-minute limit: wait a minute, then search again. */
  rateLimited: z.boolean().default(false),
});
export type AddPartResponse = z.infer<typeof AddPartResponseSchema>;

/**
 * Response of `POST /songs/:id/resolve`. `failedSlotIds`: slots whose every search failed; their
 * old candidates are kept. `refusedSlotIds`: of those, the ones Splice refused rather than found
 * nothing for, and `rateLimited` when that was its per-minute limit — search again in a minute.
 */
export const ResolveSongResponseSchema = z.object({
  song: SongSchema,
  failedSlotIds: z.array(z.string()),
  refusedSlotIds: z.array(z.string()).default([]),
  rateLimited: z.boolean().default(false),
});
export type ResolveSongResponse = z.infer<typeof ResolveSongResponseSchema>;

/** Response of `POST /songs/:id/download`. Partial failure is still a 200: read `failed`. */
export const DownloadSongResponseSchema = z.object({
  song: SongSchema,
  downloaded: z.array(z.object({ uuid: z.string(), fileName: z.string(), localPath: z.string(), slotIds: z.array(z.string()) })),
  failed: z.array(z.object({ uuid: z.string(), slotIds: z.array(z.string()), error: z.string() })),
});
export type DownloadSongResponse = z.infer<typeof DownloadSongResponseSchema>;

/**
 * Response of `POST /songs/:id/arrange`: the song (tracks now carry their Live
 * names), what was done, what failed, and what Live cannot do. The picture of
 * what is in Live comes from `dawStatus(song, state.daw)`, not from here.
 */
export const ArrangeSongResponseSchema = z.object({
  song: SongSchema,
  applied: z.array(z.string()),
  failed: z.array(z.object({ step: z.string(), error: z.string() })),
  notes: z.array(z.string()),
});
export type ArrangeSongResponse = z.infer<typeof ArrangeSongResponseSchema>;

/** Body of `GET /songs/:id/history`: the same shape the SSE `song.history` event carries. */
export const SongHistoryResponseSchema = z.object({ history: SongHistorySchema });
export type SongHistoryResponse = z.infer<typeof SongHistoryResponseSchema>;

/** Body of `GET /songs/:id/log`: every line of the song's log, oldest first. The truth the projection is rebuilt from. */
export const SongLogResponseSchema = z.object({ entries: z.array(SongLogEntrySchema) });
export type SongLogResponse = z.infer<typeof SongLogResponseSchema>;

/**
 * Response of `POST /songs/:id/undo` and `/redo`: the song as restored and
 * the label of the step that was taken back (or put back). An empty stack is
 * a 409, never an empty 200.
 */
export const UndoSongResponseSchema = z.object({ song: SongSchema, label: z.string().min(1) });
export type UndoSongResponse = z.infer<typeof UndoSongResponseSchema>;

/**
 * Response of `GET /sessions`, most recently updated first. `currentId` is
 * always one of them: mate is always in a session, minting one at boot when
 * there is none on disk.
 */
export const SessionListResponseSchema = z.object({ sessions: z.array(SessionSummarySchema), currentId: z.string() });
export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;

export const SessionResponseSchema = z.object({ session: SessionSummarySchema });
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

/** Body of `POST /sessions`. An omitted name becomes the session's start time. */
export const CreateSessionRequestSchema = z.object({ name: z.string().trim().min(1).optional() });
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

/**
 * Response of `POST /sessions` and `POST /sessions/:id/resume`. It carries the
 * whole `StateResponse` because a switch replaces everything the caller is
 * showing — the same picture `state.replaced` pushes to every other client.
 */
export const ResumeSessionResponseSchema = z.object({ session: SessionSummarySchema, state: StateResponseSchema });
export type ResumeSessionResponse = z.infer<typeof ResumeSessionResponseSchema>;

export const DeleteSessionResponseSchema = z.object({ deleted: z.boolean() });
export type DeleteSessionResponse = z.infer<typeof DeleteSessionResponseSchema>;
