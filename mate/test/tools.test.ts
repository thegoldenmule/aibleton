import { describe, expect, test } from "bun:test";
import { isReadOnlyTool, MAX_STRICT_TOOLS, toolDefinitions, toolToAction } from "../src/intelligence/tools/index.ts";

const names = (ctx?: Parameters<typeof toolDefinitions>[0]) => toolDefinitions(ctx).map((t) => t.name);
const SONG_EDIT = ["clear_active_song", "resolve_song", "pick_slot", "set_placement", "add_part", "remove_part", "arrange_song", "undo_last_change", "redo_last_change"];

describe("toolDefinitions", () => {
  test("no context sends more strict tools than the API accepts", () => {
    // The fullest list — a typed request, a song active, the libraries on — carried 23 strict
    // tools and the API answered 400 "Too many strict tools (23). The maximum ... is 20", which
    // abandoned the turn. Strict validates arguments, so the tools that take none give it up first.
    for (const songTools of [false, true]) for (const hasSong of [false, true]) for (const libraryTools of [false, true]) {
      const tools = toolDefinitions({ songTools, hasSong, libraryTools });
      const strict = tools.filter((t) => t.strict);
      expect(strict.length).toBeLessThanOrEqual(MAX_STRICT_TOOLS);
      // A strict tool must have a closed schema, or the API rejects the definition.
      for (const t of strict) expect((t.input_schema as { additionalProperties?: boolean }).additionalProperties).toBe(false);
    }
    const full = toolDefinitions({ songTools: true, hasSong: true, libraryTools: true });
    expect(full.filter((t) => t.strict).length).toBe(MAX_STRICT_TOOLS);
    // Every tool that takes arguments kept its guarantee; only argument-less ones were relaxed.
    for (const t of full) {
      const props = Object.keys((t.input_schema as { properties?: object }).properties ?? {});
      if (t.strict === false) expect(props).toEqual([]);
    }
    for (const n of ["pick_slot", "set_placement", "remove_part", "fire_clip", "delete_track", "get_slot_candidates"]) {
      expect(full.find((t) => t.name === n)?.strict).toBe(true);
    }
    // The cap relaxes the list, never the definitions: on a tick the same tools are all strict.
    expect(toolDefinitions().every((t) => t.strict !== false)).toBe(true);
  });

  test("with no song, compose is the only song tool on offer", () => {
    const list = names({ songTools: true, hasSong: false });
    expect(list).toContain("compose_song");
    for (const n of [...SONG_EDIT, "get_slot_candidates"]) expect(list).not.toContain(n);
    // The Live tools are always there: a song is not a precondition for playing along.
    expect(list).toContain("set_tempo");
    expect(list).toContain("get_session");
  });

  test("mate never writes music: no tool in any context makes a MIDI track, a clip, notes or loads an instrument", () => {
    // These were tools once. A bass line the drummer wants is a song part (add_part), never a
    // track made by hand — and the four never worked anyway: the guard refused a clip on a track
    // that did not exist yet, leaving one empty MIDI track behind.
    for (const ctx of [
      { songTools: true, hasSong: true, libraryTools: true },
      { songTools: true, hasSong: false, libraryTools: true },
      { songTools: false, hasSong: true },
      { songTools: false, hasSong: false },
    ]) {
      expect(names(ctx).filter((n) => /create_midi_track|create_clip|add_notes|load_drum_kit|instrument|midi|notes/.test(n))).toEqual([]);
    }
    for (const n of ["create_midi_track", "create_clip", "add_notes", "load_drum_kit"]) expect(toolToAction(n, { track: 0, slot: 0 })).toBeNull();
    // What is left of the Live side: transport, tempo, firing a clip on a track mate built, and taking away what mate built.
    expect(names().filter((n) => !/^(get_|splice_|schedule_)/.test(n))).toEqual([
      "set_tempo",
      "fire_clip",
      "delete_clip",
      "delete_arrangement_clip",
      "trim_clip",
      "delete_track",
      "start_playback",
      "stop_playback",
    ]);
  });

  test("with a song, the editing tools are on offer and compose is not", () => {
    const list = names({ songTools: true, hasSong: true });
    expect(list).not.toContain("compose_song");
    for (const n of [...SONG_EDIT, "get_slot_candidates"]) expect(list).toContain(n);
  });

  test("a trigger the drummer did not type gets no song tools at all", () => {
    // Ticks, abletonChanged and MIDI may talk and use the Live tools; the song plan is off limits.
    const list = names({ songTools: false, hasSong: true });
    for (const n of [...SONG_EDIT, "compose_song", "get_slot_candidates"]) expect(list).not.toContain(n);
    expect(list).toContain("set_tempo");
    expect(list).toContain("schedule_follow_up");
  });

  test("banning a pack is in no list at all: it is the drummer's own button on a clip", () => {
    // A ban is a taste decision the drummer makes looking at a clip, and undoing one is a page they
    // own; a tool would let a stray "never that again" ban a pack behind their back.
    for (const ctx of [
      { songTools: true, hasSong: true, libraryTools: true },
      { songTools: true, hasSong: false, libraryTools: true },
      { songTools: false, hasSong: true },
      { songTools: false, hasSong: false },
    ]) {
      // `ban` as its own snake_case word, so `find_bands` is not caught while `ban_pack` and `unban_pack` are.
      expect(names(ctx).filter((n) => /(^|_)ban(ned|s)?(_|$)|unban/.test(n))).toEqual([]);
    }
    expect(toolToAction("ban_pack", { pack: "That Sound" })).toBeNull();
  });

  test("downloading is in no list at all: it spends a credit, so it stays behind the drummer's confirm", () => {
    for (const ctx of [{ songTools: true, hasSong: true }, { songTools: true, hasSong: false }, { songTools: false, hasSong: false }]) {
      expect(names(ctx).filter((n) => n.includes("download"))).toEqual([]);
    }
  });

  test("splice_lookup is a strict read on offer in every context, and nothing in any list downloads", () => {
    // Reading a link is how the brain learns what a sound is instead of guessing; it spends nothing.
    for (const ctx of [
      { songTools: true, hasSong: true, libraryTools: true },
      { songTools: true, hasSong: false, libraryTools: true },
      { songTools: false, hasSong: true },
      { songTools: false, hasSong: false },
    ]) {
      const list = toolDefinitions(ctx);
      expect(list.find((t) => t.name === "splice_lookup")?.strict).toBe(true);
      expect(list.map((t) => t.name).filter((n) => n.includes("download"))).toEqual([]);
    }
    expect(isReadOnlyTool("splice_lookup")).toBe(true);
    expect(toolToAction("splice_lookup", { url: "x" })).toBeNull();
  });

  test("get_slot_candidates runs inline; the mutating song tools queue as actions", () => {
    expect(isReadOnlyTool("get_slot_candidates")).toBe(true);
    for (const n of [...SONG_EDIT, "compose_song"]) expect(isReadOnlyTool(n)).toBe(false);
  });
});

describe("Live tool calls become actions", () => {
  test("the four removals map onto their actions with the track they name, in every context", () => {
    // Live-side, so they ride with the transport: on offer whatever the trigger, song or no song.
    for (const ctx of [{ songTools: true, hasSong: true }, { songTools: true, hasSong: false }, { songTools: false, hasSong: false }]) {
      for (const n of ["delete_clip", "delete_arrangement_clip", "trim_clip", "delete_track"]) {
        expect(names(ctx)).toContain(n);
        expect(isReadOnlyTool(n)).toBe(false);
      }
    }
    expect(toolToAction("delete_clip", { track: 5, slot: 2 })).toEqual({ type: "deleteClip", track: 5, slot: 2 });
    expect(toolToAction("delete_arrangement_clip", { track: 5, at_beat: 32 })).toEqual({ type: "deleteArrangementClip", track: 5, atBeat: 32 });
    expect(toolToAction("trim_clip", { track: 5, at_beat: 32, end_beat: 44.5 })).toEqual({ type: "trimArrangementClip", track: 5, atBeat: 32, endBeat: 44.5 });
    expect(toolToAction("delete_track", { track: 7 })).toEqual({ type: "deleteTrack", track: 7 });
    // The song-side vocabulary is different on purpose: a part is removed, a track is deleted.
    expect(toolToAction("remove_track", { track: 7 })).toBeNull();
    expect(toolToAction("delete_part", { part_id: "bass-p" })).toBeNull();
  });
});

describe("song tool calls become actions", () => {
  test("each tool maps onto its action, and none of them carries a song id", () => {
    expect(toolToAction("compose_song", { text: "dusty funk" })).toEqual({ type: "composeSong", text: "dusty funk" });
    expect(toolToAction("compose_song", { text: "dusty funk", name: " Tuesday " })).toEqual({ type: "composeSong", text: "dusty funk", name: "Tuesday" });
    // A blank name is not a name: the composer makes one up from the brief.
    expect(toolToAction("compose_song", { text: "x", name: "  " })).toEqual({ type: "composeSong", text: "x" });
    // based_on is a sample link or its hash, verbatim; anything else (a paraphrase, a pack page) is dropped.
    const link = `https://splice.com/sounds/sample/${"c2".repeat(32)}/origin-sound-rnb-soul-rnb-neo-soul-sample`;
    expect(toolToAction("compose_song", { text: "on this", based_on: ` ${link} ` })).toEqual({ type: "composeSong", text: "on this", basedOn: link });
    expect(toolToAction("compose_song", { text: "on this", based_on: "c2".repeat(32) })).toEqual({ type: "composeSong", text: "on this", basedOn: "c2".repeat(32) });
    for (const based_on of ["the Origin Sound neo soul pack", "https://splice.com/sounds/packs/origin-sound/under-my-skin-soulful-rnb", "", 7]) {
      expect(toolToAction("compose_song", { text: "x", based_on })).toEqual({ type: "composeSong", text: "x" });
    }
    expect(toolToAction("clear_active_song", {})).toEqual({ type: "clearActiveSong" });
    expect(toolToAction("resolve_song", {})).toEqual({ type: "resolveSong" });
    expect(toolToAction("pick_slot", { slot_id: "bass-p:a", sound_uuid: "u1" })).toEqual({ type: "pickSlot", slotId: "bass-p:a", soundUuid: "u1" });
    expect(toolToAction("set_placement", { part_id: "bass-p", occurrence: 2, plays: false })).toEqual({ type: "setPlacement", partId: "bass-p", occurrence: 2, plays: false });
    expect(toolToAction("remove_part", { part_id: "guitar-strat" })).toEqual({ type: "removePart", partId: "guitar-strat" });
    // The old name is gone, not aliased: a stale tool call must fail loudly rather than drop a part.
    expect(toolToAction("remove_track", { part_id: "guitar-strat" })).toBeNull();
    expect(toolToAction("arrange_song", {})).toEqual({ type: "arrangeSong" });
    // One step per call, no arguments: which step is the stack's business, not the model's.
    expect(toolToAction("undo_last_change", {})).toEqual({ type: "undoSong" });
    expect(toolToAction("redo_last_change", {})).toEqual({ type: "redoSong" });
    expect(toolToAction("no_such_tool", {})).toBeNull();
  });

  test("add_part carries only what the model said, with the occurrences as whole numbers", () => {
    expect(toolToAction("add_part", { role: "keys" })).toEqual({ type: "addPart", role: "keys" });
    // Blank optionals are left out, so the edit's own defaults apply rather than "".
    expect(toolToAction("add_part", { role: " bass ", name: "  ", brief: "", occurrences: null })).toEqual({ type: "addPart", role: "bass" });
    expect(toolToAction("add_part", { role: "keys", name: " Rhodes ", brief: "warm chords", occurrences: [1, "3", 2.7] })).toEqual({
      type: "addPart",
      role: "keys",
      name: "Rhodes",
      brief: "warm chords",
      occurrences: [1, 3, 2],
    });
    // An empty list is a real answer — a part that plays nowhere yet — and survives as one.
    expect(toolToAction("add_part", { role: "fx", occurrences: [] })).toEqual({ type: "addPart", role: "fx", occurrences: [] });
  });
});

const LIBRARY = ["find_bands", "get_band", "find_templates", "get_template", "get_genres"];
const GENERATES = ["generate_band", "generate_template"];

describe("library tools", () => {
  test("the drummer's typed request gets the five reads, song or no song", () => {
    for (const hasSong of [true, false]) {
      const list = names({ songTools: true, hasSong, libraryTools: true });
      for (const n of LIBRARY) expect(list).toContain(n);
    }
  });

  test("a trigger the drummer did not type gets none of them", () => {
    // A tick, an abletonChanged or a MIDI note must not go rummaging through the library.
    const list = names({ songTools: false, hasSong: true, libraryTools: false });
    for (const n of LIBRARY) expect(list).not.toContain(n);
    expect(list).toContain("get_session");
  });

  test("a brain built without the libraries is offered none of them", () => {
    // The flag is absent, not false: an older ToolContext must not start offering reads it cannot run.
    const list = names({ songTools: true, hasSong: false });
    for (const n of LIBRARY) expect(list).not.toContain(n);
  });

  test("they all run inline, so none of them is ever an action", () => {
    for (const n of LIBRARY) {
      expect(isReadOnlyTool(n)).toBe(true);
      expect(toolToAction(n, {})).toBeNull();
    }
  });

  test("the generates ride the same gate as the reads, song or no song", () => {
    for (const hasSong of [true, false]) {
      const list = names({ songTools: true, hasSong, libraryTools: true });
      for (const n of GENERATES) expect(list).toContain(n);
    }
  });

  test("a tick never quietly rolls a band into the library", () => {
    for (const ctx of [{ songTools: false, hasSong: true, libraryTools: false }, { songTools: true, hasSong: false }]) {
      const list = names(ctx);
      for (const n of GENERATES) expect(list).not.toContain(n);
    }
  });

  test("the generates write, so they queue as actions rather than running inline", () => {
    for (const n of GENERATES) expect(isReadOnlyTool(n)).toBe(false);
  });

  test("each generate maps onto its action, and an option the model left out stays out", () => {
    // Nothing supplied means "you choose": the seed, the genre and the rest all default downstream.
    expect(toolToAction("generate_band", {})).toEqual({ type: "generateBand" });
    expect(toolToAction("generate_template", {})).toEqual({ type: "generateTemplate" });
    expect(toolToAction("generate_band", { genre: " funk ", size: 4, name: "The Tuesday Trio" })).toEqual({
      type: "generateBand",
      genre: "funk",
      size: 4,
      name: "The Tuesday Trio",
    });
    // A blank string is not an answer either, and no seed is ever accepted from the model.
    expect(toolToAction("generate_band", { genre: "  ", seed: 7 })).toEqual({ type: "generateBand" });
    expect(toolToAction("generate_template", { alphabet: 3, count: 5, home: "a", max_run: 2, bars: 8, bpm: 96, name: "Ballad" })).toEqual({
      type: "generateTemplate",
      name: "Ballad",
      alphabet: 3,
      count: 5,
      home: "a",
      maxRun: 2,
      bars: 8,
      bpm: 96,
    });
    // null is how a model spells "no opinion"; it must not arrive as bars: 0.
    expect(toolToAction("generate_template", { bars: null, count: "4" })).toEqual({ type: "generateTemplate", count: 4 });
    // A genre has the form written for it; a blank one lays one out like no genre at all.
    expect(toolToAction("generate_template", { genre: "bossa nova", bars: 8 })).toEqual({ type: "generateTemplate", genre: "bossa nova", bars: 8 });
    expect(toolToAction("generate_template", { genre: " " })).toEqual({ type: "generateTemplate" });
  });

  test("deleting from a library is in no list at all: mate adds, the drummer removes", () => {
    // The mirror of the download rule. A delete is irreversible — the record file is unlinked, no
    // trash, no undo — and the app gates it behind a two-click confirm a brain tool would skip.
    for (const ctx of [
      { songTools: true, hasSong: true, libraryTools: true },
      { songTools: true, hasSong: false, libraryTools: true },
      { songTools: false, hasSong: true, libraryTools: false },
      { songTools: false, hasSong: false },
    ]) {
      // Anything naming a band or a template; `remove_part` is a song part and not one of these.
      const libraryish = names(ctx).filter((n) => /band|template/.test(n));
      expect(libraryish.filter((n) => /delete|remove/.test(n))).toEqual([]);
    }
  });
});
