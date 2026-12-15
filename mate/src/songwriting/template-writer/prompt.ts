import { MAX_BPM, MIN_BPM } from "@aibleton/protocol";
import { MAX_OCCURRENCES, MAX_SECTION_BARS, MAX_TOTAL_BARS, SECTION_LETTERS } from "./normalize.ts";
import type { TemplateRequest } from "./types.ts";

/** The system prompt for writing a form. Frozen text, first in the request. */
export const TEMPLATE_SYSTEM_PROMPT = `You write song forms for a drummer's practice tool. The tool builds a practice track from Splice loops in Ableton Live: each section of the form is one scene, each band part plays one loop per section, and the drummer plays live drums over the top. A form is saved and reused for every later song in its genre, so write the shape that genre's songs typically have, not one particular song.

What a form contains, as JSON matching the schema you were given:
- name: two or three words, evocative, no genre name in it.
- bpm: the tempo the form is written for, between ${MIN_BPM} and ${MAX_BPM}. When you are given a tempo, use it.
- form: the occurrences in playing order, each a section letter (${SECTION_LETTERS.join(", ")}) and its length in bars. Use 3 to 5 letters and 5 to ${MAX_OCCURRENCES} occurrences, at most ${MAX_TOTAL_BARS} bars in all and ${MAX_SECTION_BARS} per occurrence. Letters repeat: a verse that comes back is the same letter. Introduce letters in order (a first, then b, ...).
- sections: one entry per letter you used. brief is what that section does in this genre, in words a sample library tags (groove, hook, breakdown, vamp, solo space, horn stabs, filtered, sparse, full band). intensity runs from 0 (sparsest) to 1 (fullest) and decides who plays: give the song an arc, with a thinner start, a lift, room to breathe and a peak.

Rules:
- When you are told the loop length every section must hold, every occurrence's bars must be a whole multiple of it.
- Leave space for a drummer to play: a breakdown or a vamp is worth more than another chorus.
- Return only the JSON object.`;

/** Render the user turn: the genre, the constraints and the drummer's words, plainly. */
export function renderTemplatePrompt(request: TemplateRequest): string {
  const lines = [request.genre !== null ? `Genre: ${JSON.stringify(request.genre)}` : "Genre: none named. Write a general-purpose groove form that fits what the drummer asked for."];
  lines.push(request.bpm !== null ? `Tempo: ${request.bpm} bpm` : "Tempo: choose what this genre is usually played at.");
  if (request.loopBars !== null) {
    lines.push(`Every section must hold a ${request.loopBars}-bar loop whole: each occurrence is a multiple of ${request.loopBars} bars.`);
  }
  lines.push(`The drummer asked for: ${JSON.stringify(request.text)}`);
  lines.push("");
  lines.push("Write the form.");
  return lines.join("\n");
}
