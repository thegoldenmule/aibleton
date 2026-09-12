import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BanListResponseSchema,
  BanResponseSchema,
  DeleteBanResponseSchema,
  SongResponseSchema,
  banId,
  isBannedPack,
  type BanLogEntry,
  type MateEvent,
} from "@aibleton/protocol";
import { createApp } from "../src/api/server.ts";
import { EventBus } from "../src/core/events.ts";
import { StateStore } from "../src/core/state.ts";
import { ManualClock } from "../src/core/clock.ts";
import { loadConfig } from "../src/config.ts";
import { silentLogger } from "../src/log.ts";
import type { Intelligence } from "../src/intelligence/types.ts";
import { banLibrary, logPathFor, recipeBook } from "./helpers/library.ts";
import { seedLibrary, songServiceHarness } from "./helpers/song-service.ts";
import { fixtureBan } from "./helpers/song.ts";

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
  const harness = songServiceHarness({ dir, now });
  const app = createApp({
    store: harness.store,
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
  return { app, harness };
}

async function put(app: ReturnType<typeof build>["app"], path: string, body: unknown) {
  return app.request(path, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mate-bans-api-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("bans api", () => {
  test("GET /bans is empty to start", async () => {
    const { app } = build();
    expect(BanListResponseSchema.parse(await (await app.request("/bans")).json()).bans).toEqual([]);
  });

  test("PUT /bans/:id then GET /bans/:id round-trips, and the list is newest first", async () => {
    const { app } = build();
    const ban = fixtureBan({ pack: "That Sound", bannedAt: 10, reason: "too bright" });
    const saved = await put(app, `/bans/${ban.id}`, { ban });
    expect(saved.status).toBe(200);
    expect(BanResponseSchema.parse(await saved.json()).ban).toEqual(ban);
    expect(BanResponseSchema.parse(await (await app.request(`/bans/${ban.id}`)).json()).ban).toEqual(ban);

    const later = fixtureBan({ pack: "Tessatura", bannedAt: 20 });
    await put(app, `/bans/${later.id}`, { ban: later });
    expect(BanListResponseSchema.parse(await (await app.request("/bans")).json()).bans.map((b) => b.pack)).toEqual(["Tessatura", "That Sound"]);
  });

  test("PUT /bans/:id is a 400 when the body's id is not the path's, is not banId(pack), or is not JSON", async () => {
    const { app } = build();
    const ban = fixtureBan({ pack: "That Sound" });
    expect((await put(app, "/bans/pack-other", { ban })).status).toBe(400);
    expect((await put(app, `/bans/${ban.id}`, { ban: { ...ban, pack: "Something Else" } })).status).toBe(400);
    expect((await put(app, "/bans/..%2Fetc", { ban })).status).toBe(400);
    const torn = await app.request(`/bans/${ban.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: "{nope" });
    expect(torn.status).toBe(400);
    expect(BanListResponseSchema.parse(await (await app.request("/bans")).json()).bans).toEqual([]);
  });

  test("GET /bans/:id is 404 when missing and 400 when the id is not one", async () => {
    const { app } = build();
    expect((await app.request("/bans/pack-nothing")).status).toBe(404);
    expect((await app.request("/bans/..%2Fetc")).status).toBe(400);
  });

  test("DELETE /bans/:id is the unban: true, then false", async () => {
    const { app } = build();
    const ban = fixtureBan();
    await put(app, `/bans/${ban.id}`, { ban });
    expect(DeleteBanResponseSchema.parse(await (await app.request(`/bans/${ban.id}`, { method: "DELETE" })).json())).toEqual({ deleted: true });
    expect(DeleteBanResponseSchema.parse(await (await app.request(`/bans/${ban.id}`, { method: "DELETE" })).json())).toEqual({ deleted: false });
    expect(BanListResponseSchema.parse(await (await app.request("/bans")).json()).bans).toEqual([]);
  });

  test("PUT /bans/:id lands in the log, and a fresh library over it replays the ban", async () => {
    const { app, harness } = build();
    const ban = fixtureBan({ pack: "That Sound" });
    expect((await put(app, `/bans/${ban.id}`, { ban })).status).toBe(200);
    await harness.bans.close();

    const path = logPathFor(join(dir, "bans"), "bans");
    const lines = (await Bun.file(path).text()).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!) as BanLogEntry).toMatchObject({ seq: 1, event: { type: "ban.saved", ban: { id: "pack-thatsound", pack: "That Sound" } } });

    const replayed = banLibrary(join(dir, "bans"), { path });
    expect((await replayed.list()).map((b) => b.id)).toEqual(["pack-thatsound"]);
    await replayed.close();
  });

  test("PUT /bans/:id is a 500, not a 200 with nothing written, when the append fails", async () => {
    // A directory where the log file belongs: every append fails with EISDIR.
    await mkdir(logPathFor(join(dir, "bans"), "bans"), { recursive: true });
    const { app } = build();
    const ban = fixtureBan();
    expect((await put(app, `/bans/${ban.id}`, { ban })).status).toBe(500);
    expect(existsSync(join(dir, "bans", `${ban.id}.json`))).toBe(false);
  });

  test("there is no POST /bans: the id is the pack's and the client says which", async () => {
    const { app } = build();
    const res = await app.request("/bans", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ban: fixtureBan() }) });
    expect(res.status).toBe(404);
  });

  test("POST /songs/:id/pick refuses a candidate from a banned pack with a 409", async () => {
    const { app, harness } = build();
    await seedLibrary(harness);
    const { song } = await harness.service.compose({ text: "something funky", signal: new AbortController().signal });
    // The ban comes after the search, so the candidate is still in the list; only the pick is refused.
    const slot = song.plan.slots.find((s) => s.candidates.some((c) => c.pack !== ""))!;
    const target = slot.candidates.find((c) => c.pack !== "")!;
    const ban = fixtureBan({ pack: target.pack });
    expect((await put(app, `/bans/${ban.id}`, { ban })).status).toBe(200);

    const refused = await app.request(`/songs/${song.id}/pick`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slotId: slot.id, soundUuid: target.uuid }),
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()) as { pack: string }).toMatchObject({ pack: target.pack });

    // A candidate from another pack, or none, still picks.
    const fine = slot.candidates.find((c) => !isBannedPack(c.pack, [ban]));
    if (fine) {
      const ok = await app.request(`/songs/${song.id}/pick`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slotId: slot.id, soundUuid: fine.uuid }),
      });
      expect(ok.status).toBe(200);
      expect(SongResponseSchema.parse(await ok.json()).song.plan.slots.find((s) => s.id === slot.id)?.pickedUuid).toBe(fine.uuid);
    }
    expect(banId(target.pack)).toBe(ban.id);
  });
});
