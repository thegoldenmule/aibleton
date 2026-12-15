import type Anthropic from "@anthropic-ai/sdk";
import { structuredCall } from "../../core/anthropic.ts";
import type { Logger } from "../../log.ts";
import { normalizeTemplate } from "./normalize.ts";
import { TEMPLATE_SYSTEM_PROMPT, renderTemplatePrompt } from "./prompt.ts";
import { TEMPLATE_JSON_SCHEMA } from "./schema.ts";
import type { TemplateDraft, TemplateRequest, TemplateWriter } from "./types.ts";

export interface AnthropicTemplateWriterOptions {
  client: Anthropic;
  model: string;
  log: Logger;
  maxTokens?: number;
}

/** One structured-output call per genre; compose saves what comes back. */
export class AnthropicTemplateWriter implements TemplateWriter {
  readonly kind = "anthropic" as const;

  constructor(private readonly opts: AnthropicTemplateWriterOptions) {}

  async write(request: TemplateRequest, signal: AbortSignal): Promise<TemplateDraft> {
    const { raw, usage } = await structuredCall({
      client: this.opts.client,
      model: this.opts.model,
      log: this.opts.log,
      system: TEMPLATE_SYSTEM_PROMPT,
      user: renderTemplatePrompt(request),
      schema: TEMPLATE_JSON_SCHEMA,
      what: `write a ${request.genre} form`,
      signal,
      ...(this.opts.maxTokens !== undefined ? { maxTokens: this.opts.maxTokens } : {}),
    });
    const draft = normalizeTemplate(raw, request);
    this.opts.log.info(`form for ${request.genre}: ${draft.form}`, { usage });
    return draft;
  }
}
