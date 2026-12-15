import { describe, expect, test } from "bun:test";
import type Anthropic from "@anthropic-ai/sdk";
import { AnthropicBrain, renderInput, renderLinkedSounds, withLinkedSound, type LinkedSound } from "../src/intelligence/brain/anthropic.ts";
import { demoScript } from "../src/intelligence/brain/index.ts";
import type { BrainInput, ToolRead } from "../src/intelligence/brain/types.ts";
import { linkedSoundAnswer } from "../src/intelligence/effects.ts";
import { LinkedSoundError } from "../src/songwriting/service.ts";
import { silentLogger } from "../src/log.ts";
import type { Sound } from "../src/ports/splice/types.ts";
import { FakeAbleton, FakeSplice, makeSession } from "./helpers/fakes.ts";

const HASH = "c25391e1492d01ef0889bca60f342b7dd69b18512c1dd24a6c5b8522fe54f58c";
const LINK = `https://splice.com/sounds/sample/${HASH}/origin-sound-rnb-soul-rnb-neo-soul-sample`;
const ORIGIN: Sound = {
  uuid: "59f4bc17-1008-42f3-805d-85db907c2e01",
  fileName: "OS_UMS_133_songstarter_closure_C#m.wav",
  bpm: 133,
  key: { root: "C#", mode: "minor" },
  durationSec: 14.4,
  type: "loop",
  pack: "Origin Sound",
  packTitle: "under my skin - soulful rnb",
  tags: ["soul", "rnb", "neo soul", "songstarters"],
  url: `https://splice.com/sounds/sample/${HASH}/os-ums-133-songstarter-closure-c-m-wav`,
};

const input = (over: Partial<BrainInput> = {}): BrainInput => ({
  snapshot: makeSession(),
  history: [],
  trigger: "userRequest",
  userText: `I want a song based on ${LINK}`,
  ...over,
});

describe("renderLinkedSounds", () => {
  test("says what the link is — one sound, its tempo, key, bars, label and pack — and how to build on it", () => {
    const text = renderLinkedSounds([{ url: LINK, sound: ORIGIN }]);
    expect(text).toContain("Linked Splice sounds");
    expect(text).toContain(`1. ${LINK} — one sound: OS_UMS_133_songstarter_closure_C#m.wav`);
    expect(text).toContain("loop, 133 bpm, C# minor, 8 bars, 14.4s");
    expect(text).toContain('label Origin Sound, pack "under my skin - soulful rnb"');
    expect(text).toContain("tags: soul, rnb, neo soul, songstarters");
    expect(text).toContain("based_on");
  });

  test("a link that could not be read is named as such, with no guess", () => {
    const text = renderLinkedSounds([{ url: LINK, sound: null, error: "HTTP 503" }]);
    expect(text).toContain("could not be read (HTTP 503)");
    expect(text).toContain("ask for the file name");
  });

  test("renderInput puts the block right after the drummer's words, and only when there are links", () => {
    const text = renderInput(input(), [{ url: LINK, sound: ORIGIN }]);
    expect(text.indexOf("Drummer says:")).toBeLessThan(text.indexOf("Linked Splice sounds"));
    expect(text.indexOf("Linked Splice sounds")).toBeLessThan(text.indexOf("Session snapshot:"));
    expect(renderInput(input())).not.toContain("Linked Splice sounds");
  });
});

describe("withLinkedSound", () => {
  const read: LinkedSound[] = [{ url: LINK, sound: ORIGIN }];
  test("a compose that forgot the link gets it; one that named its own keeps it", () => {
    expect(withLinkedSound([{ type: "composeSong", text: "neo soul" }], read)).toEqual([{ type: "composeSong", text: "neo soul", basedOn: LINK }]);
    expect(withLinkedSound([{ type: "composeSong", text: "x", basedOn: HASH }], read)).toEqual([{ type: "composeSong", text: "x", basedOn: HASH }]);
    expect(withLinkedSound([{ type: "setTempo", bpm: 90 }], read)).toEqual([{ type: "setTempo", bpm: 90 }]);
  });

  test("a link that could not be read is never backfilled", () => {
    expect(withLinkedSound([{ type: "composeSong", text: "x" }], [{ url: LINK, sound: null, error: "gone" }])).toEqual([{ type: "composeSong", text: "x" }]);
  });
});

type Create = (req: Anthropic.Beta.MessageCreateParams) => Partial<Anthropic.Beta.BetaMessage>;

/** A brain whose model answers from a script, one response per call; the requests are kept. */
function brain(splice: FakeSplice, script: Create[]) {
  const requests: Anthropic.Beta.MessageCreateParams[] = [];
  const client = {
    beta: {
      messages: {
        create: async (req: Anthropic.Beta.MessageCreateParams) => {
          requests.push(structuredClone(req));
          const next = script.shift();
          if (!next) throw new Error("model called more often than scripted");
          return { stop_reason: "end_turn", content: [], ...next(req) };
        },
      },
    },
  } as unknown as Anthropic;
  return { brain: new AnthropicBrain({ client, model: "test", log: silentLogger, ableton: new FakeAbleton(), splice, getSong: () => null }), requests };
}

const firstUserText = (req: Anthropic.Beta.MessageCreateParams) => req.messages[0]!.content as string;

describe("AnthropicBrain and links", () => {
  test("a pasted link is read before the model is called, the read is reported, and the compose is built on it", async () => {
    const splice = new FakeSplice();
    splice.linked.set(LINK, ORIGIN);
    const { brain: b, requests } = brain(splice, [
      // The model composes and, as it once did, paraphrases the link away.
      () => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "compose_song", input: { text: "dusty neo soul around that loop" } } as Anthropic.Beta.BetaToolUseBlock] }),
      () => ({ content: [{ type: "text", text: "Writing it around that loop." } as Anthropic.Beta.BetaTextBlock] }),
    ]);
    const reads: ToolRead[] = [];
    const decision = await b.decide(input(), new AbortController().signal, { onRead: (r) => reads.push(r) });
    expect(firstUserText(requests[0]!)).toContain("one sound: OS_UMS_133_songstarter_closure_C#m.wav");
    expect(reads).toEqual([{ tool: "splice_lookup", args: { url: LINK }, ok: true, detail: ORIGIN.fileName }]);
    expect(decision.actions).toEqual([{ type: "composeSong", text: "dusty neo soul around that loop", basedOn: LINK }]);
  });

  test("splice_lookup runs inline and answers a dead link with a sentence; every read is reported", async () => {
    const splice = new FakeSplice();
    splice.linked.set(HASH, ORIGIN);
    const { brain: b, requests } = brain(splice, [
      () => ({
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "t1", name: "splice_lookup", input: { url: HASH } },
          { type: "tool_use", id: "t2", name: "splice_lookup", input: { url: "https://splice.com/sounds/packs/x/y" } },
        ] as Anthropic.Beta.BetaToolUseBlock[],
      }),
      () => ({ content: [{ type: "text", text: "That one is a songstarter at 133." } as Anthropic.Beta.BetaTextBlock] }),
    ]);
    const reads: ToolRead[] = [];
    const decision = await b.decide(input({ userText: "what's this one?" }), new AbortController().signal, { onRead: (r) => reads.push(r) });
    expect(decision.actions).toEqual([]);
    const results = requests[1]!.messages[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(JSON.parse(results[0]!.content as string)).toMatchObject({ fileName: ORIGIN.fileName, bpm: 133, key: "C# minor", bars: 8, label: "Origin Sound", pack: "under my skin - soulful rnb" });
    expect(results[1]!.content).toContain("ask the drummer for the file name");
    expect(reads.map((r) => [r.tool, r.ok])).toEqual([
      ["splice_lookup", true],
      ["splice_lookup", true],
    ]);
    // No link in the request: nothing was looked up before the model was called.
    expect(firstUserText(requests[0]!)).not.toContain("Linked Splice sounds");
  });

  test("a link Splice cannot answer for is shown as unreadable and nothing is backfilled", async () => {
    const splice = new FakeSplice();
    const { brain: b, requests } = brain(splice, [
      () => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "compose_song", input: { text: "neo soul" } } as Anthropic.Beta.BetaToolUseBlock] }),
      () => ({ content: [] }),
    ]);
    const reads: ToolRead[] = [];
    const decision = await b.decide(input(), new AbortController().signal, { onRead: (r) => reads.push(r) });
    expect(firstUserText(requests[0]!)).toContain("could not be read");
    expect(reads).toEqual([{ tool: "splice_lookup", args: { url: LINK }, ok: false, detail: "Splice has no sample at that link" }]);
    expect(decision.actions).toEqual([{ type: "composeSong", text: "neo soul" }]);
  });
});

describe("when Splice, not the link, is the problem", () => {
  test("an unreadable link is worded as Splice being unreadable, never as a dead link", () => {
    const text = renderLinkedSounds([{ url: LINK, sound: null, error: "Splice's sample page could not be read", failure: "unreadable" }]);
    expect(text).toContain("Splice could not be read just now");
    expect(text).toContain("do not call the link dead");
    expect(text).not.toContain("ask for the file name");
  });

  test("a lookup that throws is unreadable; a cancelled turn is not swallowed as one", async () => {
    const splice = new FakeSplice();
    splice.lookupSound = async () => {
      throw new Error("Splice's sample page could not be read (its layout may have changed)");
    };
    const { brain: b, requests } = brain(splice, [() => ({ content: [] })]);
    await b.decide(input(), new AbortController().signal);
    expect(firstUserText(requests[0]!)).toContain("Splice could not be read just now");

    const ac = new AbortController();
    const slow = new FakeSplice();
    slow.lookupSound = async (_ref, opts) => {
      ac.abort();
      if (opts?.signal?.aborted) throw new Error("aborted");
      return null;
    };
    const cancelled = brain(slow, []);
    await expect(cancelled.brain.decide(input(), ac.signal)).rejects.toThrow("aborted");
    expect(cancelled.requests).toHaveLength(0);
  });

  test("the scripted brain builds on a pasted link too", () => {
    const decision = demoScript()(input()) as { actions: unknown[] };
    expect(decision.actions).toEqual([{ type: "composeSong", text: `I want a song based on ${LINK}`, basedOn: LINK }]);
    expect((demoScript()(input({ userText: "a funk tune" })) as { actions: unknown[] }).actions).toEqual([{ type: "composeSong", text: "a funk tune" }]);
  });

  test("applyOne's answer gives the next step that fits the failure", () => {
    expect(linkedSoundAnswer(new LinkedSoundError(LINK, "HTTP 503", "unavailable"))).toContain("trying again in a minute");
    expect(linkedSoundAnswer(new LinkedSoundError(LINK, "HTTP 503", "unavailable"))).not.toContain("file name");
    expect(linkedSoundAnswer(new LinkedSoundError(LINK, "no sample", "unknown"))).toContain("ask for the file name");
    expect(linkedSoundAnswer(new LinkedSoundError(LINK, "a one-shot", "not-a-loop"))).toContain("ask for a loop");
  });
});
