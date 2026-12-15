import { Hono } from "hono";
import {
  GenerateTemplateRequestSchema,
  PutTemplateRequestSchema,
  type DeleteTemplateResponse,
  type Template,
  type TemplateListResponse,
  type TemplateResponse,
} from "@aibleton/protocol";
import { ModelRefusedError } from "../../core/anthropic.ts";
import { isValidTemplateId, type TemplateLibrary } from "../../core/templates.ts";
import { GenerateOptionsError, GeneratedInvalidError, generateTemplate } from "../../songwriting/library.ts";
import { ScriptedTemplateWriter } from "../../songwriting/template-writer/scripted.ts";
import type { TemplateWriter } from "../../songwriting/template-writer/types.ts";

export interface TemplateRouteDeps {
  /** The log-backed library. Reads come off its fold; a save that cannot reach the log rejects. */
  templates: TemplateLibrary;
  /** Injected so tests can drive createdAt and the default seed from a ManualClock. */
  now: () => number;
  /** Writes a form for a genre (the one compose uses). The scripted writer when not given. */
  writer?: TemplateWriter;
  /** Where a failed write is logged. */
  log?: { warn(message: string): void };
}

export function templateRoutes(deps: TemplateRouteDeps): Hono {
  const r = new Hono();
  const writer = deps.writer ?? new ScriptedTemplateWriter();

  r.get("/templates", async (c) => {
    const body: TemplateListResponse = { templates: await deps.templates.list() };
    return c.json(body);
  });

  r.get("/templates/:id", async (c) => {
    const id = c.req.param("id");
    if (!isValidTemplateId(id)) return c.json({ error: `invalid template id ${JSON.stringify(id)}` }, 400);
    const template = await deps.templates.get(id);
    if (!template) return c.json({ error: `no template ${id}` }, 404);
    const body: TemplateResponse = { template };
    return c.json(body);
  });

  r.post("/templates", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    const parsed = PutTemplateRequestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "invalid template", issues: parsed.error.issues }, 400);
    const { template } = parsed.data;
    if (!isValidTemplateId(template.id)) {
      return c.json({ error: `invalid template id ${JSON.stringify(template.id)}` }, 400);
    }
    const body: TemplateResponse = { template: await deps.templates.save(template) };
    return c.json(body);
  });

  r.delete("/templates/:id", async (c) => {
    const id = c.req.param("id");
    if (!isValidTemplateId(id)) return c.json({ error: `invalid template id ${JSON.stringify(id)}` }, 400);
    const body: DeleteTemplateResponse = { deleted: await deps.templates.delete(id) };
    return c.json(body);
  });

  /**
   * Generates a template and hands it back unsaved; POST /templates persists it. With a genre the
   * form is written for it by the model (`generateTemplate`), so it can be refused (422) or fail
   * to reach the model (502); without one it is laid out, instantly.
   */
  r.post("/templates/generate", async (c) => {
    let raw: unknown = {};
    if (c.req.header("content-type")?.includes("application/json")) {
      try {
        raw = await c.req.json();
      } catch {
        return c.json({ error: "invalid JSON body" }, 400);
      }
    }
    const parsed = GenerateTemplateRequestSchema.safeParse(raw ?? {});
    if (!parsed.success) return c.json({ error: "invalid options", issues: parsed.error.issues }, 400);

    let template: Template;
    try {
      template = await generateTemplate(parsed.data, { writer, now: deps.now, signal: c.req.raw.signal });
    } catch (err) {
      if (err instanceof GenerateOptionsError) return c.json({ error: err.message }, 400);
      if (err instanceof GeneratedInvalidError) return c.json({ error: err.message, issues: err.issues }, 500);
      if (err instanceof ModelRefusedError) return c.json({ error: err.message, category: err.category }, 422);
      if (parsed.data.genre !== undefined) {
        const message = err instanceof Error ? err.message : String(err);
        deps.log?.warn(`writing a ${parsed.data.genre} form failed: ${message}`);
        return c.json({ error: `couldn't write a ${parsed.data.genre} form: ${message}` }, 502);
      }
      throw err;
    }

    const body: TemplateResponse = { template };
    return c.json(body);
  });

  return r;
}
