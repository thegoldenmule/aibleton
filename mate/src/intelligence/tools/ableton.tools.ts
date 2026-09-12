import type Anthropic from "@anthropic-ai/sdk";
import type { Action } from "../brain/types.ts";

type Tool = Anthropic.Beta.BetaTool;

const int = { type: "integer" as const };
const num = { type: "number" as const };

export const ABLETON_READ_TOOLS: Tool[] = [
  {
    name: "get_session",
    description:
      "Return the current Ableton session: transport (tempo, time signature, playing) and every track with its clip slots. Tracks with mine: true are yours to change; the rest belong to the drummer.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
];

/**
 * The Live actions. Transport, tempo and firing a clip on a track mate built — nothing that
 * writes music. `create_midi_track`, `create_clip`, `add_notes` and `load_drum_kit` were tools
 * once; they are gone on purpose (a bass line the drummer wants is a song part, `add_part`), and
 * a test pins their absence.
 */
export const ABLETON_ACTION_TOOLS: Tool[] = [
  {
    name: "set_tempo",
    description: "Set the session tempo in BPM.",
    input_schema: { type: "object", properties: { bpm: num }, required: ["bpm"], additionalProperties: false },
    strict: true,
  },
  {
    name: "fire_clip",
    description:
      "Launch the clip in a session slot of one of your own tracks (\"mine\": true in the snapshot, named \"[mate]\") — the ones arrange_song built for the song. A slot on any other track is refused.",
    input_schema: { type: "object", properties: { track: int, slot: int }, required: ["track", "slot"], additionalProperties: false },
    strict: true,
  },
  {
    name: "start_playback",
    description: "Start the Ableton transport.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: "stop_playback",
    description: "Stop the Ableton transport.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
];

export function abletonToolToAction(name: string, input: Record<string, unknown>): Action | null {
  const n = (k: string) => Number(input[k]);
  switch (name) {
    case "set_tempo":
      return { type: "setTempo", bpm: n("bpm") };
    case "fire_clip":
      return { type: "fireClip", track: n("track"), slot: n("slot") };
    case "start_playback":
      return { type: "startPlayback" };
    case "stop_playback":
      return { type: "stopPlayback" };
    default:
      return null;
  }
}
