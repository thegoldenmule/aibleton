import { isBannedPack, type Activity, type ActivityKind, type Band, type BanRecord, type BandPart, type ComposeStage, type Song, type SongHistory, type Template, type TranscriptField } from "@aibleton/protocol";
import { newId } from "../core/commands.ts";
import type { RecipeBook } from "../core/recipes.ts";
import type { SongHistoryStore } from "../core/song-history.ts";
import type { SongStore } from "../core/songs.ts";
import type { StateStore } from "../core/state.ts";
import type { Logger } from "../log.ts";
import type { AbletonPort } from "../ports/ableton/types.ts";
import type { SplicePort } from "../ports/splice/types.ts";
import type { Briefer } from "./briefer/index.ts";
import { arrangeSong, describeStep, underDir, type ArrangeOutcome } from "./arrange.ts";
import { composeSong } from "./compose.ts";
import { downloadPicks, reuseDownloaded, type DownloadOutcome } from "./download.ts";
import { layTemplate, staffBand } from "./library.ts";
import { addPart, removePart, setPlacement, type AddPartInput } from "./edit.ts";
import { carryForward, undoKey } from "./history.ts";
import { songFields } from "./narrate.ts";
import { pickCandidate, resolveSong } from "./resolve.ts";

/**
 * Every song operation, once. The pure modules (compose, resolve, edit,
 * arrange, download) decide what changes; this is the only place a song is
 * persisted, published to the app and narrated. Two callers: the REST routes,
 * which the drummer's clicks reach directly, and the agent loop, which reaches
 * it through brain actions. Routes keep the Hono plumbing and every status
 * code; nothing in here knows about HTTP.
 *
 * Mutating methods take an explicit `Song` because the routes address
 * `/songs/:id` while the loop always means the active one
 * (`svc.setPlacement(svc.requireActive(), …)`), evaluated when the action is
 * applied rather than when the brain decided on it.
 */

/** Compose was asked for while a song was already active. The drummer clears it first, or says so. */
export class SongAlreadyActiveError extends Error {
  constructor(readonly song: Song) {
    super(`“${song.name}” is already the active song; clear it before composing another`);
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
}

export interface ResolveOutcome {
  song: Song;
  failedSlotIds: string[];
}

export interface AddPartOutcome {
  song: Song;
  /** The part as it went in, with the id the tools take from here on. */
  part: BandPart;
  /** Of the new part's slots only: the rest of the song was not searched. */
  failedSlotIds: string[];
}

export interface SongServiceDeps {
  songs: SongStore;
  /** The undo stack of every song, one bounded file each. Written only from `recorded`, `undo` and `redo`. */
  history: SongHistoryStore;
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

  async delete(id: string): Promise<boolean> {
    const deleted = await this.deps.songs.delete(id);
    if (deleted && this.deps.store.getSong()?.id === id) this.deps.store.setSong(null);
    // Its undo stack goes with it: twenty snapshots of a song that no longer exists are just disk.
    await this.deps.history.drop(id);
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
        let [templates, bands] = await Promise.all([this.deps.templates.list(), this.deps.bands.list()]);
        // The request goes into the conversation before the slow part, so the app shows it while composing.
        if (opts.announce) this.deps.store.appendTranscript({ role: "user", kind: "compose", text: opts.text, at: this.deps.now() });
        // Two audiences: the activity carries the step the session column's bar is on, the
        // conversation keeps every step. That trail is the record of how the song was made,
        // so it stays in the transcript long after the activity is gone.
        const narrate = (stage: ComposeStage, message: string, fields: TranscriptField[] = []) => {
          update(message, { fields, fraction: COMPOSE_FRACTION[stage] });
          this.deps.store.appendTranscript({ role: "mate", kind: "step", text: message, at: this.deps.now(), fields });
        };

        // A fresh install has nothing to pick from, and "write me a funk tune"
        // failing on a library the drummer never knew they had to fill is not an
        // answer. Both seeds run off the compose's own seed, so the same request
        // twice on two fresh installs lands in the same place, and both are
        // narrated: a form and a band appearing unasked needs explaining.
        if (templates.length === 0) templates = [await this.seedTemplate(seed, narrate)];
        if (bands.length === 0) bands = [await this.seedBand(seed, opts.signal, narrate)];

        const song = await composeSong({
          onProgress: narrate,
          text: opts.text,
          seed,
          ...(opts.name !== undefined ? { name: opts.name } : {}),
          templates,
          bands,
          briefer: this.deps.briefer,
          recipes: this.deps.recipes,
          saveBands: (bands) => this.deps.bands.saveAll(bands),
          now: this.deps.now,
          signal: opts.signal,
        });
        await this.deps.songs.save(song);
        this.deps.store.setSong(song);
        // The closing reply carries the same facts the trail built up, so the song is legible at a glance later.
        this.deps.store.setLastMessage(song.brief.summary, this.deps.now(), undefined, songFields(song.template, song.band, song.brief, song.plan));

        // Search is free and always wanted, and a guarantee enforced by a prompt is
        // not a guarantee, so it is chained here rather than left to the caller.
        // The song is already saved and active: a failure costs candidates, not the song.
        // It runs under the compose activity, hence `searchSlots` rather than `resolve`, and it is
        // not `recorded`: a new song has no before to go back to, so a compose is never an undo step.
        // The search shares the compose's bar, mapped into the tail of it, so it never runs backwards.
        update("searching Splice for every slot", { fraction: COMPOSE_FRACTION.done });
        const searching: ActivityUpdate = (message, extra) =>
          update(message, { ...extra, fraction: COMPOSE_FRACTION.done + (1 - COMPOSE_FRACTION.done) * (extra?.fraction ?? 0) });
        try {
          return { song: (await this.queue(song, (fresh) => this.searchSlots(fresh, opts.signal, searching))).song };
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
   * The first form in an empty library. Free and instant — no model is in the
   * loop — so it is laid out rather than refused.
   */
  private async seedTemplate(seed: number, narrate: (stage: ComposeStage, message: string, fields?: TranscriptField[]) => void): Promise<Template> {
    const template = await this.deps.templates.save(layTemplate({ seed }, { now: this.deps.now }));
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
   * a few queries per slot, fanned out, so each slot is saved and published as
   * its candidates land, and the run carries on even if the browser that asked
   * for it goes away (a reload mid-resolve loses nothing).
   */
  async resolve(song: Song, signal: AbortSignal, requestId?: string, only?: readonly string[]): Promise<ResolveOutcome> {
    const message = only ? `searching Splice for ${only.length} slot${only.length === 1 ? "" : "s"}` : "searching Splice for every slot";
    // One undo step, and only if the plan moved: a search that found the same sounds again pushes nothing.
    return this.withActivity(
      { kind: "resolve", request: song.request.text, message, fraction: 0, ...(requestId ? { requestId } : {}) },
      (update) => this.recorded(song, message, (fresh) => this.searchSlots(fresh, signal, update, only)),
    );
  }

  /**
   * The search itself, on a song whose turn the caller already holds — no queue, no activity of
   * its own. `resolve` wraps it in both; `compose` runs it under the compose activity; `addPart`
   * runs it inside the hold it took for the edit, which is the one place calling `resolve` instead
   * would deadlock on `single`. `only` narrows the search to those slots, so the rest of the song
   * keeps its picks.
   */
  private async searchSlots(fresh: Song, signal: AbortSignal, update: ActivityUpdate, only?: readonly string[]): Promise<ResolveOutcome> {
    const total = only ? only.length : fresh.plan.slots.length;
    let done = 0;
    const bans = this.deps.bans.all();
    const result = await resolveSong(fresh, {
      splice: this.deps.splice,
      log: this.deps.log,
      signal,
      ...(only ? { only } : {}),
      isBanned: (sound) => isBannedPack(sound.pack, bans),
      onSlot: async (s) => {
        done += 1;
        update(`searched Splice for ${done} of ${total} slots`, { fraction: total > 0 ? done / total : 1 });
        this.publish(await this.deps.songs.save(reuseDownloaded(s)));
      },
    });
    // A pick that another slot already has on disk is reused for free.
    const saved = await this.deps.songs.save(reuseDownloaded(result.song));
    this.publish(saved);
    return { song: saved, failedSlotIds: result.failedSlotIds };
  }

  /**
   * Choose which candidate a slot downloads.
   * @throws SlotNotFoundError, NotACandidateError, BannedPackError
   */
  async pick(song: Song, slotId: string, soundUuid: string, requestId?: string): Promise<Song> {
    return this.edit(song, `choosing a sound for ${slotId}`, requestId, async (fresh) => {
      const bans = this.deps.bans.all();
      const saved = await this.deps.songs.save(reuseDownloaded(pickCandidate(fresh, slotId, soundUuid, (sound) => isBannedPack(sound.pack, bans))));
      this.publish(saved);
      return saved;
    });
  }

  /**
   * Bring a part in for one occurrence, or rest it.
   * @throws PartNotFoundError, OccurrenceNotFoundError
   */
  async setPlacement(song: Song, partId: string, occurrence: number, plays: boolean, requestId?: string): Promise<Song> {
    return this.edit(song, `${plays ? "bringing" : "resting"} ${partId} in ${occurrence + 1}`, requestId, async (fresh) => {
      const edited = setPlacement(fresh, partId, occurrence, plays);
      const saved = edited === fresh ? edited : await this.deps.songs.save(edited);
      this.publish(saved);
      return saved;
    });
  }

  /**
   * Drop a part from the song: its track, its slots and placements. The last part cannot go.
   * @throws PartNotFoundError, LastPartError
   */
  async removePart(song: Song, partId: string, requestId?: string): Promise<Song> {
    return this.edit(song, `dropping ${partId}`, requestId, async (fresh) => {
      const saved = await this.deps.songs.save(removePart(fresh, partId));
      this.publish(saved);
      return saved;
    });
  }

  /**
   * Bring a new part into the song, then search Splice for its slots and nothing
   * else. Two activities — the part is saved before the slow search, so an abort
   * mid-search leaves it in the song with empty slots — but **one** undo step and
   * one hold on the song: the search goes through `searchSlots` inside the turn
   * the edit took, because `resolve` from here would queue behind ourselves and
   * never run. A part that plays nowhere yet has no slots, so nothing is searched.
   * @throws InvalidPartError, OccurrenceNotFoundError
   */
  async addPart(song: Song, input: AddPartInput, signal: AbortSignal, requestId?: string): Promise<AddPartOutcome> {
    const label = `${input.name?.trim() || input.role.trim()} (${input.role.trim()})`;
    const activity = (kind: ActivityKind, message: string, fraction: number | null) => ({ kind, request: song.request.text, message, fraction, ...(requestId ? { requestId } : {}) });
    return this.recorded(song, `adding ${label}`, async (fresh) => {
      const added = await this.withActivity(activity("edit", `adding ${label}`, null), async () => {
        const out = addPart(fresh, input);
        const saved = await this.deps.songs.save(out.song);
        this.publish(saved);
        return { ...out, song: saved };
      });
      if (added.slotIds.length === 0) return { song: added.song, part: added.part, failedSlotIds: [] };
      const n = added.slotIds.length;
      const searched = await this.withActivity(activity("resolve", `searching Splice for ${n} slot${n === 1 ? "" : "s"}`, 0), (update) =>
        this.searchSlots(added.song, signal, update, added.slotIds),
      );
      return { song: searched.song, part: added.part, failedSlotIds: searched.failedSlotIds };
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
   * asset. Each file that lands is saved and published before the next one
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
            onProgress: async (s) => {
              this.publish(await this.deps.songs.save(s));
              try {
                // `runArrange`, not `arrange`: this song's turn is already held, and the drummer
                // wants one line about the download, not one per file. No activity update either:
                // the credits being spent are what the bar is counting, not the Live steps.
                const arranged = await this.runArrange(s, signal);
                for (const f of arranged.failed) this.deps.log.warn(`arranging after download: ${describeStep(f.step)} failed: ${f.error}`);
                return arranged.song;
              } catch (err) {
                this.deps.log.warn(`arranging after download failed: ${err instanceof Error ? err.message : String(err)}`);
                return s;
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
      onProgress: async (s) => this.publish(await this.deps.songs.save(s)),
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

  /** Take back the last recorded step on this song. @throws NothingToUndoError */
  undo(song: Song, requestId?: string): Promise<UndoOutcome> {
    return this.restore(song, "undo", requestId);
  }

  /** Put back the last step undone. Any recorded step in between has cleared it. @throws NothingToRedoError */
  redo(song: Song, requestId?: string): Promise<UndoOutcome> {
    return this.restore(song, "redo", requestId);
  }

  /** The stacks as the app shows them, for any saved song. */
  history(songId: string): Promise<SongHistory> {
    return this.deps.history.history(songId);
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
      const history = await this.deps.history.history(id);
      // Re-checked after the read: the active song may have moved on while the file was loading.
      if (this.deps.store.getSong()?.id === id) this.deps.store.setSongHistory(history);
    } catch (err) {
      this.deps.log.warn(`could not read the undo history of song ${id}`, err);
    }
  }

  /**
   * Both directions of undo are the same move: the top of one stack, carried
   * forward onto the song as it is now, saved, and the current song pushed onto
   * the other stack. The label is peeked before the activity opens so the
   * spinner can say what is being undone; the check inside the hold is the one
   * that counts.
   */
  private async restore(song: Song, direction: "undo" | "redo", requestId?: string): Promise<UndoOutcome> {
    const nothing = () => (direction === "undo" ? new NothingToUndoError() : new NothingToRedoError());
    const peek = (await this.deps.history.load(song.id))[direction].at(-1);
    if (!peek) throw nothing();
    const message = `${direction === "undo" ? "undoing" : "redoing"}: ${peek.label}`;
    return this.withActivity({ kind: "edit", request: song.request.text, message, fraction: null, ...(requestId ? { requestId } : {}) }, () =>
      this.queue(song, async (fresh) => {
        const top = (await this.deps.history.load(fresh.id))[direction].at(-1);
        if (!top) throw nothing();
        // Saved first: a history write that fails is logged and the stacks move anyway, so the
        // song on disk is the thing that must not be left half done.
        const saved = await this.deps.songs.save(carryForward(top.song, fresh));
        const at = this.deps.now();
        await (direction === "undo" ? this.deps.history.undo(fresh.id, fresh, at) : this.deps.history.redo(fresh.id, fresh, at));
        this.publish(saved);
        await this.announceHistory(fresh.id);
        return { song: saved, label: top.label };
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
      this.recorded(song, label, fn),
    );
  }

  /**
   * One undo step around one service call: `fn` runs on the latest saved song,
   * behind anything already running for it, and the song as it was goes on the
   * stack afterwards **iff** the plan changed — judged by `undoKey`, so a search
   * that found the same sounds or a placement already set pushes nothing. The
   * after side is read back from disk rather than taken from `fn`'s answer,
   * because a search that aborted half way has saved some slots and then
   * thrown, and those are the drummer's to take back too.
   */
  private recorded<T>(song: Song, label: string, fn: (fresh: Song) => Promise<T>): Promise<T> {
    return this.queue(song, async (fresh) => {
      const before = undoKey(fresh);
      try {
        return await fn(fresh);
      } finally {
        const after = (await this.deps.songs.get(fresh.id)) ?? fresh;
        if (undoKey(after) !== before) {
          await this.deps.history.push(fresh.id, label, fresh, this.deps.now());
          await this.announceHistory(fresh.id);
        }
      }
    });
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
