import { describe, expect, test } from "bun:test";
import { BanRecordSchema, banId, bannedPicks, isBannedPack, packKey, type SpliceCandidate } from "@aibleton/protocol";
import { fixtureBan, fixtureSong } from "./helpers/song.ts";

describe("packKey / banId", () => {
  test.each([
    ["That Sound", "thatsound"],
    ["that-sound", "thatsound"],
    ["  THAT   SOUND!! ", "thatsound"],
    ["Vol. 2 (Deluxe)", "vol2deluxe"],
    ["", ""],
    ["---", ""],
  ])("packKey(%p) is %p", (pack, key) => {
    expect(packKey(pack)).toBe(key);
  });

  test("banId is pack- plus the key, cut to a document id's 64 characters", () => {
    expect(banId("That Sound")).toBe("pack-thatsound");
    expect(banId("that sound")).toBe(banId("THAT-SOUND"));
    const long = banId("x".repeat(200));
    expect(long).toHaveLength(64);
    expect(long.startsWith("pack-")).toBe(true);
  });
});

describe("BanRecordSchema", () => {
  test("accepts a record whose id is banId(pack), trimming the pack", () => {
    const ban = BanRecordSchema.parse({ id: "pack-thatsound", kind: "pack", pack: "  That Sound ", bannedAt: 5 });
    expect(ban.pack).toBe("That Sound");
    expect(ban.reason).toBeUndefined();
  });

  test("rejects an id that is not the pack's, a blank pack, and a pack with nothing to key on", () => {
    expect(BanRecordSchema.safeParse({ id: "pack-other", kind: "pack", pack: "That Sound", bannedAt: 5 }).success).toBe(false);
    expect(BanRecordSchema.safeParse({ id: "pack-", kind: "pack", pack: "   ", bannedAt: 5 }).success).toBe(false);
    // "---" trims to something non-empty but keys to nothing: it would be filed as `pack-` and match every other such pack.
    expect(BanRecordSchema.safeParse({ id: "pack-", kind: "pack", pack: "---", bannedAt: 5 }).success).toBe(false);
  });

  test("a reason is capped at 200 characters", () => {
    expect(BanRecordSchema.safeParse(fixtureBan({ reason: "x".repeat(200) })).success).toBe(true);
    expect(BanRecordSchema.safeParse(fixtureBan({ reason: "x".repeat(201) })).success).toBe(false);
  });
});

describe("isBannedPack", () => {
  const bans = [fixtureBan({ pack: "That Sound" })];

  test("matches by key, so spelling and case do not matter", () => {
    expect(isBannedPack("That Sound", bans)).toBe(true);
    expect(isBannedPack("that-sound", bans)).toBe(true);
    expect(isBannedPack("Tessatura", bans)).toBe(false);
  });

  test("the empty pack is never banned, even against a list", () => {
    expect(isBannedPack("", bans)).toBe(false);
    expect(isBannedPack("", [])).toBe(false);
  });
});

describe("bannedPicks", () => {
  const candidate = (over: Partial<SpliceCandidate>): SpliceCandidate => ({
    uuid: "u",
    fileName: "x.wav",
    url: "",
    bpm: 110,
    key: null,
    durationSec: null,
    pack: "",
    tags: [],
    bars: null,
    score: 1,
    ...over,
  });

  test("names the slots whose current pick is from a banned pack, in plan order, and nothing when nothing is banned", async () => {
    const song = await fixtureSong();
    const [first, second, third] = song.plan.slots;
    const slots = song.plan.slots.map((slot) => {
      if (slot.id === first!.id) return { ...slot, candidates: [candidate({ uuid: "a", pack: "That Sound" })], pickedUuid: "a" };
      if (slot.id === second!.id) return { ...slot, candidates: [candidate({ uuid: "b", pack: "Tessatura" })], pickedUuid: "b" };
      // A banned candidate that is not the pick does not count; a slot with no pick never does.
      if (slot.id === third!.id) return { ...slot, candidates: [candidate({ uuid: "c", pack: "That Sound" }), candidate({ uuid: "d", pack: "" })], pickedUuid: "d" };
      return slot;
    });
    const withPicks = { ...song, plan: { ...song.plan, slots } };
    expect(bannedPicks(withPicks, [fixtureBan({ pack: "that sound" })]).map((s) => s.id)).toEqual([first!.id]);
    expect(bannedPicks(withPicks, [])).toEqual([]);
  });
});
