import {
  genreKey,
  isBannedPack,
  planAddPart,
  redoTarget,
  removePart,
  setPlacement,
  undoTarget,
  type Activity,
  type ActivityKind,
  type AddPartInput,
  type Band,
  type BanRecord,
  type BandPart,
  type ComposeStage,
  type Song,
  type SongAnchor,
  type SongEvent,
  type SongHistory,
  type SongLogEntry,
  type Template,
  type TranscriptField,
} from "@aibleton/protocol";
import { newId } from "../core/commands.ts";
import type { RecipeBook } from "../core/recipes.ts";
import type { SongStore } from "../core/songs.ts";
import type { StateStore } from "../core/state.ts";
import type { Logger } from "../log.ts";
import type { AbletonPort } from "../ports/ableton/types.ts";
import type { Sound, SplicePort } from "../ports/splice/types.ts";
import type { Briefer } from "./briefer/index.ts";
import { AnchorNotALoopError, toAnchor } from "./anchor.ts";
import { arrangeSong, describeStep, underDir, type ArrangeOutcome } from "./arrange.ts";
import { composeSong, type WrittenForm } from "./compose.ts";
import { downloadPicks, type DownloadOutcome } from "./download.ts";
import { layTemplate, staffBand, writeTemplate } from "./library.ts";
import { ScriptedTemplateWriter } from "./template-writer/scripted.ts";
import type { TemplateRequest, TemplateWriter } from "./template-writer/types.ts";
import { songFields } from "./narrate.ts";
import { pickCandidate, resolveSong } from "./resolve.ts";

/**
 * Every song operation, once. The pure modules decide what changes; this is
 * the only place a song is persisted, published and narrated, for both the
 * REST routes and the agent loop's brain actions. Persisting is appending to
 * the song's log: each mutating method validates with the pure function first
 * (whose throw the route turns into a status code), then writes the *event*
 * the fold re-applies; undo is a pointer into that log. Methods take an
 * explicit `Song` because routes address `/songs/:id` while the loop means the
 * active one, evaluated when the action is applied, not when it was decided.
 */

/** Compose was asked for while a song was already active. The drummer clears it first, or says so. */
export class SongAlreadyActiveError extends Error {
  constructor(readonly song: Song) {
    super(`“${song.name}” is already the active song; clear it before composing another`);
  }
}

/**
 * Compose was asked to build on a Splice sample link that names no sound (or Splice could not be
 * asked). Thrown before anything is picked or briefed: a song that ignores the sound it was asked
 * to be built on is the failure this exists to prevent, so there is no "compose anyway".
 */
export class LinkedSoundError extends Error {
  constructor(
    readonly ref: string,
    reason: string,
    /**
     * `unavailable` when Splice could not be asked (the route's 502: try again later); `unknown`
     * when the link names nothing and `not-a-loop` when it names a one-shot (both 422: a
     * different link is the fix).
     */
    readonly kind: "unknown" | "unavailable" | "not-a-loop",
  ) {
    super(`couldn't read the Splice sound at ${ref}: ${reason}`);
  }
}

/** An operation that only makes sense on the active song was asked for with none. */
export class NoActiveSongError extends Error {
  constructor() {
    super("no song is active");
  }
}

/** Undo was asked for with nothing on the stack. A 409 from the route; a sentence from the brain. */
export class NothingToUndoError extends Error {
  constructor() {
    super("nothing to undo");
  }
}

export class NothingToRedoError extends Error {
  constructor() {
    super("nothing to redo");
  }
}

export interface UndoOutcome {
  song: Song;
  /** What the step that was taken back (or put back) was called. */
  label: string;
}

export interface ComposeOptions {
  text: string;
  seed?: number;
  name?: string;
  /**
   * A Splice sample link (or its hash) the song is built on. Looked up here, before anything is
   * picked, so a dead link costs nothing; the sound it names is the song's anchor.
   */
  basedOn?: string;
  signal: AbortSignal;
  /** Replace whatever is active instead of throwing `SongAlreadyActiveError`. The route always does. */
  replaceActive?: boolean;
  /** The machine request this belongs to, when the loop asked for it. Makes the activity cancellable. */
  requestId?: string;
  /**
   * Put the request into the conversation first. The compose route does, since
   * nothing else speaks for a call straight to the endpoint; the loop does not,
   * because `recordCommand` already wrote the drummer's line when the command
   * arrived, and writing it again says the same thing twice.
   */
  announce?: boolean;
}

export interface ComposeOutcome {
  song: Song;
  /** Why the free Splice search that follows a compose did not run. The song is saved and active either way. */
  resolveError?: string;
  /** Slots the search after the compose could not fill because Splice refused it (see `ResolveOutcome`). */
  refusedSlotIds?: string[];
  rateLimited?: boolean;
}

/** How a Splice search went, slot by slot. */
export interface SearchOutcome {
  /** Slots whose every search failed or found nothing; their old candidates are kept. */
  failedSlotIds: string[];
  /** Of those, the ones Splice refused to search — search again, not with other words. */
  refusedSlotIds: string[];
  /** True when a refusal was Splice's per-minute limit, so the answer is "in a minute". */
  rateLimited: boolean;
}

export interface ResolveOutcome extends SearchOutcome {
  song: Song;
}

export interface AddPartOutcome extends SearchOutcome {
  song: Song;
  /** The part as it went in, with the id the tools take from here on. Its outcome counts its own slots only: the rest of the song was not searched. */
  part: BandPart;
}

/**
 * What to tell the drummer about slots Splice refused to search, or null when it refused none:
 * the per-minute limit means "in a minute", anything else just "again". Shared by the transcript
 * line the service writes and the brain's action answer, so both say the same.
 */
export function refusedSentence(outcome: Pick<SearchOutcome, "refusedSlotIds" | "rateLimited">): string | null {
  const n = outcome.refusedSlotIds.length;
  if (n === 0) return null;
  const slots = `${n} slot${n === 1 ? "" : "s"}`;
  return outcome.rateLimited
    ? `Splice rate-limited the search for ${slots}; ask me to search again in a minute`
    : `Splice refused the search for ${slots}; ask me to search again`;
}

export interface SongServiceDeps {
  /** The song aggregate: one log per song, the projection beside it, the undo pointer derived from it. */
  songs: SongStore;
  /**
   * The template library: the forms compose chooses from, and where the one it
   * lays out for a drummer who has none yet is saved. Structural rather than
   * nominal so anything that lists and saves satisfies it.
   */
  templates: { list(): Promise<Template[]>; save(template: Template): Promise<Template> };
  /**
   * The band library: the roster compose chooses from, and the one place the
   * bands it rolls are added. Structural rather than nominal so anything that
   * lists and appends satisfies it. Plural on the way in: a genre's bands are
   * rolled as a burst and go into the log as one commit.
   */
  bands: { list(): Promise<Band[]>; saveAll(bands: Band[]): Promise<Band[]> };
  briefer: Briefer;
  recipes: RecipeBook;
  /** Writes a form for a genre no saved template fits; compose saves it to `templates`. */
  templateWriter: TemplateWriter;
  /**
   * The banned Splice packs, read **at call time** on every search and pick — never cached here —
   * so a ban made while a song is open shapes its next search. Structural: the library's
   * synchronous `all()` is all it needs.
   */
  bans: { all(): readonly BanRecord[] };
  /** Holds the active song, which is what the app's session view renders. */
  store: StateStore;
  /** Searches are free; `downloadAsset` spends credits and is only reached from `download`. */
  splice: SplicePort;
  /** Where the song gets built. Only tracks mate created (named with the [mate] suffix) are ever touched. */
  ableton: AbletonPort;
  /** Where downloaded files land. */
  downloadsDir: string;
  log: Logger;
  /** Injected so tests can drive createdAt and the default seed from a ManualClock. */
  now: () => number;
}

/**
 * How much of the compose activity's bar each stage has filled. It stops short
 * of 1 because the free Splice search runs on the end of every compose, and a
 * bar that reaches the end and keeps going is a lie.
 */
const COMPOSE_FRACTION: Record<ComposeStage, number> = {
  picking: 0.1,
  form: 0.15,
  briefing: 0.25,
  recipe: 0.4,
  bands: 0.55,
  rebriefing: 0.7,
  feedback: 0.85,
  layout: 0.9,
  done: 0.95,
  failed: 0.95,
};

/** Move an activity on: a new headline, the facts behind it, and where the bar has got to. */
type ActivityUpdate = (message: string, extra?: { fields?: TranscriptField[]; fraction?: number | null }) => void;

export class SongService {
  /**
   * One slow operation per song at a time. The brain can now arrange while the
   * drummer presses "build in Live", and Live has no delete: two runs against
   * the same stale snapshot would lay every clip twice. A later caller waits,
   * then sees what the first one did.
   */
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Forms being written, by genre key and loop length: one model call per gap, however many composes hit it. */
  private readonly formsInFlight = new Map<string, FormFlight>();

  constructor(private readonly deps: SongServiceDeps) {
    // The undo stack is per song id, and the fold clears it whenever the active id changes — a
    // compose, an activate, a session switch — so this is where the new song's is read back. The
    // boot restore emits nothing, which is why `index.ts` calls `announceHistory` once by hand.
    deps.store.events.subscribe((event) => {
      if (event.type === "song.changed" && event.song !== null && deps.store.getSongHistory() === null) void this.announceHistory(event.song.id);
      if (event.type === "state.replaced" && event.state.song !== null) void this.announceHistory(event.state.song.id);
    });
  }

  // ---- library and the active song ----------------------------------------

  current(): Song | null {
    return this.deps.store.getSong();
  }

  /** @throws NoActiveSongError */
  requireActive(): Song {
    const song = this.deps.store.getSong();
    if (!song) throw new NoActiveSongError();
    return song;
  }

  async get(id: string): Promise<Song | null> {
    return this.deps.songs.get(id);
  }

  async list(): Promise<Song[]> {
    return this.deps.songs.list();
  }

  /** Makes a saved song active, or answers null when there is no such song. */
  async activate(id: string): Promise<Song | null> {
    const song = await this.deps.songs.get(id);
    if (song) this.deps.store.setSong(song);
    return song;
  }

  /** Clears the active song and reports what it was. */
  clearActive(): Song | null {
    const song = this.deps.store.getSong();
    this.deps.store.setSong(null);
    return song;
  }

  /** Removes the song, its log and its record; clears it when it was the active one. */
  async delete(id: string): Promise<boolean> {
    const deleted = await this.deps.songs.delete(id);
    if (deleted && this.deps.store.getSong()?.id === id) this.deps.store.setSong(null);
    return deleted;
  }

  // ---- compose ------------------------------------------------------------

  /**
   * Runs the whole flow, persists the song, makes it active, then searches
   * Splice for every slot. Slow: it waits on the model, so an aborted signal
   * abandons the brief. An empty library is seeded here rather than refused, so
   * the fix reaches the brain's `compose_song` and the app's button alike.
   * @throws SongAlreadyActiveError, ModelRefusedError, or whatever the briefer throws.
   */
  async compose(opts: ComposeOptions): Promise<ComposeOutcome> {
    const active = this.deps.store.getSong();
    if (active && opts.replaceActive !== true) throw new SongAlreadyActiveError(active);
    const seed = opts.seed ?? this.deps.now();

    return this.withActivity(
      { kind: "compose", request: opts.text, message: "starting a song", fraction: 0.05, ...(opts.requestId ? { requestId: opts.requestId } : {}) },
      async (update) => {
        const [templates, bands] = await Promise.all([this.deps.templates.list(), this.deps.bands.list()]);
        // The request goes into the conversation before the slow part, so the app shows it while composing.
        if (opts.announce) this.deps.store.appendTranscript({ role: "user", kind: "compose", text: opts.text, at: this.deps.now() });
        // Two audiences: the activity carries the step the session column's bar is on, the
        // conversation keeps every step. That trail is the record of how the song was made,
        // so it stays in the transcript long after the activity is gone.
        const narrate = (stage: ComposeStage, message: string, fields: TranscriptField[] = []) => {
          update(message, { fields, fraction: COMPOSE_FRACTION[stage] });
          this.deps.store.appendTranscript({ role: "mate", kind: "step", text: message, at: this.deps.now(), fields });
        };

        // The sound the song is built on, looked up first so a dead link stops the compose before
        // a single model call. `composeSong` takes it as the song's anchor.
        const anchor = opts.basedOn === undefined ? undefined : await this.lookUpAnchor(opts.basedOn, narrate);

        const composed = await composeSong({
          onProgress: narrate,
          text: opts.text,
          seed,
          ...(opts.name !== undefined ? { name: opts.name } : {}),
          ...(anchor ? { anchor } : {}),
          templates,
          bands,
          briefer: this.deps.briefer,
          recipes: this.deps.recipes,
          saveBands: (bands) => this.deps.bands.saveAll(bands),
          writeForm: (request) => this.writeForm(request, opts.signal),
          // A fresh install has nothing to pick from, and "write me a funk tune" failing on a
          // library the drummer never knew they had to fill is not an answer. `composeSong` asks
          // for these only when nothing up front names a genre (or a loop) to write and staff
          // for. Both run off the compose's own seed, so the same request twice on two fresh
          // installs lands in the same place, and both are narrated: a form and a band appearing
          // unasked needs explaining.
          layForm: () => this.seedTemplate(seed, narrate),
          saveForm: (template) => this.deps.templates.save(template),
          seedBand: () => this.seedBand(seed, opts.signal, narrate),
          now: this.deps.now,
          signal: opts.signal,
        });
        // The opening line of a new log. Its step is the floor: the search below joins it, so
        // undoing everything returns the searched song, and a compose is never itself a step.
        const step = newId("step");
        const song = await this.deps.songs.append(composed.id, [{ type: "song.composed", song: composed, step }]);
        this.deps.store.setSong(song);
        // The closing reply carries the same facts the trail built up, so the song is legible at a glance later.
        this.deps.store.setLastMessage(song.brief.summary, this.deps.now(), undefined, songFields(song.template, song.band, song.brief, song.plan));

        // Search is free and always wanted, and a guarantee enforced by a prompt is
        // not a guarantee, so it is chained here rather than left to the caller.
        // The song is already saved and active: a failure costs candidates, not the song.
        // It runs under the compose activity, hence `searchSlots` rather than `resolve`, and
        // shares the compose's bar, mapped into the tail of it, so it never runs backwards.
        update("searching Splice for every slot", { fraction: COMPOSE_FRACTION.done });
        const searching: ActivityUpdate = (message, extra) =>
          update(message, { ...extra, fraction: COMPOSE_FRACTION.done + (1 - COMPOSE_FRACTION.done) * (extra?.fraction ?? 0) });
        try {
          const searched = await this.queue(song, (fresh) => this.searchSlots(fresh, opts.signal, searching, undefined, step));
          return searched.refusedSlotIds.length > 0
            ? { song: searched.song, refusedSlotIds: searched.refusedSlotIds, rateLimited: searched.rateLimited }
            : { song: searched.song };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.deps.log.warn(`searching Splice after composing ${song.id} failed: ${message}`);
          const saved = await this.deps.songs.get(song.id);
          return { song: saved ?? song, resolveError: message };
        }
      },
    );
  }

  /**
   * The sound a compose is built on, narrated so the trail shows what the link turned out to be.
   * @throws LinkedSoundError when the link names nothing, Splice cannot be asked, or it is a one-shot.
   */
  private async lookUpAnchor(ref: string, narrate: (stage: ComposeStage, message: string, fields?: TranscriptField[]) => void): Promise<SongAnchor> {
    let sound: Sound | null;
    try {
      sound = await this.deps.splice.lookupSound(ref);
    } catch (err) {
      throw new LinkedSoundError(ref, err instanceof Error ? err.message : String(err), "unavailable");
    }
    if (!sound) throw new LinkedSoundError(ref, "that link names no sample Splice knows", "unknown");
    const key = sound.key ? `${sound.key.root}${sound.key.mode ? ` ${sound.key.mode}` : ""}` : "no key";
    narrate("picking", `looked up the linked sound: ${sound.fileName}`, [
      { label: "sound", value: `${sound.type}, ${sound.bpm ?? "?"} bpm, ${key}${sound.durationSec !== null ? `, ${sound.durationSec}s` : ""}` },
      { label: "from", value: sound.packTitle ? `${sound.pack} — ${sound.packTitle}` : sound.pack || "unknown pack" },
      ...(sound.tags.length ? [{ label: "tags", value: sound.tags.join(", ") }] : []),
    ]);
    try {
      return toAnchor(sound);
    } catch (err) {
      if (err instanceof AnchorNotALoopError) throw new LinkedSoundError(ref, err.message, "not-a-loop");
      throw err;
    }
  }

  /**
   * A form for a genre (or a loop) no saved template fits, written and saved once however many
   * composes ask for the same genre and loop at the same moment: the later ones wait on the
   * first, as `RecipeBook.ensure` does for recipes. The write runs on a signal of its own,
   * aborted only once **every** compose waiting on it has been cancelled, so one drummer's cancel
   * never fails another compose's form; a waiter whose own signal aborts stops waiting at once.
   *
   * When the model cannot write one — an error or a refusal, not an abort — a form is laid out to
   * the same constraints for this song alone and **not saved**: the song still gets a form that
   * holds its loop, the library gains no genre-less form per failed write, and the next song in
   * the genre asks the model again.
   */
  private writeForm(request: TemplateRequest, signal: AbortSignal): Promise<WrittenForm> {
    const key = `${request.genre !== null ? genreKey(request.genre) : "-"}:${request.loopBars ?? "-"}`;
    let flight = this.formsInFlight.get(key);
    if (!flight) {
      const controller = new AbortController();
      const promise = this.writeAndSaveForm(request, controller.signal).finally(() => this.formsInFlight.delete(key));
      flight = { promise, controller, waiters: 0 };
      this.formsInFlight.set(key, flight);
    }
    return waitOnFlight(flight, signal);
  }

  private async writeAndSaveForm(request: TemplateRequest, signal: AbortSignal): Promise<WrittenForm> {
    try {
      const written = await writeTemplate(request, { writer: this.deps.templateWriter, now: this.deps.now, signal });
      return { template: await this.deps.templates.save(written) };
    } catch (err) {
      if (signal.aborted) throw err;
      const fallback = err instanceof Error ? err.message : String(err);
      this.deps.log.warn(`writing ${request.genre !== null ? `a ${request.genre}` : "a"} form failed, laying one out for this song instead: ${fallback}`);
      const { metadata: _filed, ...laid } = await writeTemplate(request, { writer: new ScriptedTemplateWriter(), now: this.deps.now, signal });
      return { template: laid, fallback };
    }
  }

  /**
   * A form to start from in an empty library, laid out (free and instant — no model is in the
   * loop) and handed back unsaved: `composeSong` saves it only if the song keeps it, and the
   * brief naming a genre is what replaces it with a written one.
   */
  private seedTemplate(seed: number, narrate: (stage: ComposeStage, message: string, fields?: TranscriptField[]) => void): Template {
    const template = layTemplate({ seed }, { now: this.deps.now });
    narrate("picking", "no saved forms yet, so laid one out to start from", [
      { label: "form", value: `${template.name} — ${template.form.toUpperCase()}` },
    ]);
    return template;
  }

  /**
   * The first band in an empty library. The genre comes off the seed rather
   * than the request, because `composeSong`'s new-genre detour already rolls
   * the right bands once the brief names them — this one only has to give the
   * pickers something to choose.
   *
   * Unlike `seedTemplate` it is not free. Mate ships no recipes, so on a fresh
   * install this writes `DEFAULT_GENRE`'s recipe before it can staff anything;
   * after that the seed draws from what the library holds and no model is in
   * the loop.
   */
  private async seedBand(seed: number, signal: AbortSignal, narrate: (stage: ComposeStage, message: string, fields?: TranscriptField[]) => void): Promise<Band> {
    const [band] = await this.deps.bands.saveAll([await staffBand({ seed }, { recipes: this.deps.recipes, now: this.deps.now, signal })]);
    narrate("picking", "no saved bands yet, so staffed one to start from", [
      { label: "band", value: band!.name },
      { label: "parts", value: band!.parts.map((p) => `${p.name} (${p.role})`).join(", ") },
    ]);
    return band!;
  }

  // ---- slots --------------------------------------------------------------

  /**
   * Search Splice for every slot and store ranked candidates. Free. Slow-ish:
   * a few queries per slot, fanned out, so each slot is recorded and published
   * as its candidates land, and the run carries on even if the browser that
   * asked for it goes away (a reload mid-resolve loses nothing). One undo step,
   * and only if something moved: a search that found the same sounds again
   * appends nothing.
   */
  async resolve(song: Song, signal: AbortSignal, requestId?: string, only?: readonly string[]): Promise<ResolveOutcome> {
    const message = only ? `searching Splice for ${only.length} slot${only.length === 1 ? "" : "s"}` : "searching Splice for every slot";
    return this.withActivity(
      { kind: "resolve", request: song.request.text, message, fraction: 0, ...(requestId ? { requestId } : {}) },
      (update) => this.queue(song, (fresh) => this.searchSlots(fresh, signal, update, only)),
    );
  }

  /**
   * The search itself, on a song whose turn the caller already holds — no queue, no activity of
   * its own. `resolve` wraps it in both; `compose` runs it under the compose activity and its
   * opening's step; `addPart` runs it inside the hold it took for the edit, under the edit's step,
   * which is the one place calling `resolve` instead would deadlock on `single`. Each slot is one
   * `slot.resolved` line as it lands; nothing is written at the end. `only` narrows the search to
   * those slots, so the rest of the song keeps its picks.
   */
  private async searchSlots(fresh: Song, signal: AbortSignal, update: ActivityUpdate, only?: readonly string[], step = newId("step")): Promise<ResolveOutcome> {
    const total = only ? only.length : fresh.plan.slots.length;
    let done = 0;
    const bans = this.deps.bans.all();
    const result = await resolveSong(fresh, {
      splice: this.deps.splice,
      log: this.deps.log,
      signal,
      ...(only ? { only } : {}),
      isBanned: (sound) => isBannedPack(sound.pack, bans),
      onSlot: async (_song, slot) => {
        done += 1;
        update(`searched Splice for ${done} of ${total} slots`, { fraction: total > 0 ? done / total : 1 });
        await this.commit(fresh.id, [{ type: "slot.resolved", slotId: slot.id, candidates: slot.candidates, pickedUuid: slot.pickedUuid, step }]);
      },
    });
    // A refused search is not "found nothing": the drummer can fix it by asking again, so say so
    // in the conversation, whichever of compose, resolve or add-part ran the search.
    const refused = refusedSentence(result);
    if (refused) {
      this.deps.log.warn(`${fresh.id}: ${refused}`);
      this.deps.store.appendTranscript({
        role: "mate",
        kind: "step",
        text: refused,
        at: this.deps.now(),
        fields: [{ label: "slots", value: result.refusedSlotIds.join(", ") }],
      });
    }
    return {
      song: (await this.deps.songs.get(fresh.id)) ?? fresh,
      failedSlotIds: result.failedSlotIds,
      refusedSlotIds: result.refusedSlotIds,
      rateLimited: result.rateLimited,
    };
  }

  /**
   * Choose which candidate a slot downloads.
   * @throws SlotNotFoundError, NotACandidateError, BannedPackError
   */
  async pick(song: Song, slotId: string, soundUuid: string, requestId?: string): Promise<Song> {
    return this.edit(song, `choosing a sound for ${slotId}`, requestId, async (fresh) => {
      const bans = this.deps.bans.all();
      pickCandidate(fresh, slotId, soundUuid, (sound) => isBannedPack(sound.pack, bans));
      return this.commit(fresh.id, [{ type: "slot.picked", slotId, uuid: soundUuid, step: newId("step") }]);
    });
  }

  /**
   * Bring a part in for one occurrence, or rest it. A cell already as asked appends nothing.
   *
   * Bringing the linked sound's part into a section it had no slot for makes the slot afresh,
   * opened on the anchor (`buildSlot`) — which the pure edit cannot check against the bans. When
   * the anchor's pack is banned, the same step carries a `slot.resolved` taking it off the new
   * slot again, so the slot is empty rather than picked on a banned sound, and a replay of the
   * two lines lands exactly there. Bans are read now, as every ban check is.
   * @throws PartNotFoundError, OccurrenceNotFoundError
   */
  async setPlacement(song: Song, partId: string, occurrence: number, plays: boolean, requestId?: string): Promise<Song> {
    return this.edit(song, `${plays ? "bringing" : "resting"} ${partId} in ${occurrence + 1}`, requestId, async (fresh) => {
      const edited = setPlacement(fresh, partId, occurrence, plays);
      const step = newId("step");
      return this.commit(fresh.id, [{ type: "placement.set", partId, occurrence, plays, step }, ...this.unpinBannedAnchor(fresh, edited, step)]);
    });
  }

  /**
   * `slot.resolved` lines that take a banned anchor off the slots an edit just made (`before` →
   * `after`): its candidates without the anchor, and no pick when the anchor was it. Nothing when
   * the song has no anchor, the edit made no slot, or the anchor's pack is not banned.
   */
  private unpinBannedAnchor(before: Song, after: Song, step: string): SongEvent[] {
    const anchor = after.request.anchor;
    if (!anchor || !isBannedPack(anchor.pack, this.deps.bans.all())) return [];
    const existed = new Set(before.plan.slots.map((s) => s.id));
    return after.plan.slots
      .filter((slot) => !existed.has(slot.id) && slot.candidates.some((c) => c.uuid === anchor.uuid))
      .map((slot) => ({
        type: "slot.resolved" as const,
        slotId: slot.id,
        candidates: slot.candidates.filter((c) => c.uuid !== anchor.uuid),
        pickedUuid: slot.pickedUuid === anchor.uuid ? null : slot.pickedUuid,
        step,
      }));
  }

  /**
   * Drop a part from the song: its track, its slots and placements. The last part cannot go.
   * @throws PartNotFoundError, LastPartError
   */
  async removePart(song: Song, partId: string, requestId?: string): Promise<Song> {
    return this.edit(song, `dropping ${partId}`, requestId, async (fresh) => {
      removePart(fresh, partId);
      return this.commit(fresh.id, [{ type: "part.removed", partId, step: newId("step") }]);
    });
  }

  /**
   * Bring a new part into the song, then search Splice for its slots and nothing
   * else. Two activities — the part is recorded before the slow search, so an
   * abort mid-search leaves it in the song with empty slots — but **one** undo
   * step (the `part.added` and its `slot.resolved` lines share a step) and one
   * hold on the song: the search goes through `searchSlots` inside the turn the
   * edit took, because `resolve` from here would queue behind ourselves and
   * never run. A part that plays nowhere yet has no slots, so nothing is searched.
   * @throws InvalidPartError, OccurrenceNotFoundError
   */
  async addPart(song: Song, input: AddPartInput, signal: AbortSignal, requestId?: string): Promise<AddPartOutcome> {
    const label = `${input.name?.trim() || input.role.trim()} (${input.role.trim()})`;
    const activity = (kind: ActivityKind, message: string, fraction: number | null) => ({ kind, request: song.request.text, message, fraction, ...(requestId ? { requestId } : {}) });
    return this.queue(song, async (fresh) => {
      const step = newId("step");
      const added = await this.withActivity(activity("edit", `adding ${label}`, null), async () => {
        const { part, occurrences } = planAddPart(fresh, input);
        const saved = await this.commit(fresh.id, [{ type: "part.added", part, occurrences, step }]);
        return { song: saved, part, slotIds: saved.plan.slots.filter((s) => s.partId === part.id).map((s) => s.id) };
      });
      if (added.slotIds.length === 0) return { song: added.song, part: added.part, failedSlotIds: [], refusedSlotIds: [], rateLimited: false };
      const n = added.slotIds.length;
      const searched = await this.withActivity(activity("resolve", `searching Splice for ${n} slot${n === 1 ? "" : "s"}`, 0), (update) =>
        this.searchSlots(added.song, signal, update, added.slotIds, step),
      );
      return { song: searched.song, part: added.part, failedSlotIds: searched.failedSlotIds, refusedSlotIds: searched.refusedSlotIds, rateLimited: searched.rateLimited };
    });
  }

  // ---- Live ---------------------------------------------------------------

  /**
   * Puts whatever the song has on disk into the Live set: creates its tracks
   * on first run (and sets the tempo, once), imports each downloaded sample
   * into the scene for its section, and lays copies along the arrangement.
   * Adds only; a re-run picks up where the last one stopped.
   */
  async arrange(song: Song, signal: AbortSignal, requestId?: string): Promise<ArrangeOutcome> {
    const outcome = await this.withActivity(
      { kind: "arrange", request: song.request.text, message: "looking at your set", fraction: 0, ...(requestId ? { requestId } : {}) },
      (update) => this.queue(song, (fresh) => this.runArrange(fresh, signal, update)),
    );
    if (outcome.applied.length > 0 || outcome.failed.length > 0) {
      const n = outcome.applied.length;
      this.deps.store.setLastMessage(
        `${n} step${n === 1 ? "" : "s"} in Live${outcome.failed.length ? `, ${outcome.failed.length} failed` : ""}${outcome.status.notes.length ? `; ${outcome.status.notes[0]}` : ""}`,
        this.deps.now(),
      );
    }
    return outcome;
  }

  /**
   * The paid step: download every pending pick, one credit per distinct new
   * asset. Each file that lands is recorded and published before the next one
   * starts, so a dropped connection loses nothing already paid for, and is put
   * into Live right away, so the set fills in as the sounds arrive. Partial
   * failure is not an error: read `failed`.
   */
  async download(song: Song, signal: AbortSignal, requestId?: string): Promise<DownloadOutcome> {
    const outcome = await this.withActivity(
      { kind: "download", request: song.request.text, message: "getting the sounds you picked", fraction: 0, ...(requestId ? { requestId } : {}) },
      (update) =>
        this.queue(song, (fresh) =>
          downloadPicks(fresh, {
            splice: this.deps.splice,
            dir: this.deps.downloadsDir,
            log: this.deps.log,
            signal,
            onProgress: async (s, got) => {
              // The up-front call with nothing downloaded: the overlay already knows every file on disk.
              if (!got) return;
              const saved = await this.commit(s.id, [{ type: "slot.downloaded", soundUuid: got.uuid, fileName: got.fileName, localPath: got.localPath }]);
              try {
                // `runArrange`, not `arrange`: this song's turn is already held, and the drummer
                // wants one line about the download, not one per file. No activity update either:
                // the credits being spent are what the bar is counting, not the Live steps.
                const arranged = await this.runArrange(saved, signal);
                for (const f of arranged.failed) this.deps.log.warn(`arranging after download: ${describeStep(f.step)} failed: ${f.error}`);
                return arranged.song;
              } catch (err) {
                this.deps.log.warn(`arranging after download failed: ${err instanceof Error ? err.message : String(err)}`);
                return saved;
              }
            },
            onStatus: (progress) => {
              this.deps.store.events.emit({ type: "download.progress", progress });
              update(
                progress.current ? `getting ${progress.done + 1} of ${progress.total}: ${progress.current.fileName}` : `got ${progress.done} of ${progress.total} sounds`,
                { fraction: progress.total > 0 ? progress.done / progress.total : 1 },
              );
            },
          }),
        ),
    );
    if (outcome.downloaded.length > 0) {
      const n = outcome.downloaded.length;
      this.deps.store.setLastMessage(`got ${n} sound${n === 1 ? "" : "s"} from Splice${outcome.failed.length ? `, ${outcome.failed.length} failed` : ""}`, this.deps.now());
    }
    return outcome;
  }

  /** Runs the steps without saying anything; `arrange` speaks, `download` speaks once for the lot. */
  private async runArrange(song: Song, signal: AbortSignal, update?: ActivityUpdate): Promise<ArrangeOutcome> {
    return arrangeSong(song, {
      ableton: this.deps.ableton,
      log: this.deps.log,
      signal,
      userPrompt: song.request.text,
      // What this Live can remove or trim; the reconcile turns the rest into notes for the drummer.
      can: await this.deps.ableton.capabilities({ userPrompt: song.request.text }),
      // A clip is deleted only if it plays a file mate downloaded, on top of carrying the `[mate]` name.
      isMateFile: underDir(this.deps.downloadsDir),
      // Bookkeeping, not steps: what Live now holds is a fact, and the overlay puts it on the song.
      onTrackCreated: (partId, liveName) => this.commit(song.id, [{ type: "track.arranged", partId, liveName }]),
      onTrackDeleted: (liveName) => this.commit(song.id, [{ type: "track.deleted", liveName }]),
      onSnapshot: (daw) => this.deps.store.setDaw(daw),
      // Every step is one call into Live, so this is the only honest progress there is: how far
      // through the steps this round found. Later rounds are short, so the bar can go back.
      onStep: (step, index, total) => update?.(`${describeStep(step)} (${index + 1} of ${total})`, { fraction: (index + 1) / total }),
    });
  }

  // ---- internals ----------------------------------------------------------

  /**
   * Everything slow runs inside one of these. The activity is the app's only
   * busy signal, and it belongs to the server: a browser that reloads
   * mid-compose, or a second tab, sees the same work in flight, which a flag
   * in the page never could.
   */
  private async withActivity<T>(
    spec: { kind: ActivityKind; request: string; message: string; fraction?: number | null; requestId?: string },
    fn: (update: ActivityUpdate) => Promise<T>,
  ): Promise<T> {
    const startedAt = this.deps.now();
    let current: Activity = {
      // A run the loop asked for carries the machine's request id, and only that one can be
      // stopped with `cancel`; a click on a button gets an id of its own and cannot.
      requestId: spec.requestId ?? newId("act"),
      kind: spec.kind,
      request: spec.request,
      message: spec.message,
      fields: [],
      fraction: spec.fraction ?? null,
      startedAt,
      at: startedAt,
      cancellable: spec.requestId !== undefined,
    };
    this.deps.store.setActivity(current);
    const update: ActivityUpdate = (message, extra) => {
      current = {
        ...current,
        message,
        fields: extra?.fields ?? [],
        fraction: extra?.fraction === undefined ? current.fraction : extra.fraction,
        at: this.deps.now(),
      };
      this.deps.store.setActivity(current);
    };
    try {
      return await fn(update);
    } finally {
      // By identity, not by id: a compose hands over to the search it chains, and the loop's brain
      // call shares its request id with the action set that follows it. Clearing anything but our
      // own would blank the spinner of whatever started next.
      if (this.deps.store.getActivity() === current) this.deps.store.setActivity(null);
    }
  }

  // ---- undo ---------------------------------------------------------------

  /** Take back the last step on this song. @throws NothingToUndoError */
  undo(song: Song, requestId?: string): Promise<UndoOutcome> {
    return this.restore(song, "undo", requestId);
  }

  /** Put back the last step undone. Any step recorded in between has cleared it. @throws NothingToRedoError */
  redo(song: Song, requestId?: string): Promise<UndoOutcome> {
    return this.restore(song, "redo", requestId);
  }

  /** The stacks as the app shows them, for any saved song. */
  history(songId: string): Promise<SongHistory> {
    return this.deps.songs.history(songId);
  }

  /** Every line of a song's log, oldest first: the truth its projection is rebuilt from. */
  log(songId: string): Promise<SongLogEntry[]> {
    return this.deps.songs.log(songId);
  }

  /**
   * Push the active song's stacks to the app — the song named, or whatever is
   * active. Only ever for the active song, and nothing when there is none:
   * `song.history` describes what the app is looking at.
   */
  async announceHistory(songId?: string): Promise<void> {
    const id = songId ?? this.deps.store.getSong()?.id;
    if (id === undefined) return;
    try {
      const history = await this.deps.songs.history(id);
      // Re-checked after the read: the active song may have moved on while the file was loading.
      if (this.deps.store.getSong()?.id === id) this.deps.store.setSongHistory(history);
    } catch (err) {
      this.deps.log.warn(`could not read the undo history of song ${id}`, err);
    }
  }

  /**
   * Both directions of undo are one `song.reverted` line: the fold moves the
   * pointer over its live list and rebuilds the plan, with the Live and disk
   * bookkeeping laid back over it. The label is peeked before the activity
   * opens so the spinner can say what is being undone; the target is read again
   * inside the hold, which is the read that counts.
   */
  private async restore(song: Song, direction: "undo" | "redo", requestId?: string): Promise<UndoOutcome> {
    const nothing = () => (direction === "undo" ? new NothingToUndoError() : new NothingToRedoError());
    const top = (state: Awaited<ReturnType<SongStore["state"]>>) => (direction === "undo" ? state.live.at(-1) : state.redo.at(-1));
    const peek = top(await this.deps.songs.state(song.id));
    if (!peek) throw nothing();
    const message = `${direction === "undo" ? "undoing" : "redoing"}: ${peek.label}`;
    return this.withActivity({ kind: "edit", request: song.request.text, message, fraction: null, ...(requestId ? { requestId } : {}) }, () =>
      this.queue(song, async (fresh) => {
        const state = await this.deps.songs.state(fresh.id);
        const step = top(state);
        const toSeq = direction === "undo" ? undoTarget(state) : redoTarget(state);
        if (!step || toSeq === null) throw nothing();
        const saved = await this.commit(fresh.id, [{ type: "song.reverted", toSeq }]);
        return { song: saved, label: step.label };
      }),
    );
  }

  // ---- internals (continued) ---------------------------------------------

  /**
   * The quick plan edits: one activity, one hold on the song, one undo step.
   * Fast, but they still say what is happening — the loop can drive them too.
   */
  private edit(song: Song, label: string, requestId: string | undefined, fn: (fresh: Song) => Promise<Song>): Promise<Song> {
    return this.withActivity({ kind: "edit", request: song.request.text, message: label, fraction: null, ...(requestId ? { requestId } : {}) }, () =>
      this.queue(song, fn),
    );
  }

  /**
   * The one write. Append to the song's log, publish the projection, and — when
   * it is the active song — announce the stacks the fold now derives. A batch
   * the fold answers with nothing new appends nothing, and this still publishes:
   * the app's picture is refreshed either way.
   */
  private async commit(id: string, events: readonly SongEvent[]): Promise<Song> {
    const song = await this.deps.songs.append(id, events);
    this.publish(song);
    if (this.deps.store.getSong()?.id === id) this.deps.store.setSongHistory(await this.deps.songs.history(id));
    return song;
  }

  /** Push an updated song to the app, but only if it is the active one: never activate a library song by side effect. */
  private publish(song: Song): void {
    if (this.deps.store.getSong()?.id === song.id) this.deps.store.setSong(song);
  }

  /**
   * Runs `fn` on the latest saved version of the song, behind anything already
   * running for it. Both halves matter: serialising alone would still hand the
   * second caller the copy it was holding before the first one changed
   * anything, and it would build the whole song in Live a second time.
   */
  private queue<T>(song: Song, fn: (fresh: Song) => Promise<T>): Promise<T> {
    return this.single(song.id, async () => fn((await this.deps.songs.get(song.id)) ?? song));
  }

  /** Queues `fn` behind anything already running for this song, so the two never interleave. */
  private single<T>(songId: string, fn: () => Promise<T>): Promise<T> {
    const before = this.inFlight.get(songId);
    const run = before ? before.then(fn) : fn();
    const settled = run.then(
      () => {},
      () => {},
    );
    this.inFlight.set(songId, settled);
    void settled.then(() => {
      if (this.inFlight.get(songId) === settled) this.inFlight.delete(songId);
    });
    return run;
  }
}

/** A form write in flight, shared by every compose waiting on the same genre and loop. */
interface FormFlight {
  promise: Promise<WrittenForm>;
  /** Aborts the write itself; only when the last waiter has gone. */
  controller: AbortController;
  waiters: number;
}

/**
 * Wait on a shared form write under one compose's signal: that compose stops waiting the moment
 * its signal aborts, and the write is abandoned only when no waiter is left.
 */
function waitOnFlight(flight: FormFlight, signal: AbortSignal): Promise<WrittenForm> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  flight.waiters += 1;
  return new Promise<WrittenForm>((resolve, reject) => {
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      signal.removeEventListener("abort", onAbort);
      flight.waiters -= 1;
    };
    const onAbort = () => {
      leave();
      if (flight.waiters === 0) flight.controller.abort(abortReason(signal));
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    flight.promise.then(
      (value) => {
        leave();
        resolve(value);
      },
      (err: unknown) => {
        leave();
        reject(err);
      },
    );
  });
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error("aborted");
}
