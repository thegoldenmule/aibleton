import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSpliceSampleUrls, spliceSampleHash } from "@aibleton/protocol";
import { silentLogger } from "../src/log.ts";
import { parseCompatibleResults, parseSearchResults } from "../src/ports/splice/markdown.ts";
import { McpSpliceAdapter, type FetchLike } from "../src/ports/splice/mcp.ts";
import { parseSamplePage } from "../src/ports/splice/page.ts";
import { FixtureSpliceAdapter } from "../src/ports/splice/stub.ts";

const FIXTURES = join(import.meta.dir, "../src/ports/splice/fixtures");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

const HASH = "c25391e1492d01ef0889bca60f342b7dd69b18512c1dd24a6c5b8522fe54f58c";
/** The link exactly as the drummer pasted it: an SEO slug, not the file name. */
const LINK = `https://splice.com/sounds/sample/${HASH}/origin-sound-rnb-soul-rnb-neo-soul-sample`;
const ASSET_UUID = "59f4bc17-1008-42f3-805d-85db907c2e01";

describe("parseSpliceSampleUrls", () => {
  test("finds each sample link in a sentence, once per hash, and nothing else", () => {
    const text = `I want a song based on ${LINK}. Also this: https://www.splice.com/sounds/sample/${HASH.toUpperCase()}/x and https://splice.com/sounds/packs/origin-sound/under-my-skin-soulful-rnb`;
    expect(parseSpliceSampleUrls(text)).toEqual([{ url: LINK, hash: HASH }]);
    expect(parseSpliceSampleUrls("no links here")).toEqual([]);
  });

  test("a pack page is never a sample", () => {
    expect(parseSpliceSampleUrls("https://splice.com/sounds/packs/origin-sound/under-my-skin-soulful-rnb")).toEqual([]);
    expect(spliceSampleHash("https://splice.com/sounds/packs/origin-sound/under-my-skin-soulful-rnb")).toBeNull();
  });

  test("spliceSampleHash takes a link or a bare hash", () => {
    expect(spliceSampleHash(LINK)).toBe(HASH);
    expect(spliceSampleHash(`  ${HASH.toUpperCase()} `)).toBe(HASH);
    expect(spliceSampleHash(ASSET_UUID)).toBeNull();
    expect(spliceSampleHash("dusty neo soul")).toBeNull();
  });
});

describe("parseSamplePage", () => {
  test("reads the sample's asset uuid, file, tempo, key, tags, label and pack from the captured page", () => {
    expect(parseSamplePage(fixture("sample_page.html"))).toEqual({
      hash: HASH,
      catalogUuid: ASSET_UUID,
      fileName: "OS_UMS_133_songstarter_closure_C#m.wav",
      bpm: 133,
      key: { root: "C#", mode: "minor" },
      type: "loop",
      tags: ["soul", "rnb", "neo soul", "songstarters"],
      genres: ["soul", "rnb", "neo soul"],
      label: "Origin Sound",
      packTitle: "under my skin - soulful rnb",
    });
  });

  test("a page with no sample on it is null, not a guess", () => {
    expect(parseSamplePage("<html><body>Not found</body></html>")).toBeNull();
    expect(parseSamplePage('<script type="application/json" data-sveltekit-fetched data-url="x">{not json</script>')).toBeNull();
  });
});

describe("find_similar_sounds and find_compatible_sounds", () => {
  test("similar results parse as search results", () => {
    const sounds = parseSearchResults(fixture("similar_response.md"));
    expect(sounds).toHaveLength(10);
    expect(sounds[0]).toMatchObject({ fileName: "OS_UMS_133_melodic_stack_closure_C#m.wav", bpm: 133, pack: "Origin Sound" });
  });

  test("compatible results carry the pitch shift Splice would apply", () => {
    const sounds = parseCompatibleResults(fixture("compatible_response.md"));
    expect(sounds).toHaveLength(10);
    expect(sounds[0]).toMatchObject({ fileName: "OS_UMS_133_electric_piano_chords_closure_C#m.wav", pitchShift: 0, uuid: "a4255280-11d9-4a61-b971-df49c4ff858f" });
    expect(sounds[1]).toMatchObject({ fileName: "pe_insp110_desmond_chrd_Em.wav", pitchShift: -3 });
    expect(sounds.find((s) => s.fileName.startsWith("sb2_melodic_loop_gong"))?.pitchShift).toBe(3);
  });
});

/** The adapter with the page fetch and the MCP calls scripted. */
function adapter(opts: { page?: (url: string) => Response; tool?: (name: string, args: Record<string, unknown>) => string }) {
  const fetched: string[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const doFetch: FetchLike = async (input) => {
    fetched.push(String(input));
    return opts.page ? opts.page(String(input)) : new Response(fixture("sample_page.html"), { status: 200 });
  };
  const a = new McpSpliceAdapter({ url: "http://127.0.0.1:1/mcp", log: silentLogger, fetch: doFetch });
  a.connection.callTool = async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    return opts.tool ? opts.tool(name, args) : fixture("name_search_response.md");
  };
  return { a, fetched, calls };
}

describe("McpSpliceAdapter.lookupSound", () => {
  test("a link becomes the exact sound: page for the name, then a search by file name for MCP's own fields", async () => {
    const { a, fetched, calls } = adapter({});
    const sound = await a.lookupSound(LINK);
    expect(fetched).toEqual([`https://splice.com/sounds/sample/${HASH}`]);
    expect(calls).toEqual([{ name: "describe_a_sound", args: { query: "OS_UMS_133_songstarter_closure_C#m", type: "loop" } }]);
    expect(sound).toEqual({
      uuid: ASSET_UUID,
      fileName: "OS_UMS_133_songstarter_closure_C#m.wav",
      bpm: 133,
      key: { root: "C#", mode: "minor" },
      durationSec: 14.4,
      type: "loop",
      pack: "Origin Sound",
      packTitle: "under my skin - soulful rnb",
      genres: ["soul", "rnb", "neo soul"],
      tags: ["soul", "rnb", "neo soul", "songstarters"],
      url: `https://splice.com/sounds/sample/${HASH}/os-ums-133-songstarter-closure-c-m-wav`,
    });
    // A sample's metadata does not change: the second ask is free.
    await a.lookupSound(HASH);
    expect(fetched).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test("when the search does not find it again, the page alone answers, without a duration", async () => {
    const { a } = adapter({ tool: () => fixture("similar_response.md") });
    expect(await a.lookupSound(LINK)).toMatchObject({ uuid: ASSET_UUID, durationSec: null, bpm: 133, pack: "Origin Sound", url: `https://splice.com/sounds/sample/${HASH}` });
    const failing = adapter({
      tool: () => {
        throw new Error("MCP down");
      },
    });
    expect(await failing.a.lookupSound(LINK)).toMatchObject({ uuid: ASSET_UUID, durationSec: null });
  });

  test("a link to no sample is null; anything that is not a link is never fetched", async () => {
    expect(await adapter({ page: () => new Response("gone", { status: 404 }) }).a.lookupSound(LINK)).toBeNull();
    const noAsset = `<script type="application/json" data-sveltekit-fetched data-url="x">${JSON.stringify({ status: 200, body: JSON.stringify({ data: { asset: null } }) })}</script>`;
    expect(await adapter({ page: () => new Response(noAsset, { status: 200 }) }).a.lookupSound(LINK)).toBeNull();
    const { a, fetched } = adapter({});
    expect(await a.lookupSound("https://splice.com/sounds/packs/origin-sound/under-my-skin-soulful-rnb")).toBeNull();
    expect(fetched).toEqual([]);
    await expect(adapter({ page: () => new Response("busy", { status: 503 }) }).a.lookupSound(LINK)).rejects.toThrow("HTTP 503");
  });

  test("similar and compatible send the asset uuid and the range", async () => {
    const { a, calls } = adapter({ tool: (name) => fixture(name === "find_compatible_sounds" ? "compatible_response.md" : "similar_response.md") });
    expect(await a.similarSounds(ASSET_UUID, { type: "loop", allowSamePack: true })).toHaveLength(10);
    const fit = await a.compatibleSounds([ASSET_UUID], { query: "drum groove", bpmMin: 120.4, bpmMax: 140 });
    expect(fit[1]!.pitchShift).toBe(-3);
    expect(calls).toEqual([
      { name: "find_similar_sounds", args: { asset_uuid: ASSET_UUID, type: "loop", allow_same_pack: true } },
      { name: "find_compatible_sounds", args: { seed_asset_uuids: [ASSET_UUID], bpm_min: 120, bpm_max: 140, query: "drum groove" } },
    ]);
  });
});

describe("FixtureSpliceAdapter lookup", () => {
  test("resolves the Origin Sound link offline, by link, hash or uuid", async () => {
    const stub = new FixtureSpliceAdapter();
    expect(await stub.lookupSound(LINK)).toMatchObject({ uuid: ASSET_UUID, bpm: 133, packTitle: "under my skin - soulful rnb" });
    expect(await stub.lookupSound(HASH)).toMatchObject({ uuid: ASSET_UUID });
    expect(await stub.lookupSound(ASSET_UUID)).toMatchObject({ uuid: ASSET_UUID });
    expect(await stub.lookupSound(`https://splice.com/sounds/sample/${"0".repeat(64)}/x`)).toBeNull();
  });

  test("linked sounds stay out of search; similar and compatible are deterministic and never return the seed", async () => {
    const stub = new FixtureSpliceAdapter();
    for (const q of ["songstarter closure", "neo soul rnb"]) expect((await stub.searchSounds(q)).map((s) => s.uuid)).not.toContain(ASSET_UUID);
    const similar = await stub.similarSounds(ASSET_UUID);
    expect(similar.map((s) => s.uuid)).not.toContain(ASSET_UUID);
    expect(await stub.similarSounds(ASSET_UUID)).toEqual(similar);
    const fit = await stub.compatibleSounds([ASSET_UUID]);
    expect(fit.length).toBeGreaterThan(0);
    expect(fit.map((s) => s.uuid)).not.toContain(ASSET_UUID);
    for (const s of fit) expect(s.pitchShift).toBeGreaterThanOrEqual(-6);
    expect(await stub.similarSounds("no-such-uuid")).toEqual([]);
  });
});
