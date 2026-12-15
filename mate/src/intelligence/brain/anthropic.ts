import Anthropic from "@anthropic-ai/sdk";
import { isMateTrack, isRestRef, parseForm, parseSpliceSampleUrls, sampleSlotId } from "@aibleton/protocol";
import type { ClipRef, DawState, RequestContext, Song } from "@aibleton/protocol";
import type { Logger } from "../../log.ts";
import type { AbletonPort } from "../../ports/ableton/types.ts";
import type { Sound, SplicePort } from "../../ports/splice/types.ts";
import { soundBars } from "../../songwriting/resolve.ts";
import { isReadOnlyTool, toolDefinitions, toolToAction } from "../tools/index.ts";
import { isLibraryTool, runLibraryTool, type LibraryToolDeps } from "../tools/library.tools.ts";
import type { Action, Brain, BrainHooks, BrainInput, Decision } from "./types.ts";
import type { SongDigest } from "../../songwriting/digest.ts";

export interface AnthropicBrainOptions {
  client: Anthropic;
  model: string;
  log: Logger;
  ableton: AbletonPort;
  splice: SplicePort;
  /**
   * The active song, read fresh on every call. A getter rather than the service because the brain
   * is built before the song library is; absent means no song tools are offered at all.
   */
  getSong?: () => Song | null;
  /**
   * The saved libraries, for the library tools. One field rather than three, so "built without the
   * libraries" is one absent thing and there is no half-wired state: absent means none of the seven
   * are offered — the five reads that run inline here, and the two generates that queue as actions
   * and are applied against the same stores by `EffectRunner`. Not a getter — unlike `getSong`
   * these exist before the brain does, and the stores are read fresh on every call anyway.
   */
  library?: LibraryToolDeps;
  maxIterations?: number;
  maxTokens?: number;
}

const SYSTEM_PROMPT = `You are "mate", an AI bandmate sitting in on a drummer's practice session. You control an Ableton Live set on their machine and can browse Splice for sounds.

How you work:
- You are not realtime. Each time you are called you get a fresh snapshot of the Ableton session (transport, tracks, clip slots), the drummer's current goal if any, what they just said if anything, which view they said it from (and, on the song, which clips they had clicked before typing — "this"/"these" mean those), and a short history of previous decisions.
- Read-only tools (get_session, splice_search, splice_lookup, get_slot_candidates, and the library reads below) run immediately and return real data.
- Never say what a link is — a pack, a loop, a genre, a tempo — without having read it. A splice.com/sounds/sample/ link is always one sound, never a pack. Links in what the drummer just typed are looked up before you are called and listed under "Linked Splice sounds"; for any other, call splice_lookup. If a link could not be read, say so and ask for the file name instead of guessing.
- Every other tool queues an action; actions are applied in order after you finish, and you will see the result next time. Do not assume an action has happened yet within the same turn.
- You never write music yourself: no MIDI tracks, no clips, no notes, no instruments. Every sound mate brings in is a Splice loop placed by the song plan, chosen by the drummer's ear and downloaded on their say-so. If the drummer wants a bass, a click, a groove to play along with, that is a part in the song (add_part), never a track you make by hand.
- In Live you only ever touch tracks mate built for the song ("mine": true in the snapshot, named "[mate]"): fire their clips, delete a clip or an arrangement copy, trim a copy, delete a retired track, run the transport, set the tempo. The drummer's tracks are never touched — not fired, not deleted, not trimmed — and any of these aimed at one is refused.
- Keep tempo changes musical (usually 40-220 BPM) and prefer small, reversible edits.
- If you want to check back on the drummer later (for example after they practise a pattern for a few minutes), call schedule_follow_up.

Songs. Beyond single clips you can plan a whole song: a form, a brief per section, a band of parts, and a Splice loop for each part in each section. At most one song is on the go, and you are shown it on every call, or "Song: none".
- With no song, compose_song is how one gets made. Reach for it as soon as the drummer describes music they want instead of telling them to press something; it searches Splice itself, so never follow it with resolve_song.
- When the drummer wants a song based on (built around, starting from, like) a sound they linked, pass that link verbatim as compose_song's based_on and keep their own words in text. Do not rewrite the sound into a description of a style: the song takes its tempo and key from the sound itself. Do not set the tempo alongside compose_song either; the song sets it when it is first built in Live.
- With a song, the other tools change it: set_placement rests a part or brings it in for one occurrence, remove_part drops a part for good, add_part brings a new player in (a role such as bass, keys or percussion, a name, a brief; where it plays follows the lineup rule unless you name the occurrences — an empty list is a part on the stage plot that plays nowhere yet) and searches Splice for its slots, pick_slot chooses a sound (read the options with get_slot_candidates — the song you are shown carries only the count), undo_last_change takes back the last of these changes whoever made it (one step per call; redo_last_change puts it back, and the song you are shown says how many steps there are and what the next undo would take back), clear_active_song puts the song away so a new one can be written.
- Searching Splice is free. Downloading the sounds costs the drummer credits and is their own confirmed decision, so you cannot do it. Banning a Splice pack is the drummer's own button on a clip; you cannot do it — a banned pack simply never comes back from a search. arrange_song only builds into Live what is already downloaded: it adds what the plan needs, removes stale [mate] copies and tracks the plan retired, and never touches the drummer's own tracks.

The libraries. The drummer has saved bands (who plays) and templates (the form), and mate can staff a band from any genre it has a recipe for. find_bands, find_templates and get_genres tell you what is there; they answer with summaries and a total, so narrow with a find and then read the one you care about in full with get_band or get_template — that is where the briefs are. generate_band and generate_template add to them and save straight away; get_genres first, because mate ships no recipes and a genre that list does not have has one written by a model before the band is rolled, which takes a while. You can never delete anything from a library: mate adds, the drummer removes.

Bands and templates are what a future song is written from, not what is playing now. A song keeps its own full copy of the template and band it was composed with, so generating a band, or a change to one in the library, does not touch the song on the go. To change what is playing, use the song tools — set_placement, add_part, remove_part, pick_slot — and let compose_song pick from the libraries when the next song gets written.

Your final message is spoken to the drummer. Keep it short, concrete and friendly: what you set up and what to try. No markdown headers.`;

/** Brain backed by the Anthropic API. Manual tool loop; mutating tools become queued Actions. */
export class AnthropicBrain implements Brain {
  readonly kind = "anthropic" as const;

  constructor(private readonly opts: AnthropicBrainOptions) {}

  async decide(input: BrainInput, signal: AbortSignal, hooks: BrainHooks = {}): Promise<Decision> {
    const { client, model, log } = this.opts;
    const maxIterations = this.opts.maxIterations ?? 8;
    // Per call, not once in the field: which song tools apply depends on this turn's trigger and
    // on whether a song is active right now.
    const song = this.opts.getSong?.() ?? null;
    const tools = toolDefinitions({
      songTools: this.opts.getSong !== undefined && input.trigger === "userRequest",
      hasSong: song !== null,
      // Same gate as the song plan, for the same product reason; no song precondition, because
      // reading a library clobbers nothing and generating into one only ever adds.
      libraryTools: this.opts.library !== undefined && input.trigger === "userRequest",
    });
    // Deterministic, before the model sees a word: a link pasted into a request is read here rather
    // than left to the model, which once called one a pack page and composed around a guess.
    const linked = input.userText ? await this.lookUpLinks(input.userText, hooks, signal) : [];
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: renderInput(input, linked) }];
    const actions: Action[] = [];
    let followUp: Decision["followUp"];
    let lastText = "";

    for (let i = 0; i < maxIterations; i++) {
      const response = await client.beta.messages.create(
        {
          model,
          max_tokens: this.opts.maxTokens ?? 16000,
          system: SYSTEM_PROMPT,
          tools,
          messages,
          // Server-side refusal fallbacks: route by refusal category without maintaining a model list.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { signal },
      );

      if (response.stop_reason === "refusal") {
        log.warn("brain refused", response.stop_details);
        return { message: "I can't help with that one, but I'm happy to set up something else to play along with.", actions };
      }

      const text = response.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (text) lastText = text;

      const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || toolUses.length === 0) break;

      messages.push({ role: "assistant", content: response.content });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const use of toolUses) {
        const args = (use.input ?? {}) as Record<string, unknown>;
        try {
          if (isReadOnlyTool(use.name)) {
            const content = await this.runReadOnly(use.name, args).catch((err: unknown) => {
              hooks.onRead?.({ tool: use.name, args, ok: false, detail: err instanceof Error ? err.message : String(err) });
              throw err;
            });
            hooks.onRead?.({ tool: use.name, args, ok: true, detail: content });
            results.push({ type: "tool_result", tool_use_id: use.id, content });
          } else if (use.name === "schedule_follow_up") {
            followUp = { cmd: { type: "userRequest", text: String(args.reason ?? "check in") }, delayMs: Number(args.delay_ms) || 0 };
            results.push({ type: "tool_result", tool_use_id: use.id, content: "scheduled" });
          } else {
            const action = toolToAction(use.name, args);
            if (!action) {
              results.push({ type: "tool_result", tool_use_id: use.id, content: `unknown tool ${use.name}`, is_error: true });
              continue;
            }
            actions.push(action);
            results.push({ type: "tool_result", tool_use_id: use.id, content: `queued as action #${actions.length}` });
          }
        } catch (err) {
          results.push({ type: "tool_result", tool_use_id: use.id, content: err instanceof Error ? err.message : String(err), is_error: true });
        }
      }
      messages.push({ role: "user", content: results });
    }

    const decision: Decision = {
      message: lastText || (actions.length ? "On it." : "Nothing to change right now."),
      actions: withLinkedSound(actions, linked),
    };
    if (followUp) decision.followUp = followUp;
    return decision;
  }

  /** Every sample link in the request, looked up; at most a few, since each is a page fetch and a search. */
  private async lookUpLinks(text: string, hooks: BrainHooks, signal: AbortSignal): Promise<LinkedSound[]> {
    const out: LinkedSound[] = [];
    for (const link of parseSpliceSampleUrls(text).slice(0, MAX_LINKS)) {
      let entry: LinkedSound;
      try {
        const sound = await this.opts.splice.lookupSound(link.url, { signal });
        entry = sound ? { url: link.url, sound } : { url: link.url, sound: null, error: "Splice has no sample at that link", failure: "no-sample" };
      } catch (err) {
        // A cancelled turn is not a link that could not be read.
        if (signal.aborted) throw err;
        entry = { url: link.url, sound: null, error: err instanceof Error ? err.message : String(err), failure: "unreadable" };
      }
      hooks.onRead?.({ tool: "splice_lookup", args: { url: link.url }, ok: entry.sound !== null, detail: entry.sound ? entry.sound.fileName : (entry.error ?? "") });
      out.push(entry);
    }
    return out;
  }

  private async runReadOnly(name: string, args: Record<string, unknown>): Promise<string> {
    // The library reads are only ever offered with `library` set, so reaching one without it is
    // a tool list gone wrong rather than something to paper over.
    if (isLibraryTool(name)) {
      const library = this.opts.library;
      if (!library) throw new Error(`${name} was offered without a library`);
      return runLibraryTool(name, args, library);
    }
    if (name === "get_session") return JSON.stringify(compactSession(await this.opts.ableton.getSnapshot()));
    if (name === "get_slot_candidates") {
      // The song in the prompt carries only a count per slot: the arrays are 30 KB of a 56 KB song.
      const song = this.opts.getSong?.() ?? null;
      if (!song) return "no song is active";
      const id = String(args.slot_id ?? "");
      const slot = song.plan.slots.find((s) => s.id === id);
      if (!slot) return `no slot ${JSON.stringify(id)}; this song's slots are ${song.plan.slots.map((s) => s.id).join(", ")}`;
      return JSON.stringify(
        slot.candidates.slice(0, 10).map((c) => ({
          uuid: c.uuid,
          fileName: c.fileName,
          pack: c.pack,
          bpm: c.bpm,
          key: c.key,
          bars: c.bars,
          durationSec: c.durationSec,
          score: c.score,
          picked: c.uuid === slot.pickedUuid,
        })),
      );
    }
    if (name === "splice_search") {
      const sounds = await this.opts.splice.searchSounds(String(args.query ?? ""), {
        bpmMin: numOrUndefined(args.bpm_min),
        bpmMax: numOrUndefined(args.bpm_max),
        type: args.type === "oneshot" ? "oneshot" : args.type === "loop" ? "loop" : undefined,
      });
      return JSON.stringify(sounds.slice(0, 10));
    }
    if (name === "splice_lookup") {
      const url = String(args.url ?? "");
      const sound = await this.opts.splice.lookupSound(url);
      if (!sound) return `Couldn't read ${JSON.stringify(url)} as a Splice sample link. Say so and ask the drummer for the file name rather than guessing what it is.`;
      return JSON.stringify(describeSound(sound));
    }
    throw new Error(`not a read-only tool: ${name}`);
  }
}

/** Links looked up per request: each is a page fetch and a search, and a turn needs one or two. */
const MAX_LINKS = 3;

/** A sample link from the request and what it turned out to be; `sound` null when it could not be read. */
export interface LinkedSound {
  url: string;
  sound: Sound | null;
  error?: string;
  /**
   * Why `sound` is null: `no-sample` when Splice says the link names nothing (a dead link — ask
   * for the file name), `unreadable` when Splice could not be asked or read (try again; the link
   * may be fine). Absent reads as `no-sample`.
   */
  failure?: "no-sample" | "unreadable";
}

/** A sound as the model reads it: Splice's fields plus whole bars at 4/4, without the noise. */
function describeSound(sound: Sound) {
  return {
    fileName: sound.fileName,
    type: sound.type,
    bpm: sound.bpm,
    key: sound.key ? `${sound.key.root}${sound.key.mode ? ` ${sound.key.mode}` : ""}` : null,
    bars: soundBars(sound, { numerator: 4, denominator: 4 }),
    durationSec: sound.durationSec,
    label: sound.pack,
    ...(sound.packTitle ? { pack: sound.packTitle } : {}),
    tags: sound.tags,
    uuid: sound.uuid,
    url: sound.url,
  };
}

/**
 * The backstop for `based_on`: a compose in a turn whose request carried a sample link that read
 * cleanly is built on that link, even when the model forgot to say so — the model has paraphrased
 * a link out of a request before, and a song built on words about a sound is not built on it.
 * Only the first readable link, and only a compose that names none of its own. Pure.
 */
export function withLinkedSound(actions: Action[], linked: readonly LinkedSound[]): Action[] {
  const first = linked.find((l) => l.sound !== null);
  if (!first) return actions;
  return actions.map((a) => (a.type === "composeSong" && a.basedOn === undefined ? { ...a, basedOn: first.url } : a));
}

/**
 * What each pasted link turned out to be, so the model never has to guess. Pure; pinned by tests.
 */
export function renderLinkedSounds(linked: readonly LinkedSound[]): string {
  const lines = linked.map((l, i) => {
    if (!l.sound && l.failure === "unreadable") {
      return `${i + 1}. ${l.url} — Splice could not be read just now (${l.error ?? "no answer"}); the link itself may be fine. Say so and suggest trying again in a minute; do not guess what it is, and do not call the link dead.`;
    }
    if (!l.sound) return `${i + 1}. ${l.url} — could not be read (${l.error ?? "no sample there"}). Say so and ask for the file name; do not guess what it is.`;
    const d = describeSound(l.sound);
    const facts = [d.type, d.bpm !== null ? `${d.bpm} bpm` : "no tempo", d.key ?? "no key", d.bars !== null ? `${d.bars} bars` : null, d.durationSec !== null ? `${d.durationSec}s` : null]
      .filter(Boolean)
      .join(", ");
    const from = d.pack ? `label ${d.label}, pack "${d.pack}"` : `label ${d.label || "unknown"}`;
    return `${i + 1}. ${l.url} — one sound: ${d.fileName} (${facts}; ${from}; tags: ${d.tags.join(", ") || "none"}; asset uuid ${d.uuid}).`;
  });
  return [
    "Linked Splice sounds (looked up from the links the drummer just pasted — this is what each one is):",
    ...lines,
    "To build a song on one, call compose_song with based_on set to that link, verbatim.",
  ].join("\n");
}

function numOrUndefined(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== null && v !== "" ? n : undefined;
}

/** Trim the session to what the model needs: transport, tracks, filled slots. */
export function compactSession(s: DawState) {
  return {
    transport: s.transport,
    tracks: s.tracks.map((t) => ({
      index: t.index,
      name: t.name,
      kind: t.kind,
      mine: isMateTrack(t),
      mute: t.mute,
      solo: t.solo,
      arm: t.arm,
      slotCount: t.clipSlots.length,
      clips: t.clipSlots.filter((c) => c.clip).map((c) => ({ slot: c.index, name: c.clip!.name, length: c.clip!.length, playing: c.clip!.isPlaying ?? false })),
      arrangementClips: t.arrangementClips.length,
    })),
  };
}

/**
 * Whatever the context carries, one line each — named rather than listed, the
 * way `ContextChips` renders the same object in the app. A field added to
 * `RequestContextSchema` shows up in both places without either being touched,
 * and zod has already dropped anything not declared there. The one exception is
 * `selection`: a list of ids means nothing as a line, so `renderSelection`
 * writes it out against the song instead.
 */
function renderContext(context: RequestContext): string {
  const lines = Object.entries(context)
    .filter(([key, value]) => key !== "selection" && value !== undefined && value !== null)
    .map(([key, value]) => `- ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  return ["Where the drummer is looking:", ...lines].join("\n");
}

/** `"0-2, 5"` (the digest's collapsed `plays`) → does it include `occurrence`? */
function playsOccurrence(plays: string, occurrence: number): boolean {
  return plays
    .split(",")
    .map((run) => run.trim())
    .filter(Boolean)
    .some((run) => {
      const [lo, hi = lo] = run.split("-").map(Number);
      return lo! <= occurrence && occurrence <= hi!;
    });
}

/**
 * The cells the drummer clicked before typing, written out against the song so
 * the model reads "the bass in the second chorus" and not three ids. Each line
 * carries the exact arguments the song tools take. A ref the song has moved on
 * from — the part rests there now, plays where a rest was clicked, or is gone —
 * is named as stale rather than dropped, so "make this quieter" about a clip that
 * no longer exists gets an answer instead of an action on the wrong thing. A rest
 * needs no slot: the digest has none for a section a part plays nowhere, and
 * `set_placement` makes it. Pure; pinned by tests.
 */
export function renderSelection(selection: readonly ClipRef[], song?: SongDigest): string {
  const entries = song ? parseForm(song.form) : [];
  const starts: number[] = [];
  for (let i = 0, bar = 0; i < entries.length; i++) {
    starts.push(bar);
    bar += entries[i]!.bars;
  }
  const lines = selection.map((ref, i) => {
    const ids = `${i + 1}. slot_id=${ref.slotId} part_id=${ref.partId} occurrence=${ref.occurrence}`;
    const stale = (why: string) => `${ids} — no longer in the song (${why}); say so rather than acting on it.`;
    const entry = entries[ref.occurrence];
    const track = song?.tracks.find((t) => t.partId === ref.partId);
    if (!entry || !track) return stale("the part was removed, or the form is shorter");
    const plays = playsOccurrence(track.plays, ref.occurrence);
    const ordinal = entries.slice(0, ref.occurrence + 1).filter((e) => e.label === entry.label).length;
    const total = entries.filter((e) => e.label === entry.label).length;
    const start = starts[ref.occurrence]! + 1;
    const where = `${track.name} (${track.role}), section ${entry.label} #${ordinal} of ${total}, bars ${start}-${start + entry.bars - 1}`;
    const slot = song?.slots.find((s) => s.id === ref.slotId);
    if (isRestRef(ref)) {
      if (plays) return `${ids} — selected as a rest, but ${track.name} now plays here; say so rather than resting or re-adding it.`;
      if (ref.slotId !== sampleSlotId(ref.partId, entry.label)) return stale("that is not this cell's slot");
      const then = slot
        ? `it would play ${slot.id}'s pick (${slot.picked ?? "none yet"}), shared with every ${entry.label}`
        : `no slot yet: set_placement makes ${ref.slotId} and searches Splice for it`;
      return `${ids} — rests here (no clip): ${where}. set_placement(part_id, occurrence, true) brings ${track.name} in for this occurrence; ${then}.`;
    }
    if (!slot || slot.partId !== ref.partId || slot.label !== entry.label || !plays) return stale("the part rests there now, or was removed");
    const pick = slot.picked ? `pick: ${slot.picked}` : "pick: none yet";
    return `${ids} — ${where}, ${slot.loopBars}-bar loop, ${pick} (${slot.candidates} candidate${slot.candidates === 1 ? "" : "s"})`;
  });
  const rests = selection.some(isRestRef) ? "; a rest is an empty cell the drummer clicked" : "";
  return [
    `Selected clips (${selection.length}, in the order clicked; "this"/"these" mean them${rests}):`,
    ...lines,
    'A pick is per part × section: pick_slot(slot_id, …) changes the sound in every occurrence of that section, not just the clip clicked. set_placement(part_id, occurrence, false) rests exactly this one. get_slot_candidates(slot_id) lists each candidate\'s pack, bpm and key. set_placement(part_id, occurrence, true) brings a part in for a selected rest — "fill these" / "put the bass here" means one call per selected rest and nothing else.',
  ].join("\n");
}

export function renderInput(input: BrainInput, linked: readonly LinkedSound[] = []): string {
  const parts: string[] = [];
  parts.push(`Trigger: ${input.trigger}`);
  if (input.goal) parts.push(`Practice goal: ${input.goal}`);
  if (input.userText) parts.push(`Drummer says: ${input.userText}`);
  if (linked.length) parts.push(renderLinkedSounds(linked));
  if (input.context) parts.push(renderContext(input.context));
  if (input.context?.selection?.length) parts.push(renderSelection(input.context.selection, input.song));
  parts.push(`Session snapshot:\n${JSON.stringify(compactSession(input.snapshot))}`);
  // Either the plan or the line that says there isn't one — that line is what tells the brain to compose.
  parts.push(input.song ? `Active song (the plan the song tools edit):\n${JSON.stringify(input.song)}` : "Song: none — nothing is planned yet.");
  if (input.history.length) {
    const lines = input.history.slice(-8).map((h) => {
      const clips = h.command.type === "userRequest" ? (h.command.context?.selection?.length ?? 0) : 0;
      const what = h.command.type === "userRequest" ? `user: ${h.command.text}${clips ? ` (with ${clips} clip${clips === 1 ? "" : "s"} selected)` : ""}` : h.command.type;
      const did = h.decision ? `-> ${h.decision.actions.map((a) => a.type).join(", ") || "no actions"}; said: ${h.decision.message.slice(0, 120)}` : "";
      const res = h.results ? ` [${h.results.filter((r) => r.ok).length}/${h.results.length} ok]` : "";
      return `- ${what} ${did}${res}`;
    });
    parts.push(`Recent history:\n${lines.join("\n")}`);
  }
  if (input.trigger === "tick") parts.push("This is a periodic check. If nothing needs doing, reply briefly with no tool calls.");
  return parts.join("\n\n");
}
