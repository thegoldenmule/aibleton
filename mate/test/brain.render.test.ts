import { describe, expect, test } from "bun:test";
import type { ClipRef } from "@aibleton/protocol";
import { renderInput, renderSelection } from "../src/intelligence/brain/anthropic.ts";
import type { BrainInput } from "../src/intelligence/brain/types.ts";
import { songDigest } from "../src/songwriting/digest.ts";
import { setPlacement } from "../src/songwriting/edit.ts";
import { makeSession } from "./helpers/fakes.ts";
import { fixtureSong } from "./helpers/song.ts";

const input = (over: Partial<BrainInput> = {}): BrainInput => ({
  snapshot: makeSession(),
  history: [],
  trigger: "userRequest",
  userText: "make this sparser",
  ...over,
});

describe("renderSelection", () => {
  test("a live clip is written out with the tool arguments and where it sits in the song", async () => {
    const song = await fixtureSong();
    const digest = songDigest(song);
    // Form is a8 b8 a8 b8: occurrence 2 is the second `a`, bars 17-24.
    const ref: ClipRef = { partId: "bass-p", occurrence: 2, slotId: "bass-p:a" };
    const text = renderSelection([ref], digest);
    expect(text).toContain('Selected clips (1, in the order clicked; "this"/"these" mean them):');
    expect(text).toContain("1. slot_id=bass-p:a part_id=bass-p occurrence=2");
    expect(text).toContain("p bass (bass)");
    expect(text).toContain("section a #2 of 2");
    expect(text).toContain("bars 17-24");
    expect(text).toMatch(/\d+-bar loop/);
    expect(text).toContain("pick: none yet (0 candidates)");
    // The trailer: what a pick reaches, what a rest reaches, where the pack/bpm/key are.
    expect(text).toContain("pick_slot");
    expect(text).toContain("every occurrence of that section");
    expect(text).toContain("set_placement(part_id, occurrence, false)");
    expect(text).toContain("get_slot_candidates");
    expect(text).not.toContain("no longer in the song");
  });

  test("a picked slot names the file", async () => {
    const song = await fixtureSong();
    const slot = song.plan.slots.find((s) => s.id === "drums-kit:b")!;
    slot.candidates = [{ uuid: "u1", fileName: "break_98_Dm.wav", url: "", bpm: 98, key: null, durationSec: null, bars: 4, pack: "P", tags: [], score: 1 }];
    slot.pickedUuid = "u1";
    const text = renderSelection([{ partId: "drums-kit", occurrence: 1, slotId: "drums-kit:b" }], songDigest(song));
    expect(text).toContain("kit (drums), section b #1 of 2, bars 9-16");
    expect(text).toContain("pick: break_98_Dm.wav (1 candidate)");
  });

  test("several refs keep click order and are numbered", async () => {
    const digest = songDigest(await fixtureSong());
    const text = renderSelection(
      [
        { partId: "guitar-strat", occurrence: 3, slotId: "guitar-strat:b" },
        { partId: "drums-kit", occurrence: 0, slotId: "drums-kit:a" },
      ],
      digest,
    );
    expect(text).toContain("Selected clips (2,");
    expect(text.indexOf("1. slot_id=guitar-strat:b")).toBeLessThan(text.indexOf("2. slot_id=drums-kit:a"));
  });

  test("a ref the song has moved on from is named stale, not dropped", async () => {
    const song = await fixtureSong();
    const rested = setPlacement(song, "bass-p", 1, false);
    const digest = songDigest(rested);
    const text = renderSelection([{ partId: "bass-p", occurrence: 1, slotId: "bass-p:b" }], digest);
    expect(text).toContain("1. slot_id=bass-p:b part_id=bass-p occurrence=1 — no longer in the song");
    expect(text).toContain("say so rather than acting on it");
    // An unknown part, an occurrence past the form, a slot that is not this part's: all stale.
    expect(renderSelection([{ partId: "keys-rhodes", occurrence: 0, slotId: "keys-rhodes:a" }], digest)).toContain("no longer in the song");
    expect(renderSelection([{ partId: "drums-kit", occurrence: 9, slotId: "drums-kit:a" }], digest)).toContain("no longer in the song");
    expect(renderSelection([{ partId: "drums-kit", occurrence: 0, slotId: "bass-p:a" }], digest)).toContain("no longer in the song");
    // With no song at all every ref is stale, and the block still says what was selected.
    expect(renderSelection([{ partId: "drums-kit", occurrence: 0, slotId: "drums-kit:a" }])).toContain("no longer in the song");
  });

  test("an explicit kind:\"clip\" reads exactly like no kind at all", async () => {
    const digest = songDigest(await fixtureSong());
    const bare = renderSelection([{ partId: "bass-p", occurrence: 2, slotId: "bass-p:a" }], digest);
    const explicit = renderSelection([{ partId: "bass-p", occurrence: 2, slotId: "bass-p:a", kind: "clip" }], digest);
    expect(explicit).toBe(bare);
    expect(bare).not.toContain("a rest is an empty cell");
  });

  test("a selected rest is written out with where it sits and what set_placement would bring in", async () => {
    const song = await fixtureSong();
    const rested = setPlacement(song, "bass-p", 1, false);
    const digest = songDigest(rested);
    const ref: ClipRef = { partId: "bass-p", occurrence: 1, slotId: "bass-p:b", kind: "rest" };
    const text = renderSelection([ref], digest);
    expect(text).toContain('Selected clips (1, in the order clicked; "this"/"these" mean them; a rest is an empty cell the drummer clicked):');
    expect(text).toContain("1. slot_id=bass-p:b part_id=bass-p occurrence=1 — rests here (no clip): p bass (bass), section b #1 of 2, bars 9-16.");
    expect(text).toContain("set_placement(part_id, occurrence, true) brings p bass in for this occurrence");
    // The other `b` still plays, so the slot exists and the rest would share its pick.
    expect(text).toContain("it would play bass-p:b's pick (none yet), shared with every b");
    expect(text).toContain('"fill these"');
    expect(text).not.toContain("no longer in the song");
  });

  test("a rest whose slot is gone says set_placement will make it", async () => {
    const song = await fixtureSong();
    const rested = setPlacement(setPlacement(song, "bass-p", 1, false), "bass-p", 3, false);
    const digest = songDigest(rested);
    expect(digest.slots.some((s) => s.id === "bass-p:b")).toBe(false);
    const text = renderSelection([{ partId: "bass-p", occurrence: 3, slotId: "bass-p:b", kind: "rest" }], digest);
    expect(text).toContain("rests here (no clip): p bass (bass), section b #2 of 2, bars 25-32");
    expect(text).toContain("no slot yet: set_placement makes bass-p:b and searches Splice for it");
  });

  test("a rest the part has since filled is stale in its own words, not dropped", async () => {
    const digest = songDigest(await fixtureSong());
    const text = renderSelection([{ partId: "bass-p", occurrence: 1, slotId: "bass-p:b", kind: "rest" }], digest);
    expect(text).toContain("1. slot_id=bass-p:b part_id=bass-p occurrence=1 — selected as a rest, but p bass now plays here");
    expect(text).toContain("say so rather than resting or re-adding it");
    expect(text).not.toContain("rests here (no clip)");
  });

  test("a rest with no part, no occurrence, the wrong slot id or no song is stale like a clip", async () => {
    const song = await fixtureSong();
    const digest = songDigest(setPlacement(song, "bass-p", 1, false));
    expect(renderSelection([{ partId: "keys-rhodes", occurrence: 1, slotId: "keys-rhodes:b", kind: "rest" }], digest)).toContain("no longer in the song");
    expect(renderSelection([{ partId: "bass-p", occurrence: 9, slotId: "bass-p:b", kind: "rest" }], digest)).toContain("no longer in the song");
    expect(renderSelection([{ partId: "bass-p", occurrence: 1, slotId: "bass-p:a", kind: "rest" }], digest)).toContain("no longer in the song");
    expect(renderSelection([{ partId: "bass-p", occurrence: 1, slotId: "bass-p:b", kind: "rest" }])).toContain("no longer in the song");
  });
});

describe("renderInput with a selection", () => {
  test("the selection block follows the context and the context line never dumps the array", async () => {
    const digest = songDigest(await fixtureSong());
    const selection: ClipRef[] = [{ partId: "bass-p", occurrence: 0, slotId: "bass-p:a" }];
    const text = renderInput(input({ song: digest, context: { page: "song", selection } }));
    expect(text).toContain("- page: song");
    expect(text).not.toContain("- selection:");
    expect(text).not.toContain(JSON.stringify(selection));
    expect(text).toContain("Selected clips (1,");
    expect(text.indexOf("Where the drummer is looking:")).toBeLessThan(text.indexOf("Selected clips (1,"));
  });

  test("no selection means no block", async () => {
    const digest = songDigest(await fixtureSong());
    expect(renderInput(input({ song: digest, context: { page: "song" } }))).not.toContain("Selected clips");
    expect(renderInput(input({ song: digest }))).not.toContain("Selected clips");
  });

  test("history remembers that a past request had clips selected, but not which", async () => {
    const digest = songDigest(await fixtureSong());
    const selection: ClipRef[] = [
      { partId: "bass-p", occurrence: 0, slotId: "bass-p:a" },
      { partId: "bass-p", occurrence: 2, slotId: "bass-p:a" },
    ];
    const text = renderInput(
      input({
        song: digest,
        history: [
          {
            at: 1,
            command: { id: "c1", at: 1, source: "api", type: "userRequest", text: "swap these", context: { page: "song", selection } },
            decision: { message: "done", actions: [] },
          },
          { at: 2, command: { id: "c2", at: 2, source: "api", type: "userRequest", text: "thanks", context: { page: "song" } } },
        ],
      }),
    );
    expect(text).toContain("- user: swap these (with 2 clips selected)");
    expect(text).toMatch(/- user: thanks\s*$/m);
    expect(text).not.toContain("- user: thanks (with");
    expect(text).not.toContain("Selected clips");
  });
});
