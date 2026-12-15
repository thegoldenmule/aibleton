import { formLabels, genreKey, parseForm } from "@aibleton/protocol";
import { defaultSections, generateForm } from "../../core/generator.ts";
import { fitBars } from "./normalize.ts";
import type { TemplateDraft, TemplateRequest, TemplateWriter } from "./types.ts";

export type TemplateScript = (request: TemplateRequest, callIndex: number) => TemplateDraft | Promise<TemplateDraft>;

/** Starting intensities by section position: groove, lift, breakdown, then variations. */
const INTENSITY_BY_POSITION = [0.5, 0.85, 0.25] as const;

/**
 * Deterministic writer for tests, for running mate with no LLM, and for compose to fall back on
 * when the model cannot be asked: a rolled form whose every occurrence holds the request's loop,
 * with the genre worked into each section brief. Records every request and can be told to fail.
 */
export class ScriptedTemplateWriter implements TemplateWriter {
  readonly kind = "scripted" as const;
  readonly calls: TemplateRequest[] = [];
  private failNext: Error | null = null;

  constructor(private readonly script: TemplateScript | null = null) {}

  /** The next write() call rejects with this error. */
  rejectNext(error: Error = new Error("scripted template writer failure")): void {
    this.failNext = error;
  }

  async write(request: TemplateRequest, signal: AbortSignal): Promise<TemplateDraft> {
    const index = this.calls.length;
    this.calls.push(request);
    if (signal.aborted) throw new Error("aborted");
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = null;
      throw err;
    }
    if (this.script) return this.script(request, index);
    return genericForm(request);
  }
}

/**
 * The form the scripted writer answers with. Seeded off the genre, so the same genre always gets
 * the same shape; sections run 8 bars, or one loop when the loop is longer. Exported for tests.
 */
export function genericForm(request: TemplateRequest): TemplateDraft {
  const form = generateForm({ seed: seedOf(request.genre ?? ""), alphabet: 3, count: 7, bars: fitBars(8, request.loopBars) });
  const g = request.genre?.toLowerCase();
  const sections = defaultSections(formLabels(parseForm(form)));
  Object.values(sections).forEach((section, i) => {
    if (g) section.brief = `${g} ${section.brief}`;
    section.intensity = INTENSITY_BY_POSITION[i] ?? 0.6;
  });
  return { name: null, form, sections, bpm: request.bpm };
}

/** A stable 31-bit seed from a genre's key. */
function seedOf(genre: string): number {
  let h = 2166136261;
  for (const ch of genreKey(genre)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 1;
}
