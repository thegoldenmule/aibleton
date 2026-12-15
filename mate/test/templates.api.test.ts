import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TemplateListResponseSchema,
  TemplateResponseSchema,
  type MateEvent,
  type Template,
  type TemplateLogEntry,
} from "@aibleton/protocol";
import { createApp } from "../src/api/server.ts";
import { EventBus } from "../src/core/events.ts";
import { StateStore } from "../src/core/state.ts";
import { ScriptedRecipeWriter } from "../src/songwriting/recipe-writer/index.ts";
import { ManualClock } from "../src/core/clock.ts";
import { templateName } from "../src/core/naming.ts";
import { loadConfig } from "../src/config.ts";
import { silentLogger } from "../src/log.ts";
import type { Intelligence } from "../src/intelligence/types.ts";
import { logPathFor, recipeBook, templateLibrary } from "./helpers/library.ts";
import { songServiceHarness } from "./helpers/song-service.ts";

const idleIntelligence: Intelligence = {
  start() {},
  async stop() {},
  submit: () => "noop",
  post() {},
  phase: () => "idle",
  async settle() {},
};

let dir: string;

function build(now = 1_000) {
  const clock = new ManualClock(now);
  const events = new EventBus<MateEvent>();
  // One harness, and its stores handed straight to the app: two libraries over
  // one log keep separate folds and diverge on the first write.
  const harness = songServiceHarness({ dir });
  const app = createApp({
    store: new StateStore(events),
    templates: harness.templates,
    bands: harness.bands,
    songs: harness.service,
    recipes: recipeBook(dir, { now: () => clock.now() }),
    bans: harness.bans,
    intelligence: idleIntelligence,
    config: loadConfig({}),
    log: silentLogger,
    startedAt: 0,
    now: () => clock.now(),
  });
  return { app, clock, templates: harness.templates };
}

function template(over: Partial<Template> = {}): Template {
  return {
    id: "jam-1",
    name: "Jam",
    form: "a8 b8 a8 b8",
    sections: { a: { label: "a", brief: "groove" }, b: { label: "b", brief: "lift" } },
    createdAt: 10,
    ...over,
  };
}

async function post(app: ReturnType<typeof build>["app"], path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mate-templates-api-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("templates api", () => {
  test("GET /templates is empty to start", async () => {
    const { app } = build();
    const res = await app.request("/templates");
    expect(res.status).toBe(200);
    const body = TemplateListResponseSchema.parse(await res.json());
    expect(body.templates).toEqual([]);
  });

  test("POST /templates then GET /templates/:id round-trips", async () => {
    const { app } = build();
    const saved = await post(app, "/templates", { template: template() });
    expect(saved.status).toBe(200);
    expect(TemplateResponseSchema.parse(await saved.json()).template).toEqual(template());

    const got = await app.request("/templates/jam-1");
    expect(got.status).toBe(200);
    expect(TemplateResponseSchema.parse(await got.json()).template).toEqual(template());
  });

  test("GET /templates lists saved templates newest first", async () => {
    const { app } = build();
    await post(app, "/templates", { template: template({ id: "old", createdAt: 1 }) });
    await post(app, "/templates", { template: template({ id: "new", createdAt: 99 }) });
    const body = TemplateListResponseSchema.parse(await (await app.request("/templates")).json());
    expect(body.templates.map((t) => t.id)).toEqual(["new", "old"]);
  });

  test("GET /templates/:id is 404 when missing", async () => {
    const { app } = build();
    expect((await app.request("/templates/nope")).status).toBe(404);
  });

  test("DELETE /templates/:id reports whether it removed anything", async () => {
    const { app } = build();
    await post(app, "/templates", { template: template() });
    expect(await (await app.request("/templates/jam-1", { method: "DELETE" })).json()).toEqual({ deleted: true });
    expect(await (await app.request("/templates/jam-1", { method: "DELETE" })).json()).toEqual({ deleted: false });
  });

  test("POST /templates lands in the log, and a fresh library over it replays the save", async () => {
    const { app, templates } = build();
    expect((await post(app, "/templates", { template: template() })).status).toBe(200);
    await templates.close();

    const path = logPathFor(join(dir, "templates"), "templates");
    const lines = (await Bun.file(path).text()).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!) as TemplateLogEntry).toMatchObject({
      seq: 1,
      event: { type: "template.saved", template: { id: "jam-1", form: "a8 b8 a8 b8" } },
    });

    const replayed = templateLibrary(join(dir, "templates"), { path });
    expect((await replayed.list()).map((t) => t.id)).toEqual(["jam-1"]);
    await replayed.close();
  });

  test("POST /templates rejects a form using an undefined section", async () => {
    const { app } = build();
    const res = await post(app, "/templates", { template: template({ form: "a8 b8 c8" }) });
    expect(res.status).toBe(400);
  });

  test("POST /templates rejects a traversal id", async () => {
    const { app } = build();
    const res = await post(app, "/templates", { template: template({ id: "../evil" }) });
    expect(res.status).toBe(400);
  });

  test("GET /templates/:id rejects a traversal id", async () => {
    const { app } = build();
    expect((await app.request("/templates/..%2Fevil")).status).toBe(400);
  });

  test("POST /templates/generate returns an unsaved, valid template", async () => {
    const { app } = build();
    const res = await post(app, "/templates/generate", { seed: 7, alphabet: 3, count: 9 });
    expect(res.status).toBe(200);
    const { template: made } = TemplateResponseSchema.parse(await res.json());
    expect(made.form.split(" ")).toHaveLength(9);
    expect(Object.keys(made.sections).sort()).toEqual(["a", "b", "c"]);
    expect(made.createdAt).toBe(1_000);

    const list = TemplateListResponseSchema.parse(await (await app.request("/templates")).json());
    expect(list.templates).toEqual([]);
  });

  test("POST /templates/generate with a genre writes the form for it, filed under it, holding the loop it is given", async () => {
    const { app } = build();
    const res = await post(app, "/templates/generate", { genre: "bossa nova", bars: 8, bpm: 130, name: "Brushes" });
    expect(res.status).toBe(200);
    const { template: made } = TemplateResponseSchema.parse(await res.json());
    expect(made.metadata?.genre).toBe("bossa nova");
    expect(made.name).toBe("Brushes");
    expect(made.bpm).toBe(130);
    expect(made.form.split(" ").every((entry) => Number(entry.slice(1)) % 8 === 0)).toBe(true);
    // Unsaved, like a laid one: the drummer confirms the draft.
    const list = TemplateListResponseSchema.parse(await (await app.request("/templates")).json());
    expect(list.templates).toEqual([]);
  });

  test("POST /templates/generate is deterministic for a seed", async () => {
    const { app } = build();
    const one = TemplateResponseSchema.parse(await (await post(app, "/templates/generate", { seed: 42 })).json());
    const two = TemplateResponseSchema.parse(await (await post(app, "/templates/generate", { seed: 42 })).json());
    expect(one.template.form).toBe(two.template.form);
  });

  test("POST /templates/generate accepts an empty body and defaults the seed from the clock", async () => {
    const { app } = build(555);
    const res = await post(app, "/templates/generate", {});
    expect(res.status).toBe(200);
    const { template: made } = TemplateResponseSchema.parse(await res.json());
    // The clock is the seed, and the seed is a field — never the name.
    expect(made.seed).toBe(555);
    expect(made.name).toBe(templateName(555));
    expect(made.name).not.toMatch(/\d/);
  });

  test("POST /templates/generate rejects bad options", async () => {
    const { app } = build();
    expect((await post(app, "/templates/generate", { alphabet: 99 })).status).toBe(400);
  });

  test("POST /templates/generate rejects a body that is not JSON", async () => {
    const { app } = build();
    const res = await app.request("/templates/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{nope",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid JSON body");
  });

  test("a generated template can be saved straight back", async () => {
    const { app } = build();
    const { template: made } = TemplateResponseSchema.parse(
      await (await post(app, "/templates/generate", { seed: 3 })).json(),
    );
    expect((await post(app, "/templates", { template: made })).status).toBe(200);
    const list = TemplateListResponseSchema.parse(await (await app.request("/templates")).json());
    expect(list.templates.map((t) => t.id)).toEqual([made.id]);
  });
});
