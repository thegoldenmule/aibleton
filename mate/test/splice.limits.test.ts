import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SongSchema, layoutSong } from "@aibleton/protocol";
import type { Band, Song, SongAnchor, SongBrief, Template } from "@aibleton/protocol";
import { ManualClock } from "../src/core/clock.ts";
import { silentLogger } from "../src/log.ts";
import linked from "../src/ports/splice/fixtures/linked.json";
import { McpSpliceAdapter, RATE_LIMIT_RETRIES, type FetchLike } from "../src/ports/splice/mcp.ts";
import { SplicePageUnreadableError } from "../src/ports/splice/page.ts";
import { CallWindow, SpliceRateLimitedError } from "../src/ports/splice/throttle.ts";
import type { CompatibleSound, Sound } from "../src/ports/splice/types.ts";
import { anchorPart, pinBriefToAnchor, toAnchor } from "../src/songwriting/anchor.ts";
import { defaultBrief } from "../src/songwriting/briefer/scripted.ts";
import { fitsRole, resolveSong } from "../src/songwriting/resolve.ts";
import { FakeSplice } from "./helpers/fakes.ts";
import { fixtureBand, fixtureSong, fixtureTemplate } from "./helpers/song.ts";

const FIXTURES = join(import.meta.dir, "../src/ports/splice/fixtures");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const HASH = "c25391e1492d01ef0889bca60f342b7dd69b18512c1dd24a6c5b8522fe54f58c";
const LINK = `https://splice.com/sounds/sample/${HASH}/origin-sound-rnb-soul-rnb-neo-soul-sample`;
const TOO_MANY = "MCP tool describe_a_sound failed: Too many requests: the limit is 60 tool calls per minute. Wait a minute before calling more tools.";
const never = new AbortController().signal;
/** Lets every pending promise callback run, so a test can see who is still waiting. */
const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

const ORIGIN = linked[0] as Sound;
const anchor: SongAnchor = toAnchor(ORIGIN);

function sound(over: Partial<Sound> = {}): Sound {
  return {
    uuid: "11111111-1111-4111-8111-111111111111",
    fileName: "bass_loop_133_C#m.wav",
    bpm: 133,
    key: { root: "C#", mode: "minor" },
    durationSec: (8 * 4 * 60) / 133,
    type: "loop",
    pack: "Other Label",
    tags: ["bass", "rnb"],
    url: "https://splice.com/sounds/sample/x",
    ...over,
  };
}

function brief(band: Band, template: Template): SongBrief {
  return defaultBrief({ text: "x", template, band });
}

function anchoredSong(): Song {
  const template = fixtureTemplate({ form: "a8 b8 a8 b8", sections: { a: { label: "a", brief: "groove" }, b: { label: "b", brief: "lift" } } });
  const { band, part } = anchorPart(fixtureBand(), anchor);
  const pinned = pinBriefToAnchor(brief(band, template), anchor, part.id);
  return SongSchema.parse({
    id: "song-a",
    name: "anchored",
    request: { text: "a song on this", seed: 1, anchor },
    templateId: template.id,
    bandId: band.id,
    template,
    band,
    brief: pinned,
    plan: layoutSong(template, band, pinned, anchor),
    createdAt: 1,
  });
}

describe("CallWindow", () => {
  test("lets `limit` calls start in a window and holds the next until the first has aged out", async () => {
    const clock = new ManualClock();
    const w = new CallWindow(clock, 3, 1000);
    const started: number[] = [];
    for (let i = 0; i < 4; i++) void w.acquire().then(() => started.push(i));
    await settle();
    expect(started).toEqual([0, 1, 2]);
    clock.advance(999);
    await settle();
    expect(started).toEqual([0, 1, 2]);
    clock.advance(1);
    await settle();
    expect(started).toEqual([0, 1, 2, 3]);
  });

  test("saturate holds everything for a whole window; an aborted wait gives up its turn without stalling the rest", async () => {
    const clock = new ManualClock();
    const w = new CallWindow(clock, 2, 1000);
    w.saturate();
    const ac = new AbortController();
    const aborted = w.acquire(ac.signal);
    let next = false;
    void w.acquire().then(() => (next = true));
    ac.abort();
    await expect(aborted).rejects.toThrow("aborted");
    await settle();
    expect(next).toBe(false);
    clock.advance(1000);
    await settle();
    expect(next).toBe(true);
  });
});

describe("McpSpliceAdapter under Splice's per-minute limit", () => {
  function adapter(tool: () => string, page: () => Response = () => new Response(fixture("sample_page.html"), { status: 200 })) {
    const clock = new ManualClock();
    const doFetch: FetchLike = async () => page();
    const a = new McpSpliceAdapter({ url: "http://127.0.0.1:1/mcp", log: silentLogger, fetch: doFetch, clock });
    let calls = 0;
    a.connection.callTool = async () => {
      calls++;
      return tool();
    };
    return { a, clock, calls: () => calls };
  }

  test("a refused call waits out the minute and is tried again", async () => {
    let refuse = true;
    const { a, clock, calls } = adapter(() => {
      if (refuse) {
        refuse = false;
        throw new Error(TOO_MANY);
      }
      return fixture("similar_response.md");
    });
    const p = a.searchSounds("rhodes");
    await settle();
    expect(calls()).toBe(1);
    clock.advance(60_000);
    expect(await p).toHaveLength(10);
    expect(calls()).toBe(2);
  });

  test("after the bounded retries it gives up with SpliceRateLimitedError", async () => {
    const { a, clock, calls } = adapter(() => {
      throw new Error(TOO_MANY);
    });
    const p = a.searchSounds("rhodes");
    const outcome = p.then(
      () => "resolved",
      (e: unknown) => e,
    );
    for (let i = 0; i < RATE_LIMIT_RETRIES; i++) {
      await settle();
      clock.advance(60_000);
    }
    expect(await outcome).toBeInstanceOf(SpliceRateLimitedError);
    expect(calls()).toBe(RATE_LIMIT_RETRIES + 1);
  });

  test("an answer from the page alone is not cached: the next lookup searches again", async () => {
    let fail = true;
    const { a, calls } = adapter(() => {
      if (fail) throw new Error("MCP down");
      return fixture("name_search_response.md");
    });
    expect(await a.lookupSound(LINK)).toMatchObject({ durationSec: null });
    fail = false;
    expect(await a.lookupSound(LINK)).toMatchObject({ durationSec: 14.4 });
    expect(calls()).toBe(2);
    await a.lookupSound(LINK);
    expect(calls()).toBe(2);
  });

  test("a page that answers in a shape the scrape does not know is unreadable, not a dead link", async () => {
    const { a } = adapter(
      () => fixture("name_search_response.md"),
      () => new Response("<html><body>a redesigned page</body></html>", { status: 200 }),
    );
    await expect(a.lookupSound(LINK)).rejects.toBeInstanceOf(SplicePageUnreadableError);
  });

  test("a cancelled lookup gives up", async () => {
    const { a } = adapter(() => fixture("name_search_response.md"));
    const ac = new AbortController();
    ac.abort();
    await expect(a.lookupSound(LINK, { signal: ac.signal })).rejects.toThrow("aborted");
  });
});

describe("resolveSong against Splice's limits", () => {
  const deps = (splice: FakeSplice, over: Partial<Parameters<typeof resolveSong>[1]> = {}) => ({ splice, log: silentLogger, signal: never, ...over });

  test("asks each distinct question once: one similar ask for the anchor, one compatible ask per part and query", async () => {
    const splice = new FakeSplice();
    splice.search = () => [sound()];
    const song = anchoredSong();
    await resolveSong(song, deps(splice));
    const asked = (method: string) => splice.calls.filter((c) => c.method === method).map((c) => JSON.stringify([c.args[0], { ...(c.args[1] as object), signal: undefined }]));
    for (const method of ["searchSounds", "similarSounds", "compatibleSounds"]) {
      const list = asked(method);
      expect(new Set(list).size).toBe(list.length);
    }
    expect(splice.calls.filter((c) => c.method === "similarSounds")).toHaveLength(1);
    const otherParts = new Set(song.plan.slots.filter((s) => !s.partId.startsWith("full-mix")).map((s) => s.partId)).size;
    expect(splice.calls.filter((c) => c.method === "compatibleSounds").length).toBeLessThanOrEqual(otherParts);
  });

  test("a slot Splice refused is told apart from one that found nothing, and keeps its candidates", async () => {
    const song = await fixtureSong();
    const first = await resolveSong(song, deps(Object.assign(new FakeSplice(), { search: () => [sound({ tags: ["bass", "drums", "keys", "guitar"] })] })));
    const refusing = new FakeSplice();
    refusing.search = () => {
      throw new SpliceRateLimitedError("describe_a_sound");
    };
    const out = await resolveSong(first.song, deps(refusing));
    expect(out.failedSlotIds.length).toBe(song.plan.slots.length);
    expect(out.refusedSlotIds).toEqual(out.failedSlotIds);
    expect(out.rateLimited).toBe(true);
    expect(out.song.plan.slots.map((s) => s.candidates)).toEqual(first.song.plan.slots.map((s) => s.candidates));

    const empty = await resolveSong(first.song, deps(new FakeSplice()));
    expect(empty.failedSlotIds.length).toBe(song.plan.slots.length);
    expect(empty.refusedSlotIds).toEqual([]);
    expect(empty.rateLimited).toBe(false);
    // Found nothing new is no reason to forget what was found before.
    expect(empty.song.plan.slots.map((s) => s.candidates)).toEqual(first.song.plan.slots.map((s) => s.candidates));
  });

  test("a ban on the anchor's label takes it off its slots even when nothing replaces it", async () => {
    const song = anchoredSong();
    const splice = new FakeSplice();
    const first = await resolveSong(song, deps(splice));
    const slotIds = first.song.plan.slots.filter((s) => s.partId.startsWith("full-mix")).map((s) => s.id);
    expect(slotIds.length).toBeGreaterThan(0);
    // Every alternative is from the same label too, so the ban leaves nothing.
    splice.similar = () => [sound({ uuid: "22222222-2222-4222-8222-222222222222", pack: "Origin Sound", tags: ["songstarters"] })];
    const banned = await resolveSong(first.song, deps(splice, { isBanned: (s) => s.pack === "Origin Sound" }));
    for (const id of slotIds) {
      const slot = banned.song.plan.slots.find((s) => s.id === id)!;
      expect(slot.candidates.map((c) => c.uuid)).not.toContain(anchor.uuid);
      expect(slot.pickedUuid).toBeNull();
      expect(banned.failedSlotIds).toContain(id);
    }
  });

  test("a compatible hit that names another role is not a candidate for this one", async () => {
    expect(fitsRole({ role: "percussion" }, sound({ fileName: "OS_synth_lead_133.wav", tags: ["synth", "lead"] }))).toBe(false);
    expect(fitsRole({ role: "percussion" }, sound({ fileName: "OS_perc_loop_133.wav", tags: ["percussion"] }))).toBe(true);
    expect(fitsRole({ role: "percussion" }, sound({ fileName: "loop_133.wav", tags: ["rnb"] }))).toBe(true);

    const song = anchoredSong();
    const splice = new FakeSplice();
    const synth: CompatibleSound = { ...sound({ uuid: "33333333-3333-4333-8333-333333333333", fileName: "synth_lead_133_C#m.wav", tags: ["synth"] }), pitchShift: 0 };
    splice.compatible = () => [synth];
    const out = await resolveSong(song, deps(splice));
    const synthRoles = new Set(out.song.band.parts.filter((p) => p.role === "synth").map((p) => p.id));
    for (const slot of out.song.plan.slots) {
      if (synthRoles.has(slot.partId)) continue;
      expect(slot.candidates.map((c) => c.uuid)).not.toContain(synth.uuid);
    }
  });
});
