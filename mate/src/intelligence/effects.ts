import { formTotalBars, parseForm } from "@aibleton/protocol";
import type { Activity, Band, Template } from "@aibleton/protocol";
import type { Clock } from "../core/clock.ts";
import { envelope, type CommandBody } from "../core/commands.ts";
import type { Mailbox } from "../core/mailbox.ts";
import type { RecipeBook } from "../core/recipes.ts";
import type { StateStore } from "../core/state.ts";
import type { Logger } from "../log.ts";
import type { AbletonPort } from "../ports/ableton/types.ts";
import type { SplicePort } from "../ports/splice/types.ts";
import { generateTemplate, staffBand } from "../songwriting/library.ts";
import { ScriptedTemplateWriter } from "../songwriting/template-writer/scripted.ts";
import type { TemplateWriter } from "../songwriting/template-writer/types.ts";
import { LinkedSoundError, NothingToRedoError, NothingToUndoError, refusedSentence, type SongService } from "../songwriting/service.ts";
import type { Action, ActionResult, Brain } from "./brain/types.ts";
import type { Effect } from "./machine.ts";

/**
 * What writing to a library needs: somewhere to save each kind of record, and the recipe book the
 * staffing reads. Structural rather than the `LibraryStore` classes, so a test can hand over a
 * collector. Deliberately narrower than the brain's `LibraryToolDeps`, which only ever reads.
 */
export interface LibraryWriterDeps {
  bands: { save(band: Band): Promise<Band> };
  templates: { save(template: Template): Promise<Template> };
  /** Consulted for a genre's recipe, and asked to write one when it has none — the slow half. */
  recipes: RecipeBook;
  /** Writes a form for a genre (`generate_template` with one): the writer compose uses. The scripted one when absent. */
  templateWriter?: TemplateWriter;
}

export interface EffectRunnerDeps {
  brain: Brain;
  ableton: AbletonPort;
  splice: SplicePort;
  mailbox: Mailbox;
  store: StateStore;
  clock: Clock;
  log: Logger;
  /**
   * The one implementation of every song operation, shared with the REST routes. Optional: a loop
   * built without it simply cannot run song actions, which is what most tests want.
   */
  songs?: SongService;
  /**
   * The band and template libraries, for the two generate actions. Optional for the same reason
   * `songs` is: a loop built without them simply cannot run them, which is what most tests want.
   */
  library?: LibraryWriterDeps;
}

/** The only impure part of the intelligence module. Executes effects and feeds completions back as commands. */
export class EffectRunner {
  private inflight = new Set<Promise<void>>();
  /**
   * Brain calls and action sets share a requestId but need separate maps. `post("brainDecided")`
   * drains the mailbox synchronously inside the `.then`, so `applyActions` registers its controller
   * *before* `callBrain`'s `.finally(delete)` runs — one map and that delete silently disarms cancel.
   */
  private brainControllers = new Map<string, AbortController>();
  private actionControllers = new Map<string, AbortController>();
  private timers = new Set<number>();

  constructor(private readonly deps: EffectRunnerDeps) {}

  run(effects: Effect[]): void {
    for (const effect of effects) this.runOne(effect);
  }

  inFlight(): number {
    return this.inflight.size;
  }

  /** Resolves when every in-flight effect has completed (including ones started meanwhile). */
  async settle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  abortAll(): void {
    for (const c of [...this.brainControllers.values(), ...this.actionControllers.values()]) c.abort();
    this.brainControllers.clear();
    this.actionControllers.clear();
    for (const t of this.timers) this.deps.clock.clearTimeout(t);
    this.timers.clear();
  }

  private runOne(effect: Effect): void {
    const { deps } = this;
    switch (effect.type) {
      case "refreshSnapshot":
        this.track(
          deps.ableton.getSnapshot().then(
            (snapshot) => {
              deps.store.setDaw(snapshot);
              this.post({ type: "snapshotReady", snapshot });
            },
            (err) => this.post({ type: "snapshotFailed", error: message(err) }),
          ),
        );
        return;
      case "callBrain": {
        const controller = new AbortController();
        this.brainControllers.set(effect.requestId, controller);
        // The brain can take half a minute. Without this the app has nothing to show between the
        // drummer pressing send and the first action landing.
        const thinking = this.startThinking(effect.requestId, effect.input.userText ?? effect.input.goal ?? "");
        this.track(
          deps.brain
            .decide(effect.input, controller.signal, {
              // What the brain read on the way to a decision, onto the bus (and so the journal) as it
              // happens: a turn that went wrong is then legible from the file alone.
              onRead: (read) => {
                if (controller.signal.aborted) return;
                deps.store.events.emit({
                  type: "tool.read",
                  tool: read.tool,
                  args: trim(JSON.stringify(read.args), READ_ARGS_CHARS),
                  ok: read.ok,
                  ...(read.detail ? { detail: trim(read.detail, READ_DETAIL_CHARS) } : {}),
                  requestId: effect.requestId,
                });
              },
            })
            .then(
              (decision) => {
                if (controller.signal.aborted) return;
                this.post({ type: "brainDecided", requestId: effect.requestId, decision });
              },
              (err) => {
                if (controller.signal.aborted) return;
                this.post({ type: "brainFailed", requestId: effect.requestId, error: message(err) });
              },
            )
            .finally(() => {
              this.brainControllers.delete(effect.requestId);
              // By identity: posting `brainDecided` drains synchronously, so by the time this runs
              // the actions it decided on may already have an activity of their own in the store.
              if (deps.store.getActivity() === thinking) deps.store.setActivity(null);
            }),
        );
        return;
      }
      case "abortBrain":
        this.brainControllers.get(effect.requestId)?.abort();
        this.brainControllers.delete(effect.requestId);
        return;
      case "abortActions":
        this.actionControllers.get(effect.requestId)?.abort();
        this.actionControllers.delete(effect.requestId);
        return;
      case "applyActions":
        this.track(this.applyActions(effect.requestId, effect.actions, effect.userPrompt));
        return;
      case "emitEvent":
        if (effect.event.type === "message") deps.store.setLastMessage(effect.event.text, deps.clock.now(), effect.event.requestId);
        else deps.store.events.emit(effect.event);
        return;
      case "enqueue":
        deps.mailbox.enqueue(effect.cmd);
        return;
      case "scheduleCommand": {
        const handle = deps.clock.setTimeout(() => {
          this.timers.delete(handle);
          this.post(effect.cmd);
        }, effect.delayMs);
        this.timers.add(handle);
        return;
      }
      default: {
        // tsconfig has no noImplicitReturns, so without this a new Effect would silently do nothing.
        const never: never = effect;
        throw new Error(`runOne: unhandled effect ${JSON.stringify(never)}`);
      }
    }
  }

  private async applyActions(requestId: string, actions: Action[], userPrompt?: string): Promise<void> {
    const controller = new AbortController();
    this.actionControllers.set(requestId, controller);
    const results: ActionResult[] = [];
    try {
      for (let i = 0; i < actions.length; i++) {
        // Checked between actions, never mid-action: an Ableton call already sent has landed.
        if (controller.signal.aborted) {
          this.post({ type: "actionsDone", requestId, results, aborted: true });
          return;
        }
        const action = actions[i]!;
        try {
          const detail = await this.applyOne(action, controller.signal, requestId, userPrompt);
          results.push({ action, ok: true, detail });
          this.deps.store.events.emit({ type: "action.applied", action: action.type, ok: true, detail, requestId });
        } catch (err) {
          const detail = message(err);
          this.deps.log.warn(`action ${action.type} failed`, detail);
          this.deps.store.events.emit({ type: "action.applied", action: action.type, ok: false, detail, requestId });
          // The successful results go with it: they are already in the set and cannot be undone.
          this.post({ type: "actionFailed", requestId, index: i, error: detail, results });
          return;
        }
      }
      this.post({ type: "actionsDone", requestId, results });
    } finally {
      this.actionControllers.delete(requestId);
    }
  }

  /**
   * One action against the ports. `signal` is the set's: no port call takes one yet, so the check
   * that stops a cancelled set is the one between actions, but a case that makes several calls or
   * runs long should re-check it here.
   */
  private async applyOne(action: Action, signal: AbortSignal, requestId: string, userPrompt?: string): Promise<string | undefined> {
    const { ableton, splice } = this.deps;
    const ctx = userPrompt ? { userPrompt } : undefined;
    switch (action.type) {
      // Live. Transport, tempo, firing clips on tracks mate built and removing what it built:
      // nothing here writes music. The three removals the stock server lacks are checked against
      // the Remote Script's capabilities first and answer with a sentence rather than a throw — a
      // throw is an `actionFailed`, which parks the machine in `error` and abandons the rest of the
      // turn, and a missing script should cost the drummer an explanation, not the turn.
      case "setTempo":
        await ableton.setTempo(action.bpm, ctx);
        return `${action.bpm} bpm`;
      case "fireClip":
        await ableton.fireClip(action.track, action.slot, ctx);
        return;
      case "deleteClip":
        await ableton.deleteClip(action.track, action.slot, ctx);
        return `cleared slot ${action.slot} on track ${action.track}`;
      case "deleteArrangementClip": {
        if (!(await ableton.capabilities(ctx)).deleteArrangementClip) return cannotInLive("delete an arrangement clip", "delete_arrangement_clip");
        const { deleted } = await ableton.deleteArrangementClip(action.track, action.atBeat, undefined, ctx);
        return `deleted ${deleted} clip${deleted === 1 ? "" : "s"} at beat ${action.atBeat} on track ${action.track}`;
      }
      case "trimArrangementClip": {
        if (!(await ableton.capabilities(ctx)).trimArrangementClip) return cannotInLive("trim an arrangement clip", "set_arrangement_clip_end");
        const { endBeat } = await ableton.trimArrangementClip(action.track, action.atBeat, action.endBeat, ctx);
        return `the clip at beat ${action.atBeat} on track ${action.track} now ends at beat ${endBeat}`;
      }
      case "deleteTrack": {
        if (!(await ableton.capabilities(ctx)).deleteTrack) return cannotInLive("delete a track", "delete_track");
        await ableton.deleteTrack(action.track, ctx);
        return `deleted track ${action.track}; every later track moved down one`;
      }
      case "startPlayback":
        await ableton.startPlayback(ctx);
        return;
      case "stopPlayback":
        await ableton.stopPlayback(ctx);
        return;
      case "splicePromptToStack": {
        const stack = await splice.promptToStack(action.prompt, action.bpm);
        return `stack ${stack.name} (${stack.layers.length} layers)`;
      }
      // The song plan. Each of these goes through the service the drummer's buttons call, and each
      // reads the active song when it runs, so a compose and an edit of it can queue in one turn.
      case "composeSong": {
        let out;
        try {
          out = await this.songs().compose({
            text: action.text,
            ...(action.name ? { name: action.name } : {}),
            ...(action.basedOn ? { basedOn: action.basedOn } : {}),
            signal,
            requestId,
          });
        } catch (err) {
          // A link that names no sound is an answer to give the drummer, not a failed turn; nothing was composed.
          if (err instanceof LinkedSoundError) return linkedSoundAnswer(err);
          throw err;
        }
        const { plan } = out.song;
        const found = plan.slots.filter((s) => s.candidates.length > 0).length;
        return `“${out.song.name}”: ${plan.tracks.length} parts, ${found}/${plan.slots.length} slots with sounds${out.resolveError ? `; the Splice search failed (${out.resolveError})` : ""}`;
      }
      case "clearActiveSong": {
        const was = this.songs().clearActive();
        return was ? `put “${was.name}” away` : "no song was active";
      }
      case "resolveSong": {
        const songs = this.songs();
        const out = await songs.resolve(songs.requireActive(), signal, requestId);
        const found = out.song.plan.slots.filter((s) => s.candidates.length > 0).length;
        // Refused slots are not "found nothing": other words would not help, asking again would.
        const empty = out.failedSlotIds.length - out.refusedSlotIds.length;
        const refused = refusedSentence(out);
        return `${found}/${out.song.plan.slots.length} slots have sounds${empty > 0 ? `, ${empty} found nothing` : ""}${refused ? `; ${refused}` : ""}`;
      }
      case "pickSlot": {
        const songs = this.songs();
        const song = await songs.pick(songs.requireActive(), action.slotId, action.soundUuid, requestId);
        const slot = song.plan.slots.find((s) => s.id === action.slotId);
        const name = slot?.candidates.find((c) => c.uuid === action.soundUuid)?.fileName ?? action.soundUuid;
        return `${action.slotId}: ${name}`;
      }
      case "setPlacement": {
        const songs = this.songs();
        await songs.setPlacement(songs.requireActive(), action.partId, action.occurrence, action.plays, requestId);
        return `${action.partId} ${action.plays ? "plays" : "rests"} in occurrence ${action.occurrence}`;
      }
      case "addPart": {
        const songs = this.songs();
        const out = await songs.addPart(
          songs.requireActive(),
          {
            role: action.role,
            ...(action.name !== undefined ? { name: action.name } : {}),
            ...(action.brief !== undefined ? { brief: action.brief } : {}),
            ...(action.occurrences !== undefined ? { occurrences: action.occurrences } : {}),
          },
          signal,
          requestId,
        );
        // Named back by id: the brain has never seen this part, and the id is what every other tool takes.
        const slots = out.song.plan.slots.filter((s) => s.partId === out.part.id);
        const found = slots.filter((s) => s.candidates.length > 0).length;
        return `added ${out.part.name} (${out.part.role}) as ${out.part.id}: ${found}/${slots.length} slots with sounds`;
      }
      case "removePart": {
        const songs = this.songs();
        const song = await songs.removePart(songs.requireActive(), action.partId, requestId);
        return `dropped ${action.partId}, ${song.plan.tracks.length} parts left`;
      }
      case "arrangeSong": {
        const songs = this.songs();
        const out = await songs.arrange(songs.requireActive(), signal, requestId);
        // `arrange` already says the sentence to the drummer; this is the trail line, not a repeat.
        return `${out.applied.length} applied${out.failed.length ? `, ${out.failed.length} failed` : ""}`;
      }
      case "undoSong":
      case "redoSong": {
        const songs = this.songs();
        const active = songs.requireActive();
        try {
          const out = action.type === "undoSong" ? await songs.undo(active, requestId) : await songs.redo(active, requestId);
          return `${action.type === "undoSong" ? "undid" : "redid"} ${out.label}`;
        } catch (err) {
          // An empty stack is an answer, not a failure: a throw would park the machine in `error`.
          if (err instanceof NothingToUndoError || err instanceof NothingToRedoError) return err.message;
          throw err;
        }
      }
      // The libraries. These go through the same `staffBand`/`generateTemplate` the app's generate
      // buttons call, and then save — the routes hand back a draft for the drummer to confirm,
      // and the brain has no draft UI to confirm from.
      case "generateBand": {
        const library = this.libraries();
        const band = await library.bands.save(
          await staffBand(
            {
              ...(action.genre !== undefined ? { genre: action.genre } : {}),
              ...(action.size !== undefined ? { size: action.size } : {}),
              ...(action.name !== undefined ? { name: action.name } : {}),
            },
            // The set's signal: the recipe write is the one thing here long enough to abandon.
            { recipes: library.recipes, now: () => this.deps.clock.now(), signal },
          ),
        );
        return `“${band.name}”: ${band.parts.map((p) => `${p.name} (${p.role})`).join(", ")}`;
      }
      case "generateTemplate": {
        const library = this.libraries();
        const template = await library.templates.save(
          // With a genre the model writes the form (the set's signal can abandon it); without, it is laid out.
          await generateTemplate(
            {
              ...(action.genre !== undefined ? { genre: action.genre } : {}),
              ...(action.name !== undefined ? { name: action.name } : {}),
              ...(action.alphabet !== undefined ? { alphabet: action.alphabet } : {}),
              ...(action.count !== undefined ? { count: action.count } : {}),
              ...(action.home !== undefined ? { home: action.home } : {}),
              ...(action.maxRun !== undefined ? { maxRun: action.maxRun } : {}),
              ...(action.bars !== undefined ? { bars: action.bars } : {}),
              ...(action.bpm !== undefined ? { bpm: action.bpm } : {}),
            },
            { writer: library.templateWriter ?? new ScriptedTemplateWriter(), now: () => this.deps.clock.now(), signal },
          ),
        );
        // Sections counted along the form, not distinct letters: "a8 b8 a8" is three to play.
        const entries = parseForm(template.form);
        return `“${template.name}”: ${template.form} (${entries.length} sections, ${formTotalBars(entries)} bars)`;
      }
      default: {
        // `Promise<string | undefined>` would otherwise let a missing case resolve to a silent success.
        const never: never = action;
        throw new Error(`applyOne: unhandled action ${JSON.stringify(never)}`);
      }
    }
  }

  /** Publishes "the bandmate is thinking" and hands back the record, so only that one is cleared later. */
  private startThinking(requestId: string, request: string): Activity {
    const at = this.deps.clock.now();
    const activity: Activity = {
      requestId,
      kind: "think",
      request,
      message: "thinking it over",
      fields: [],
      fraction: null,
      startedAt: at,
      at,
      cancellable: true,
    };
    this.deps.store.setActivity(activity);
    return activity;
  }

  /** The song library, or a failure that names the reason. Wired in `index.ts`; absent in most tests. */
  private songs(): SongService {
    const { songs } = this.deps;
    if (!songs) throw new Error("no song library is wired up, so song actions cannot run");
    return songs;
  }

  /** The two libraries, or a failure that names the reason. Wired in `index.ts`; absent in most tests. */
  private libraries(): LibraryWriterDeps {
    const { library } = this.deps;
    if (!library) throw new Error("no band or template library is wired up, so generate actions cannot run");
    return library;
  }

  private post(body: CommandBody): void {
    this.deps.mailbox.enqueue(envelope(body, "loop", this.deps.clock.now()));
  }

  private track(p: Promise<void>): void {
    const wrapped = p.catch((err) => this.deps.log.error("effect failed", err)).finally(() => this.inflight.delete(wrapped));
    this.inflight.add(wrapped);
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** How much of a brain read reaches the journal: enough to see what was asked and what came back. */
const READ_ARGS_CHARS = 500;
const READ_DETAIL_CHARS = 300;

function trim(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The detail for a Live removal the connected Remote Script cannot do: what, and what to install. */
function cannotInLive(what: string, tool: string): string {
  return `Live's remote script cannot ${what} (install the 1.8.0 script from ableton-mcp/, which adds ${tool}); nothing was changed`;
}

/**
 * What the brain is told when a compose could not be built on its link, so it gives the drummer the
 * right next step: a dead link wants the file name, an unreachable Splice wants a minute and a retry.
 */
export function linkedSoundAnswer(err: LinkedSoundError): string {
  if (err.kind === "unavailable") return `${err.message}; nothing was composed — Splice could not be reached or read, so say so and suggest trying again in a minute (the link may be fine)`;
  if (err.kind === "not-a-loop") return `${err.message}; nothing was composed — a song is built on a loop, so ask for a loop instead`;
  return `${err.message}; nothing was composed — ask for the file name`;
}
