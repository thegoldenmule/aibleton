import type { Section } from "@aibleton/protocol";

/** What a form is written for. */
export interface TemplateRequest {
  /**
   * The genre as it will be filed (`metadata.genre`), e.g. "neo soul" — or null for a form written
   * only to hold a loop (a linked sound with no genre tags), filed under no genre.
   */
  genre: string | null;
  /** The tempo the song is pinned to (a linked sound's), or null to let the writer choose one for the genre. */
  bpm: number | null;
  /**
   * The loop every section has to hold whole (a linked sound's length, in bars), or null. Every
   * occurrence is a multiple of it, so the sound is never cut off at a section boundary.
   */
  loopBars: number | null;
  /** The drummer's words, for flavour. The form is filed under the genre, not the request. */
  text: string;
}

/** The form a writer produces; `writeTemplate` adds the id, the name it lacks, the genre and `createdAt`. */
export interface TemplateDraft {
  name: string | null;
  /** A canonical form string, every occurrence already fitted to the request's `loopBars`. */
  form: string;
  /** One per letter in the form, filed under its own label. */
  sections: Record<string, Section>;
  bpm: number | null;
}

/**
 * Writes a form for a genre no saved template fits. One structured call in the anthropic writer;
 * the scripted one is deterministic and offline, and is also what compose falls back on when the
 * model cannot be asked.
 */
export interface TemplateWriter {
  readonly kind: "anthropic" | "scripted";
  write(request: TemplateRequest, signal: AbortSignal): Promise<TemplateDraft>;
}
