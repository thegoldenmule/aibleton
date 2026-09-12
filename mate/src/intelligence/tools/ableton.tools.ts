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
 * The Live actions. Transport, tempo, firing a clip on a track mate built, and removing what mate
 * built — nothing that writes music. `create_midi_track`, `create_clip`, `add_notes` and
 * `load_drum_kit` were tools once; they are gone on purpose (a bass line the drummer wants is a
 * song part, `add_part`), and a test pins their absence. Every tool here that names a track is
 * refused on a track that is not mate's (`guardDecision`), so the descriptions say so once each.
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
    name: "delete_clip",
    description:
      "Clear a session clip slot on one of your own tracks (\"[mate]\"). The clip goes; the file on disk and the song plan stay, so the next arrange_song puts it back if the plan still wants it. A slot on any other track is refused.",
    input_schema: { type: "object", properties: { track: int, slot: int }, required: ["track", "slot"], additionalProperties: false },
    strict: true,
  },
  {
    name: "delete_arrangement_clip",
    description:
      "Delete the arrangement clip that starts at a beat (within 0.001) on one of your own tracks (\"[mate]\"). Arrangement clips have no id: the start beat from the snapshot's arrangementClips is the address. A clip on any other track is refused. Needs the fork's Remote Script in Live; without it nothing changes and you are told.",
    input_schema: { type: "object", properties: { track: int, at_beat: num }, required: ["track", "at_beat"], additionalProperties: false },
    strict: true,
  },
  {
    name: "trim_clip",
    description:
      "Move the end of the arrangement clip that starts at at_beat on one of your own tracks (\"[mate]\") to end_beat, shortening or lengthening the copy; the beat Live actually settled on comes back. A clip on any other track is refused. Needs the fork's Remote Script in Live; without it nothing changes and you are told.",
    input_schema: {
      type: "object",
      properties: { track: int, at_beat: num, end_beat: num },
      required: ["track", "at_beat", "end_beat"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "delete_track",
    description:
      "Delete one of your own tracks (\"[mate]\") from the Live set, with every clip on it. Live-side only: to drop a part from the song use remove_part, which retires the part's track so the next arrange_song deletes it — and a track a part of the song still plays on is refused here. Every later track's index drops by one, so make this the last Live action of the turn. Any other track is refused. Needs the fork's Remote Script in Live; without it nothing changes and you are told.",
    input_schema: { type: "object", properties: { track: int }, required: ["track"], additionalProperties: false },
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
    case "delete_clip":
      return { type: "deleteClip", track: n("track"), slot: n("slot") };
    case "delete_arrangement_clip":
      return { type: "deleteArrangementClip", track: n("track"), atBeat: n("at_beat") };
    case "trim_clip":
      return { type: "trimArrangementClip", track: n("track"), atBeat: n("at_beat"), endBeat: n("end_beat") };
    case "delete_track":
      return { type: "deleteTrack", track: n("track") };
    case "start_playback":
      return { type: "startPlayback" };
    case "stop_playback":
      return { type: "stopPlayback" };
    default:
      return null;
  }
}
