import type Anthropic from "@anthropic-ai/sdk";
import type { BrainMode } from "../../config.ts";
import type { Logger } from "../../log.ts";
import { AnthropicTemplateWriter } from "./anthropic.ts";
import { ScriptedTemplateWriter } from "./scripted.ts";
import type { TemplateWriter } from "./types.ts";

export type { TemplateDraft, TemplateRequest, TemplateWriter } from "./types.ts";
export { ScriptedTemplateWriter, genericForm } from "./scripted.ts";
export { AnthropicTemplateWriter } from "./anthropic.ts";

export interface CreateTemplateWriterOptions {
  /** Shared client, or null when no credentials resolved (see core/anthropic.ts). */
  client: Anthropic | null;
  /** Why `client` is null, for the fallback log line. */
  clientError?: string;
  model: string;
  log: Logger;
}

export interface TemplateWriterResult {
  writer: TemplateWriter;
  live: boolean;
  fallbackReason?: string;
}

/** Mirrors `createRecipeWriter`: same MATE_BRAIN mode, same client. */
export function createTemplateWriter(mode: BrainMode, opts: CreateTemplateWriterOptions): TemplateWriterResult {
  if (mode === "scripted") return { writer: new ScriptedTemplateWriter(), live: false };
  if (opts.client) {
    return { writer: new AnthropicTemplateWriter({ client: opts.client, model: opts.model, log: opts.log }), live: true };
  }
  const reason = opts.clientError ?? "no Anthropic client";
  if (mode === "anthropic") throw new Error(`MATE_BRAIN=anthropic but the client could not be created: ${reason}`);
  opts.log.warn(`template writer: falling back to scripted (${reason})`);
  return { writer: new ScriptedTemplateWriter(), live: false, fallbackReason: reason };
}
