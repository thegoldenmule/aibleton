import type { DawState, RequestContext } from "@aibleton/protocol";
import type { Command, CommandBody, CommandType } from "../../core/commands.ts";
import type { SongDigest } from "../../songwriting/digest.ts";

/**
 * Something the brain wants done. The machine (never the brain) applies these to the ports.
 *
 * Nothing here writes music. Mate never makes a MIDI track, a clip, a note or loads an instrument:
 * every sound it brings in is a Splice loop placed by the song plan, so the Live actions are the
 * transport, the tempo, firing clips on tracks mate built and removing what it built — and a part
 * the drummer wants to play along with is `addPart`, never a track made by hand.
 */
export type Action =
  | { type: "setTempo"; bpm: number }
  | { type: "fireClip"; track: number; slot: number }
  /**
   * Removing in Live, always on a track mate built. `deleteClip` clears a session slot; the two
   * arrangement ones address a copy by its start beat, because Live gives arrangement clips no id;
   * `deleteTrack` is Live-side only — dropping a part from the song is `removePart`, which retires
   * the part's track so the next arrange deletes it. Every one carries a track index, which is what
   * lets `guardDecision` keep them all off the drummer's tracks. The three the stock server cannot
   * do are checked against `AbletonPort.capabilities()` when applied and answer with a sentence,
   * not a throw, when the fork's Remote Script is not installed.
   */
  | { type: "deleteClip"; track: number; slot: number }
  | { type: "deleteArrangementClip"; track: number; atBeat: number }
  | { type: "trimArrangementClip"; track: number; atBeat: number; endBeat: number }
  | { type: "deleteTrack"; track: number }
  | { type: "startPlayback" }
  | { type: "stopPlayback" }
  | { type: "splicePromptToStack"; prompt: string; bpm: number }
  /**
   * The song plan, applied through `SongService`. None of these carries a song id: the loop always
   * means the active song, and which one that is is read when the action is applied, not when the
   * brain decided on it — that is what lets a compose and an edit of it queue in the same turn.
   */
  /**
   * `basedOn` is a Splice sample link (or its hash) the song is to be built on, verbatim: the
   * service looks the sound up itself rather than trusting anything the model said about it.
   */
  | { type: "composeSong"; text: string; name?: string; basedOn?: string }
  | { type: "clearActiveSong" }
  | { type: "resolveSong" }
  | { type: "pickSlot"; slotId: string; soundUuid: string }
  | { type: "setPlacement"; partId: string; occurrence: number; plays: boolean }
  /**
   * A part in and a part out. `occurrences` absent means the lineup rule decides where it plays;
   * present, exactly those (an empty list is a part on the stage plot that plays nowhere yet).
   */
  | { type: "addPart"; role: string; name?: string; brief?: string; occurrences?: number[] }
  | { type: "removePart"; partId: string }
  | { type: "arrangeSong" }
  /**
   * The undo stack, one step per call, the same move as the app's ↶/↷ buttons. An empty stack
   * answers with a sentence rather than failing the set: "nothing to undo" is an answer.
   */
  | { type: "undoSong" }
  | { type: "redoSong" }
  /**
   * The libraries a future song is written from. Neither carries an id: the record is minted when
   * the action is applied, saved there and then, and named back in the result. Unlike the song
   * edits there is no active object to require — generating only ever adds.
   */
  | { type: "generateBand"; genre?: string; size?: number; name?: string }
  | {
      type: "generateTemplate";
      /** With a genre the form is written for it by the model; without one it is laid out. */
      genre?: string;
      name?: string;
      alphabet?: number;
      count?: number;
      home?: string;
      maxRun?: number;
      bars?: number;
      bpm?: number;
    };

export type ActionType = Action["type"];

export interface ActionResult {
  action: Action;
  ok: boolean;
  detail?: string;
}

export interface Decision {
  /** What the bandmate says back to the drummer. */
  message: string;
  actions: Action[];
  /** A command the loop should enqueue after acting, optionally delayed. */
  followUp?: { cmd: CommandBody; delayMs?: number };
}

export interface HistoryEntry {
  at: number;
  command: Command;
  decision?: Decision;
  results?: ActionResult[];
}

export interface BrainInput {
  snapshot: DawState;
  goal?: string;
  /** Text of the userRequest that triggered this decision, if any. */
  userText?: string;
  /** The view that request was typed in, when the client sent one. A hint, never a fact about the set. */
  context?: RequestContext;
  history: HistoryEntry[];
  trigger: CommandType;
  /** The active song plan, kept current by `songChanged`. Absent means no song is active. */
  song?: SongDigest;
}

/** A read-only tool call the brain made while deciding: what it looked at, for the journal. */
export interface ToolRead {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** The answer (or the error), as long as the brain got it; the journal trims it. */
  detail: string;
}

/**
 * Side channels out of a decision in flight. Reads are not actions and change nothing, so they
 * never ride the `Decision`; they are reported as they happen, which also keeps the trace of a turn
 * that failed halfway.
 */
export interface BrainHooks {
  onRead?(read: ToolRead): void;
}

export interface Brain {
  readonly kind: "anthropic" | "scripted";
  decide(input: BrainInput, signal: AbortSignal, hooks?: BrainHooks): Promise<Decision>;
}
