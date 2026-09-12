import { resolve, sep } from "node:path";
import { SongSchema, dawStatus } from "@aibleton/protocol";
import type { AbletonCapabilities, ArrangeStep, DawStatus, DawState, Song } from "@aibleton/protocol";
import type { Logger } from "../log.ts";
import type { AbletonPort } from "../ports/ableton/types.ts";

/**
 * Reconciles the Live set with the song: one audio track per part, the
 * downloaded sample of every slot in the scene for its section, copies of it
 * along the arrangement — and, since the vendored ableton-mcp fork, the
 * removal of what the song no longer wants: stale copies, rested occurrences,
 * overrunning tails, a removed part's track. `dawStatus` (protocol) decides
 * the steps against a fresh snapshot; this module only runs them, then looks
 * again, until nothing is left. It touches only what carries `[mate]`, and
 * deletes a clip only when its file is one mate downloaded (`isMateFile`).
 */

export interface ArrangeDeps {
  ableton: AbletonPort;
  log: Logger;
  /** Checked before each step; an aborted request stops starting new ones. */
  signal: AbortSignal;
  /**
   * Called after a track is created for a part, with the name it got. Record it here; a song
   * returned replaces the local update, so the run carries on from what was actually saved.
   */
  onTrackCreated?: (partId: string, liveName: string) => Promise<Song | void>;
  /** Called after a retired track is deleted, by name. Same contract as `onTrackCreated`. */
  onTrackDeleted?: (liveName: string) => Promise<Song | void>;
  /** Called with every snapshot taken, so the app sees Live change round by round. */
  onSnapshot?: (session: DawState) => void;
  /**
   * Called before each step is run, with its position in this round's list. One step is one call
   * into Live, so this is the only honest measure of how far a build has got.
   */
  onStep?: (step: ArrangeStep, index: number, total: number) => void;
  /** Forwarded to the Ableton server's telemetry field on every call. */
  userPrompt?: string;
  /** Snapshot-and-step rounds before giving up; tracks, clips and placements each need one. */
  maxRounds?: number;
  /** What the connected Live can do; defaults to everything. Missing capabilities become notes, not failures. */
  can?: AbletonCapabilities;
  /**
   * Second guard on the two clip deletes, after the `[mate]` name: the clip's file must be one mate
   * downloaded. A delete whose file is elsewhere (or unreported) is refused and recorded as failed.
   */
  isMateFile?: (path: string) => boolean;
}

export interface ArrangeFailure {
  step: ArrangeStep;
  error: string;
}

export interface ArrangeOutcome {
  song: Song;
  /** Against the last snapshot taken: what is in Live now, and anything still missing. */
  status: DawStatus;
  applied: ArrangeStep[];
  failed: ArrangeFailure[];
}

const DEFAULT_ROUNDS = 4;

/** `isMateFile` for a downloads directory: the path, resolved, lies inside it. */
export function underDir(dir: string): (path: string) => boolean {
  const root = resolve(dir) + sep;
  return (path) => resolve(path).startsWith(root);
}

/** One line per step, for logs and the API. */
export function describeStep(step: ArrangeStep): string {
  switch (step.type) {
    case "setTempo":
      return `set tempo to ${step.bpm}`;
    case "createTrack":
      return `create track ${JSON.stringify(step.name)}`;
    case "importClip":
      return `import ${step.slotId} into track ${step.track} scene ${step.scene}`;
    case "replaceClip":
      return `replace ${step.slotId} in track ${step.track} scene ${step.scene}`;
    case "removeClip":
      return `remove ${JSON.stringify(step.name)} from track ${step.track} scene ${step.scene}`;
    case "deleteArrangementClip":
      return `delete copy ${JSON.stringify(step.name)} at beat ${step.atBeat} on track ${step.track}`;
    case "placeClip":
      return `place ${step.slotId} at beat ${step.atBeat}`;
    case "trimArrangementClip":
      return `trim ${step.slotId} at beat ${step.atBeat} to end at ${step.endBeat}`;
    case "createLocator":
      return `locator ${step.name} at beat ${step.atBeat}`;
    case "deleteTrack":
      return `delete track ${JSON.stringify(step.name)} (index ${step.track})`;
  }
}

export async function arrangeSong(song: Song, deps: ArrangeDeps): Promise<ArrangeOutcome> {
  const ctx = deps.userPrompt ? { userPrompt: deps.userPrompt } : undefined;
  let current = song;
  const applied: ArrangeStep[] = [];
  const failed: ArrangeFailure[] = [];
  const maxRounds = deps.maxRounds ?? DEFAULT_ROUNDS;

  const look = async (): Promise<DawStatus> => {
    const snapshot = await deps.ableton.getSnapshot(ctx);
    deps.onSnapshot?.(snapshot);
    return dawStatus(current, snapshot, deps.can ? { can: deps.can } : {});
  };

  const guardFile = (path: string | null, what: string): void => {
    if (!deps.isMateFile) return;
    if (path === null) throw new Error(`refused: ${what} reports no file, so it cannot be shown to be mate's`);
    if (!deps.isMateFile(path)) throw new Error(`refused: ${what} plays ${path}, which mate did not download`);
  };

  const run = async (step: ArrangeStep): Promise<void> => {
    const { ableton } = deps;
    switch (step.type) {
      case "setTempo":
        await ableton.setTempo(step.bpm, ctx);
        return;
      case "createTrack": {
        await ableton.createAudioTrack(step.name, ctx);
        const named = SongSchema.parse({
          ...current,
          plan: { ...current.plan, tracks: current.plan.tracks.map((t) => (t.partId === step.partId ? { ...t, liveName: step.name } : t)) },
        });
        current = (await deps.onTrackCreated?.(step.partId, step.name)) ?? named;
        return;
      }
      case "replaceClip":
        await ableton.deleteClip(step.track, step.scene, ctx);
      // falls through: the scene is empty now
      case "importClip": {
        await ableton.createAudioClip(step.track, step.scene, step.path, ctx);
        try {
          await ableton.setClipName(step.track, step.scene, step.name, ctx);
        } catch (err) {
          deps.log.warn(`could not name clip ${step.slotId}: ${message(err)}`);
        }
        return;
      }
      case "removeClip":
        guardFile(step.path, `clip ${JSON.stringify(step.name)}`);
        await ableton.deleteClip(step.track, step.scene, ctx);
        return;
      case "deleteArrangementClip":
        guardFile(step.path, `copy ${JSON.stringify(step.name)} at beat ${step.atBeat}`);
        await ableton.deleteArrangementClip(step.track, step.atBeat, step.name, ctx);
        return;
      case "placeClip":
        await ableton.duplicateToArrangement(step.track, step.scene, step.atBeat, ctx);
        return;
      case "trimArrangementClip":
        await ableton.trimArrangementClip(step.track, step.atBeat, step.endBeat, ctx);
        return;
      case "createLocator":
        await ableton.createLocator(step.name, step.atBeat, ctx);
        return;
      case "deleteTrack": {
        await ableton.deleteTrack(step.track, ctx);
        const forgotten = SongSchema.parse({
          ...current,
          plan: { ...current.plan, retiredTracks: current.plan.retiredTracks.filter((n) => n !== step.name) },
        });
        current = (await deps.onTrackDeleted?.(step.name)) ?? forgotten;
        return;
      }
    }
  };

  let status = await look();
  for (let round = 0; round < maxRounds && status.steps.length > 0 && failed.length === 0; round++) {
    for (const [index, step] of status.steps.entries()) {
      if (deps.signal.aborted) {
        deps.log.warn(`client gone; not starting more Live steps (${describeStep(step)} and later skipped)`);
        return { song: current, status: await look(), applied, failed };
      }
      try {
        deps.onStep?.(step, index, status.steps.length);
        await run(step);
        applied.push(step);
      } catch (err) {
        const error = message(err);
        deps.log.warn(`${describeStep(step)} failed: ${error}`);
        failed.push({ step, error });
      }
    }
    status = await look();
  }
  return { song: current, status, applied, failed };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
