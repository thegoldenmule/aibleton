import { describe, expect, test } from "bun:test";
import type { Activity, MateEvent } from "@aibleton/protocol";
import { ManualClock } from "../src/core/clock.ts";
import { EventBus } from "../src/core/events.ts";
import { Mailbox } from "../src/core/mailbox.ts";
import { StateStore } from "../src/core/state.ts";
import { silentLogger } from "../src/log.ts";
import { ScriptedBrain } from "../src/intelligence/brain/scripted.ts";
import type { Decision } from "../src/intelligence/brain/types.ts";
import { AgentLoop } from "../src/intelligence/loop.ts";
import { FakeAbleton, FakeSplice } from "./helpers/fakes.ts";
import { denseBriefer, fixtureSong } from "./helpers/song.ts";
import { seedLibrary, songServiceHarness } from "./helpers/song-service.ts";

/** `restore` runs before `loop.start()`, exactly as boot orders it. */
function harness(script: Decision[] | ScriptedBrain = [], tickMs = 0, restore?: (store: StateStore) => void) {
  const clock = new ManualClock(1_000);
  const events = new EventBus<MateEvent>();
  const store = new StateStore(events);
  const mailbox = new Mailbox();
  const ableton = new FakeAbleton();
  const splice = new FakeSplice();
  const brain = script instanceof ScriptedBrain ? script : new ScriptedBrain(script);
  restore?.(store);
  const loop = new AgentLoop({ clock, mailbox, store, brain, ableton, splice, log: silentLogger, options: { tickMs, retryBaseMs: 100 } });
  loop.start();
  return { clock, events, store, mailbox, ableton, splice, brain, loop };
}

describe("AgentLoop", () => {
  test("resuming a session touches neither port and calls no brain", async () => {
    const song = await fixtureSong();
    const h = harness([], 0, (store) => {
      // What a boot restore leaves behind: folded in, emitting nothing.
      store.restore([
        { type: "transcript.appended", entry: { id: "tx_1", at: 1, role: "user", kind: "request", text: "something funky", fields: [] } },
        { type: "goal.changed", goal: "keep time at 120" },
        { type: "song.changed", song },
      ]);
    });
    await h.loop.settle();

    // Resume restores mate's own picture and nothing else. Live is the drummer's.
    expect(h.ableton.calls).toEqual([]);
    expect(h.splice.calls).toEqual([]);
    expect(h.brain.calls).toHaveLength(0);
    expect(h.loop.phase()).toBe("idle");

    const ctx = h.loop.machineState().ctx;
    expect(ctx.goal).toBe("keep time at 120");
    expect(ctx.userText).toBe("something funky");
    expect(ctx.song?.id).toBe(song.id);

    // contextRestored is not recorded, so the journal gains no command row per restart...
    expect(h.events.ofType("command.received")).toEqual([]);
    // ...and `lastGoal` was seeded with it, so `sync()` has nothing to announce either.
    expect(h.events.ofType("goal.changed")).toEqual([]);
  });

  test("round trip: userRequest -> snapshot -> brain -> setTempo applied -> idle", async () => {
    const h = harness([{ message: "Setting 120.", actions: [{ type: "setTempo", bpm: 120 }] }]);
    h.loop.submit({ type: "userRequest", text: "120 bpm" }, "api");
    await h.loop.settle();

    expect(h.loop.phase()).toBe("idle");
    expect(h.ableton.callsOf("setTempo")).toEqual([{ method: "setTempo", args: [120], ctx: { userPrompt: "120 bpm" } }]);
    expect(h.brain.calls).toHaveLength(1);
    expect(h.brain.calls[0]?.userText).toBe("120 bpm");
    expect(h.events.ofType("message").map((e) => e.text)).toEqual(["Setting 120."]);
    const applied = h.events.ofType("action.applied");
    expect(applied).toMatchObject([{ action: "setTempo", ok: true, detail: "120 bpm" }]);
    // Tied to the turn that decided on it, so the app can match it to the activity it is watching.
    expect(applied[0]!.requestId).toBe(h.events.ofType("activity.changed")[0]!.activity!.requestId);
    expect(h.store.snapshot().lastMessage).toBe("Setting 120.");
    // After acting, the loop refreshed the snapshot again so the store sees the new tempo.
    expect(h.store.getDaw()?.transport.tempo).toBe(120);
    expect(h.ableton.callsOf("getSnapshot").length).toBeGreaterThanOrEqual(2);
    const phases = h.events.ofType("phase.changed").map((e) => e.phase);
    expect(phases).toEqual(["observing", "deciding", "acting", "idle", "observing", "idle"]);
  });

  test("cancel while the brain hangs applies no actions", async () => {
    const brain = new ScriptedBrain([{ message: "late", actions: [{ type: "setTempo", bpm: 200 }] }]);
    brain.hold();
    const h = harness(brain);
    h.loop.submit({ type: "userRequest", text: "go" }, "api");
    await new Promise((r) => setTimeout(r, 0));
    expect(h.loop.phase()).toBe("deciding");
    expect(brain.pendingCount()).toBe(1);

    h.loop.submit({ type: "cancel" }, "api");
    expect(h.loop.phase()).toBe("idle");
    brain.release();
    await h.loop.settle();

    expect(h.ableton.callsOf("setTempo")).toEqual([]);
    expect(h.loop.phase()).toBe("idle");
    expect(h.events.ofType("cancelled")).toHaveLength(1);
  });

  test("a second request while the brain is busy is answered after the first, not spun on the stack", async () => {
    const brain = new ScriptedBrain([
      { message: "first", actions: [] },
      { message: "second", actions: [] },
    ]);
    brain.hold();
    const h = harness(brain);
    h.loop.submit({ type: "userRequest", text: "one" }, "api");
    await new Promise((r) => setTimeout(r, 0));
    expect(h.loop.phase()).toBe("deciding");

    // Before the deferral this re-enqueued itself inside the synchronous drain and hung the runner.
    h.loop.submit({ type: "userRequest", text: "two" }, "api");
    expect(h.brain.calls).toHaveLength(1);
    expect(h.mailbox.size()).toBe(0);
    expect(h.loop.machineState().ctx.deferred).toHaveLength(1);

    brain.release();
    await h.loop.settle();

    expect(h.brain.calls.map((c) => c.userText)).toEqual(["one", "two"]);
    expect(h.events.ofType("message").map((e) => e.text)).toEqual(["first", "second"]);
    // The replayed envelope keeps its id, so the request is recorded once.
    expect(h.store.recentCommands().filter((c) => c.type === "userRequest")).toHaveLength(2);
    expect(h.loop.phase()).toBe("idle");
    expect(h.loop.machineState().ctx.deferred).toEqual([]);
  });

  test("the brain thinking is an activity, and it is gone by the time the turn ends", async () => {
    const brain = new ScriptedBrain([{ message: "ok", actions: [] }]);
    brain.hold();
    const h = harness(brain);
    h.loop.submit({ type: "userRequest", text: "120 bpm" }, "api");
    await new Promise((r) => setTimeout(r, 0));

    // The brain can take half a minute; this is what the app shows in the meantime.
    expect(h.store.getActivity()).toMatchObject({ kind: "think", request: "120 bpm", cancellable: true, fraction: null });
    expect(h.store.snapshot().activity?.message).toBe("thinking it over");

    brain.release();
    await h.loop.settle();
    expect(h.store.getActivity()).toBeNull();
    expect(h.events.ofType("activity.changed").at(-1)?.activity).toBeNull();
  });

  test("what is waiting is published, and empties as each one is answered", async () => {
    const brain = new ScriptedBrain([
      { message: "first", actions: [] },
      { message: "second", actions: [] },
    ]);
    brain.hold();
    const h = harness(brain);
    h.loop.submit({ type: "userRequest", text: "one" }, "api");
    await new Promise((r) => setTimeout(r, 0));
    h.loop.submit({ type: "userRequest", text: "two" }, "api");

    // The drummer can see what is waiting instead of guessing whether the message landed.
    expect(h.store.snapshot().queued.map((c) => c.summary)).toEqual(["two"]);
    expect(h.events.ofType("queue.changed").at(-1)?.queued.map((c) => c.summary)).toEqual(["two"]);

    brain.release();
    await h.loop.settle();
    expect(h.loop.machineState().ctx.deferred).toEqual([]);
    expect(h.store.snapshot().queued).toEqual([]);
    expect(h.events.ofType("queue.changed").at(-1)?.queued).toEqual([]);
  });

  test("followUp with 500ms delay fires at 500, not 499", async () => {
    const h = harness([
      { message: "first", actions: [], followUp: { cmd: { type: "userRequest", text: "check in" }, delayMs: 500 } },
      { message: "second", actions: [] },
    ]);
    h.loop.submit({ type: "userRequest", text: "start" }, "api");
    await h.loop.settle();
    expect(h.brain.calls).toHaveLength(1);

    h.clock.advance(499);
    await h.loop.settle();
    expect(h.brain.calls).toHaveLength(1);

    h.clock.advance(1);
    await h.loop.settle();
    expect(h.brain.calls).toHaveLength(2);
    expect(h.brain.calls[1]?.userText).toBe("check in");
  });

  test("brain failure retries after backoff then succeeds", async () => {
    const brain = new ScriptedBrain([{ message: "ok now", actions: [] }]);
    brain.rejectNext(new Error("boom"));
    const h = harness(brain);
    h.loop.submit({ type: "userRequest", text: "x" }, "api");
    await h.loop.settle();
    expect(h.loop.phase()).toBe("error");
    h.clock.advance(100);
    await h.loop.settle();
    expect(h.loop.phase()).toBe("idle");
    expect(h.store.snapshot().lastMessage).toBe("ok now");
  });

  test("timer ticks are re-armed and coalesced", async () => {
    const h = harness([], 1000);
    h.clock.advance(3000);
    await h.loop.settle();
    const ticks = h.store.recentCommands().filter((c) => c.type === "tick");
    expect(ticks).toHaveLength(3);
    // Ticks only observe: with no goal set they refresh the snapshot and never call the brain.
    expect(h.brain.calls).toHaveLength(0);
    expect(h.store.getDaw()).not.toBeNull();
    expect(h.loop.phase()).toBe("idle");
  });

  test("stop clears the tick timer", async () => {
    const h = harness([], 1000);
    await h.loop.stop();
    expect(h.clock.pending()).toBe(0);
  });
});

describe("AgentLoop song digest", () => {
  test("a song saved while the loop runs reaches the next brain call, and never the command log", async () => {
    const h = harness([{ message: "ok", actions: [] }]);
    const song = await fixtureSong();
    h.store.setSong(song);

    h.loop.submit({ type: "userRequest", text: "make the b section sparser" }, "api");
    await h.loop.settle();

    expect(h.brain.calls[0]?.song?.id).toBe(song.id);
    expect(h.brain.calls[0]?.song?.tracks.map((t) => t.partId)).toEqual(["drums-kit", "bass-p", "guitar-strat"]);
    // A resolve saves once per slot: those must not each become a row in the log or an SSE event.
    expect(h.store.recentCommands().map((c) => c.type)).not.toContain("songChanged");
    expect(h.events.ofType("command.received").map((e) => e.command.type)).not.toContain("songChanged");
  });

  test("a song activated before start() is still the active one", async () => {
    const clock = new ManualClock(1_000);
    const events = new EventBus<MateEvent>();
    const store = new StateStore(events);
    const song = await fixtureSong();
    store.setSong(song); // nobody is listening yet
    const brain = new ScriptedBrain([{ message: "ok", actions: [] }]);
    const loop = new AgentLoop({
      clock,
      mailbox: new Mailbox(),
      store,
      brain,
      ableton: new FakeAbleton(),
      splice: new FakeSplice(),
      log: silentLogger,
      options: { tickMs: 0 },
    });
    loop.start();

    loop.submit({ type: "userRequest", text: "what have we got" }, "api");
    await loop.settle();
    expect(brain.calls[0]?.song?.id).toBe(song.id);
  });

  test("clearing the active song takes it out of the input again", async () => {
    const h = harness([
      { message: "one", actions: [] },
      { message: "two", actions: [] },
    ]);
    h.store.setSong(await fixtureSong());
    h.loop.submit({ type: "userRequest", text: "first" }, "api");
    await h.loop.settle();

    h.store.setSong(null);
    h.loop.submit({ type: "userRequest", text: "second" }, "api");
    await h.loop.settle();

    expect(h.brain.calls[0]?.song).toBeDefined();
    expect(h.brain.calls[1]?.song).toBeUndefined();
  });

  test("stop() unsubscribes: a later save cannot wake the loop", async () => {
    const h = harness();
    await h.loop.stop();
    h.store.setSong(await fixtureSong());
    expect(h.mailbox.size()).toBe(0);
  });
});

describe("AgentLoop song actions", () => {
  /** A loop and a `SongService` over the same store and clock, the way `index.ts` wires them. */
  async function songHarness(script: Decision[]) {
    const sh = songServiceHarness({ briefer: denseBriefer() });
    await seedLibrary(sh);
    const brain = new ScriptedBrain(script);
    const loop = new AgentLoop({
      clock: sh.clock,
      mailbox: new Mailbox(),
      store: sh.store,
      brain,
      ableton: new FakeAbleton(),
      splice: new FakeSplice(),
      songs: sh.service,
      log: silentLogger,
      options: { tickMs: 0 },
    });
    loop.start();
    return { ...sh, brain, loop };
  }

  test("compose and an edit of it in one turn, and the digest that follows carries the edit", async () => {
    const h = await songHarness([
      {
        message: "Writing you something dusty.",
        actions: [
          { type: "composeSong", text: "something dusty and funky" },
          // Applied after the compose, against the song it just made: `requireActive()` is read
          // when the action runs, not when the brain decided on it.
          { type: "setPlacement", partId: "bass-p", occurrence: 1, plays: false },
        ],
      },
      { message: "Sparser now.", actions: [] },
    ]);

    h.loop.submit({ type: "userRequest", text: "something dusty and funky, bass out of the second bit" }, "api");
    await h.loop.settle();

    const song = h.store.getSong();
    expect(song).not.toBeNull();
    expect(h.loop.phase()).toBe("idle");
    const applied = h.events.ofType("action.applied");
    expect(applied.map((e) => e.ok)).toEqual([true, true]);
    expect(applied[0]?.detail).toMatch(/^“.+”: 3 parts, \d+\/\d+ slots with sounds$/);
    expect(applied[1]?.detail).toBe("bass-p rests in occurrence 1");

    // The compose queued no resolve of its own: the service already searched Splice.
    expect(song!.plan.slots.some((s) => s.candidates.length > 0)).toBe(true);

    // Second turn: the brain is told about the song, with the rest already in it.
    h.loop.submit({ type: "userRequest", text: "how does that look" }, "api");
    await h.loop.settle();
    const digest = h.brain.calls[1]?.song;
    expect(h.brain.calls[0]?.song).toBeUndefined();
    expect(digest?.id).toBe(song!.id);
    expect(digest?.tracks.find((t) => t.partId === "bass-p")?.plays).toBe("0, 2-3");
  });

  test("a part out and a part in, in one turn: the new part is searched, the rest of the song is left alone", async () => {
    const h = await songHarness([
      { message: "Here you go.", actions: [{ type: "composeSong", text: "funky" }] },
      {
        message: "Swapping the guitar for keys.",
        actions: [
          { type: "removePart", partId: "guitar-strat" },
          { type: "addPart", role: "keys", name: "Rhodes", brief: "warm rhodes chords", occurrences: [1, 3] },
        ],
      },
    ]);
    h.loop.submit({ type: "userRequest", text: "funky" }, "api");
    await h.loop.settle();
    const before = h.store.getSong()!;
    const picksBefore = new Map(before.plan.slots.map((s) => [s.id, s.pickedUuid]));

    h.loop.submit({ type: "userRequest", text: "lose the guitar, give me keys in the b sections" }, "api");
    await h.loop.settle();
    expect(h.loop.phase()).toBe("idle");
    const applied = h.events.ofType("action.applied").slice(1);
    expect(applied.map((e) => e.ok)).toEqual([true, true]);
    expect(applied[0]?.detail).toBe("dropped guitar-strat, 2 parts left");
    expect(applied[1]?.detail).toMatch(/^added Rhodes \(keys\) as keys-rhodes: \d\/1 slots with sounds$/);

    const after = h.store.getSong()!;
    expect(after.plan.tracks.map((t) => t.partId)).toEqual(["drums-kit", "bass-p", "keys-rhodes"]);
    expect(after.plan.placements.filter((p) => p.partId === "keys-rhodes").map((p) => p.occurrence)).toEqual([1, 3]);
    // The other slots kept their picks: only the new part's slot was searched.
    for (const slot of after.plan.slots.filter((s) => s.partId !== "keys-rhodes")) expect(slot.pickedUuid).toBe(picksBefore.get(slot.id)!);
    expect(h.store.getActivity()).toBeNull();
  });

  test("clearing the active song takes the plan away from the brain and puts compose back on the table", async () => {
    const h = await songHarness([
      { message: "Here you go.", actions: [{ type: "composeSong", text: "funky" }] },
      { message: "Gone.", actions: [{ type: "clearActiveSong" }] },
      { message: "What next?", actions: [] },
    ]);
    h.loop.submit({ type: "userRequest", text: "write me something" }, "api");
    await h.loop.settle();
    const name = h.store.getSong()?.name;

    h.loop.submit({ type: "userRequest", text: "scrap it" }, "api");
    await h.loop.settle();
    expect(h.store.getSong()).toBeNull();
    expect(h.events.ofType("action.applied").at(-1)?.detail).toBe(`put “${name}” away`);

    h.loop.submit({ type: "userRequest", text: "still there?" }, "api");
    await h.loop.settle();
    expect(h.brain.calls[2]?.song).toBeUndefined();
  });

  test("undo and redo are one step each, the digest says what the next undo would take back, and an empty stack is a sentence", async () => {
    const h = await songHarness([
      { message: "Here you go.", actions: [{ type: "composeSong", text: "funky" }] },
      { message: "Resting the bass.", actions: [{ type: "setPlacement", partId: "bass-p", occurrence: 1, plays: false }] },
      { message: "Back it comes.", actions: [{ type: "undoSong" }] },
      { message: "And out again.", actions: [{ type: "redoSong" }, { type: "redoSong" }] },
      { message: "Nothing left to take back.", actions: [{ type: "undoSong" }, { type: "undoSong" }] },
    ]);
    h.loop.submit({ type: "userRequest", text: "funky" }, "api");
    await h.loop.settle();
    const composed = h.store.getSong()!;
    const bassIn = () => h.store.getSong()!.plan.placements.filter((p) => p.partId === "bass-p").map((p) => p.occurrence);

    h.loop.submit({ type: "userRequest", text: "bass out of the second bit" }, "api");
    await h.loop.settle();
    expect(bassIn()).toEqual([0, 2, 3]);
    expect(h.store.getSongHistory()?.undo.map((e) => e.label)).toEqual(["resting bass-p in 2"]);

    h.loop.submit({ type: "userRequest", text: "undo that" }, "api");
    await h.loop.settle();
    // The brain deciding on the undo had already been told what it would take back.
    expect(h.brain.calls[2]?.song?.history).toEqual({ undo: 1, redo: 0, last: "resting bass-p in 2" });
    expect(h.events.ofType("action.applied").at(-1)?.detail).toBe("undid resting bass-p in 2");
    expect(h.store.getSong()!.plan.placements).toEqual(composed.plan.placements);

    h.loop.submit({ type: "userRequest", text: "no, put it back" }, "api");
    await h.loop.settle();
    expect(h.brain.calls[3]?.song?.history).toEqual({ undo: 0, redo: 1, last: null });
    // The second redo has nothing to do: a sentence, not a failed set.
    expect(h.events.ofType("action.applied").slice(-2).map((e) => [e.ok, e.detail])).toEqual([
      [true, "redid resting bass-p in 2"],
      [true, "nothing to redo"],
    ]);
    expect(bassIn()).toEqual([0, 2, 3]);
    expect(h.loop.phase()).toBe("idle");

    h.loop.submit({ type: "userRequest", text: "undo twice" }, "api");
    await h.loop.settle();
    expect(h.events.ofType("action.applied").slice(-2).map((e) => e.detail)).toEqual(["undid resting bass-p in 2", "nothing to undo"]);
    expect(h.loop.phase()).toBe("idle");
    expect(h.store.getActivity()).toBeNull();
  });

  test("a compose the loop runs is one cancellable activity, gone by the end of the turn", async () => {
    const h = await songHarness([{ message: "Writing you something dusty.", actions: [{ type: "composeSong", text: "something dusty and funky" }] }]);
    const seen: (Activity | null)[] = [];
    h.events.subscribe((e) => {
      if (e.type === "activity.changed") seen.push(e.activity);
    });

    h.loop.submit({ type: "userRequest", text: "write me something dusty" }, "api");
    await h.loop.settle();

    const kinds = seen.map((a) => a?.kind ?? null);
    expect(kinds[0]).toBe("think");
    expect(kinds).toContain("compose");
    expect(kinds.at(-1)).toBeNull();
    const composing = seen.find((a) => a?.kind === "compose")!;
    // The loop owns it, so `cancel` really would stop it, and it carries the turn's request id —
    // which is also on every action.applied the app sees for this turn.
    expect(composing.cancellable).toBe(true);
    expect(composing.requestId).toBe(seen[0]!.requestId);
    expect(h.events.ofType("action.applied").at(-1)?.requestId).toBe(composing.requestId);
    expect(h.store.getActivity()).toBeNull();
    expect(h.store.snapshot().activity).toBeNull();
  });

  test("a song action with no library fails the set instead of silently doing nothing", async () => {
    const h = harness([{ message: "ok", actions: [{ type: "resolveSong" }] }]);
    h.store.setSong(await fixtureSong()); // a song to act on, but this loop was built without the service
    h.loop.submit({ type: "userRequest", text: "find sounds" }, "api");
    await h.loop.settle();
    expect(h.loop.phase()).toBe("error");
    expect(h.events.ofType("action.applied").at(-1)).toMatchObject({ ok: false, detail: expect.stringContaining("no song library") });
  });
});

describe("AgentLoop track ownership", () => {
  test("a fire_clip on the drummer's track never reaches the port; one on a [mate] track does", async () => {
    // The fake's only track is "Drums", the drummer's. Add one of mate's beside it.
    const h = harness([{ message: "Going.", actions: [{ type: "fireClip", track: 0, slot: 0 }, { type: "fireClip", track: 1, slot: 0 }] }]);
    const drums = h.ableton.session.tracks[0]!;
    h.ableton.session = { ...h.ableton.session, tracks: [drums, { ...drums, index: 1, name: "Bass [mate]" }] };
    h.loop.submit({ type: "userRequest", text: "play it" }, "api");
    await h.loop.settle();

    expect(h.ableton.callsOf("fireClip").map((c) => c.args)).toEqual([[1, 0]]);
    expect(h.events.ofType("message").at(-1)?.text).toContain("I left one thing alone (fireClip on track 0)");
    // Nothing mate does writes music: the port has no method for it any more, so the only calls a
    // turn can make are the look and the launch.
    expect(new Set(h.ableton.calls.map((c) => c.method))).toEqual(new Set(["getSnapshot", "fireClip"]));
  });

  test("a delete_track on the drummer's track never reaches the port; one on a [mate] track does", async () => {
    const h = harness([{ message: "Clearing up.", actions: [{ type: "deleteTrack", track: 0 }, { type: "deleteTrack", track: 1 }] }]);
    const drums = h.ableton.session.tracks[0]!;
    h.ableton.session = { ...h.ableton.session, tracks: [drums, { ...drums, index: 1, name: "old keys [mate]" }] };
    h.loop.submit({ type: "userRequest", text: "get rid of it" }, "api");
    await h.loop.settle();

    expect(h.ableton.callsOf("deleteTrack").map((c) => c.args)).toEqual([[1]]);
    expect(h.events.ofType("message").at(-1)?.text).toContain("I left one thing alone (deleteTrack on track 0)");
  });
});
