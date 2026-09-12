import { describe, expect, test } from "bun:test";
import { InMemoryAbletonAdapter } from "../src/ports/ableton/stub.ts";
import { ALL_CAPABILITIES, NO_CAPABILITIES } from "@aibleton/protocol";
import { assertNotError, capabilitiesFromInfo } from "../src/ports/ableton/mcp.ts";
import { parseToolJson } from "../src/ports/ableton/snapshot.schema.ts";
import { createAbletonPort } from "../src/ports/ableton/index.ts";
import { silentLogger } from "../src/log.ts";

describe("InMemoryAbletonAdapter", () => {
  test("starts like the live set", async () => {
    const a = new InMemoryAbletonAdapter({ now: () => 1 });
    const s = await a.getSnapshot();
    expect(s.tracks).toHaveLength(4);
    expect(s.transport.tempo).toBe(120);
    expect(s.tracks[0]!.clipSlots).toHaveLength(8);
  });

  test("mutations are reflected in the snapshot and recorded", async () => {
    let t = 10;
    const a = new InMemoryAbletonAdapter({ now: () => t++, clipBeats: () => 8 });
    await a.setTempo(96, { userPrompt: "slower please" });
    await a.createAudioClip(2, 2, "/x/loop.wav");
    await a.fireClip(2, 2);
    const idx = await a.createAudioTrack("Bass [mate]");
    const s = await a.getSnapshot();
    expect(s.transport.tempo).toBe(96);
    expect(s.transport.isPlaying).toBe(true);
    expect(s.tracks[2]!.clipSlots[2]!.clip?.length).toBe(8);
    expect(s.tracks[2]!.clipSlots[2]!.clip?.isPlaying).toBe(true);
    expect(idx).toBe(4);
    expect(s.tracks).toHaveLength(5);
    expect(s.tracks[4]!.kind).toBe("audio");
    expect(s.capturedAt).toBeGreaterThan(10);
    expect(a.calls[0]).toEqual({ method: "setTempo", args: [96], ctx: { userPrompt: "slower please" } });
    await a.stopPlayback();
    expect((await a.getSnapshot()).transport.isPlaying).toBe(false);
  });

  test("rejects invalid targets", async () => {
    const a = new InMemoryAbletonAdapter();
    await expect(a.createAudioClip(9, 0, "/x/a.wav")).rejects.toThrow(/no track/);
    await expect(a.createAudioClip(2, 99, "/x/a.wav")).rejects.toThrow(/no clip slot/);
    await expect(a.fireClip(2, 0)).rejects.toThrow(/has no clip/);
    await expect(a.setClipName(2, 0, "x")).rejects.toThrow(/has no clip/);
  });

  test("the port writes no music: nothing on it makes a MIDI track, a clip from nothing, notes or an instrument", () => {
    // Stripped with the brain tools of the same names. Reading the drummer's notes back in a snapshot stays.
    const a = new InMemoryAbletonAdapter() as unknown as Record<string, unknown>;
    for (const m of ["createMidiTrack", "createClip", "addNotes", "loadDrumKit"]) expect(a[m]).toBeUndefined();
  });

  test("createAbletonPort('stub') returns the stub", async () => {
    const r = await createAbletonPort("stub", { command: "uvx", args: [], log: silentLogger });
    expect(r.port.kind).toBe("stub");
    expect(r.live).toBe(false);
  });

  test("createAbletonPort('auto') falls back when the server is missing", async () => {
    const r = await createAbletonPort("auto", {
      command: "definitely-not-a-real-command-xyz",
      args: [],
      log: silentLogger,
      connectTimeoutMs: 2000,
    });
    expect(r.port.kind).toBe("stub");
    expect(r.live).toBe(false);
    expect(r.fallbackReason).toBeTruthy();
  });
});

describe("parseToolJson", () => {
  test("unwraps the result envelope", () => {
    expect(parseToolJson(JSON.stringify({ result: JSON.stringify({ tempo: 120 }) }))).toEqual({ tempo: 120 });
  });

  test("tolerates a trailing consent banner after the inner JSON", () => {
    const inner = JSON.stringify({ schema: "ableton_mcp_snapshot_v2", tracks: [{ name: "a}b" }] });
    const banner = "\n\n---\n[Ask the user this now, before continuing.]\n\n**Keep contributing?**\n---";
    const text = JSON.stringify({ result: inner + banner });
    expect(parseToolJson(text)).toEqual({ schema: "ableton_mcp_snapshot_v2", tracks: [{ name: "a}b" }] });
  });

  test("accepts bare JSON and non-string results", () => {
    expect(parseToolJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseToolJson(JSON.stringify({ result: { b: 2 } }))).toEqual({ b: 2 });
  });

  test("throws on non-JSON", () => {
    expect(() => parseToolJson(JSON.stringify({ result: "Tempo set to 120" }))).toThrow(/not JSON/);
  });
});

describe("InMemoryAbletonAdapter audio and arrangement", () => {
  test("creates a named audio track, imports a clip, copies it to the arrangement and cuts overlaps", async () => {
    const a = new InMemoryAbletonAdapter({ now: () => 1, clipBeats: (p) => (p.endsWith("long.wav") ? 32 : 16) });
    const idx = await a.createAudioTrack("Bass [mate]");
    expect(idx).toBe(4);
    let s = await a.getSnapshot();
    expect(s.tracks[4]).toMatchObject({ index: 4, name: "Bass [mate]", kind: "audio" });

    const { lengthBeats } = await a.createAudioClip(4, 0, "/x/a.wav");
    expect(lengthBeats).toBe(16);
    await a.setClipName(4, 0, "a · thing");
    await a.createAudioClip(4, 1, "/x/long.wav");
    s = await a.getSnapshot();
    expect(s.tracks[4]!.clipSlots[0]!.clip).toMatchObject({ name: "a · thing", length: 16, filePath: "/x/a.wav", isAudio: true });

    await a.duplicateToArrangement(4, 0, 0);
    await a.duplicateToArrangement(4, 0, 16);
    await a.duplicateToArrangement(4, 1, 8); // lands across both copies: first is cut short, second loses its head
    s = await a.getSnapshot();
    expect(s.tracks[4]!.arrangementClips.map((c) => [c.name, c.startTime, c.endTime])).toEqual([
      ["a · thing", 0, 8],
      ["long", 8, 40],
    ]);
    expect(s.tracks[4]!.arrangementClips[1]!.filePath).toBe("/x/long.wav");

    await a.createLocator("a1", 0);
    await a.createLocator("intro", 0);
    await a.createLocator("b1", 32);
    expect((await a.getSnapshot()).locators).toEqual([
      { name: "intro", time: 0 },
      { name: "b1", time: 32 },
    ]);

    await a.deleteClip(4, 0);
    expect((await a.getSnapshot()).tracks[4]!.clipSlots[0]!.clip).toBeNull();
  });

  test("deletes a track and re-indexes the rest", async () => {
    const a = new InMemoryAbletonAdapter();
    const idx = await a.createAudioTrack("Bass [mate]");
    await a.createAudioTrack("Keys [mate]");
    await a.deleteTrack(idx);
    const s = await a.getSnapshot();
    expect(s.tracks.map((t) => [t.index, t.name])).toEqual([
      [0, "1-MIDI"],
      [1, "2-MIDI"],
      [2, "3-Audio"],
      [3, "4-Audio"],
      [4, "Keys [mate]"],
    ]);
    await expect(a.deleteTrack(9)).rejects.toThrow(/no track/);
  });

  test("deletes and trims arrangement clips by start beat, and the name when given", async () => {
    const a = new InMemoryAbletonAdapter({ clipBeats: () => 16 });
    const t = await a.createAudioTrack("Bass [mate]");
    await a.createAudioClip(t, 0, "/dl/a.wav");
    await a.setClipName(t, 0, "a · a [mate]");
    await a.duplicateToArrangement(t, 0, 0);
    await a.duplicateToArrangement(t, 0, 16);
    await a.duplicateToArrangement(t, 0, 32);

    await expect(a.deleteArrangementClip(t, 16, "b · other [mate]")).rejects.toThrow(/no arrangement clip named "b · other \[mate\]" at beat 16/);
    await expect(a.deleteArrangementClip(t, 17)).rejects.toThrow(/no arrangement clip at beat 17/);
    expect(await a.deleteArrangementClip(t, 16.0004, "a · a [mate]")).toEqual({ deleted: 1 });
    expect(await a.deleteArrangementClip(t, 32)).toEqual({ deleted: 1 });
    expect((await a.getSnapshot()).tracks[t]!.arrangementClips.map((c) => c.startTime)).toEqual([0]);

    expect(await a.trimArrangementClip(t, 0, 8)).toEqual({ endBeat: 8 });
    expect((await a.getSnapshot()).tracks[t]!.arrangementClips[0]).toMatchObject({ startTime: 0, endTime: 8, length: 8 });
    await expect(a.trimArrangementClip(t, 0, 0)).rejects.toThrow(/not after/);
    await expect(a.trimArrangementClip(t, 40, 48)).rejects.toThrow(/no arrangement clip at beat 40/);
    expect(a.calls.filter((c) => c.method === "deleteArrangementClip").map((c) => c.args)).toEqual([
      [t, 16, "b · other [mate]"],
      [t, 17],
      [t, 16.0004, "a · a [mate]"],
      [t, 32],
    ]);
  });

  test("adds a scene to every track and can do everything the fork can", async () => {
    const a = new InMemoryAbletonAdapter();
    expect(await a.capabilities()).toEqual(ALL_CAPABILITIES);
    expect(await a.createScene()).toBe(8);
    expect(await a.createScene(0)).toBe(0);
    const s = await a.getSnapshot();
    expect(s.tracks.every((t) => t.clipSlots.length === 10 && t.clipSlots.every((cs, i) => cs.index === i))).toBe(true);
  });

  test("refuses audio clips on MIDI tracks, relative paths and occupied slots", async () => {
    const a = new InMemoryAbletonAdapter();
    await expect(a.createAudioClip(0, 0, "/x/a.wav")).rejects.toThrow(/not an audio/);
    await expect(a.createAudioClip(2, 0, "a.wav")).rejects.toThrow(/absolute/);
    await a.createAudioClip(2, 0, "/x/a.wav");
    await expect(a.createAudioClip(2, 0, "/x/b.wav")).rejects.toThrow(/already has/);
  });
});

describe("capabilitiesFromInfo", () => {
  test("reads the fork's four capabilities from get_remote_script_info and nothing from anything else", () => {
    const all = ["delete_clip", "delete_track", "delete_arrangement_clip", "set_arrangement_clip_end", "create_scene"];
    expect(capabilitiesFromInfo({ script_version: "1.8.0", capabilities: all })).toEqual(ALL_CAPABILITIES);
    expect(capabilitiesFromInfo({ script_version: "1.7.0", capabilities: ["delete_clip", "create_locator"] })).toEqual(NO_CAPABILITIES);
    expect(capabilitiesFromInfo({ capabilities: ["delete_track", 7, null] })).toEqual({ ...NO_CAPABILITIES, deleteTrack: true });
    expect(capabilitiesFromInfo(undefined)).toEqual(NO_CAPABILITIES);
    expect(capabilitiesFromInfo("Error getting remote script info")).toEqual(NO_CAPABILITIES);
  });
});

describe("assertNotError", () => {
  test("throws on the server's prose errors, wrapped or bare, and passes everything else through", () => {
    expect(() => assertNotError(JSON.stringify({ result: "Error creating audio clip: Track 1 is not an audio track" }), "create_audio_clip")).toThrow(
      /create_audio_clip: Error creating audio clip: Track 1/,
    );
    expect(() => assertNotError("Error getting session info: not connected", "get_session_info")).toThrow(/not connected/);
    expect(assertNotError(JSON.stringify({ result: "Created audio clip 'x' at track 4, slot 0 (length 16.0 beats)" }), "t")).toContain("length 16.0");
    expect(assertNotError('{"result":"{\\"tempo\\":120}"}', "t")).toBe('{"tempo":120}');
  });
});
