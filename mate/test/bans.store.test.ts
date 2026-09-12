import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { banId } from "@aibleton/protocol";
import { BanStore, isValidBanId } from "../src/core/bans.ts";
import { banLibrary, logPathFor } from "./helpers/library.ts";
import { fixtureBan } from "./helpers/song.ts";

let dir: string;
let store: BanStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mate-bans-"));
  store = new BanStore({ dir });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("isValidBanId", () => {
  test.each(["pack-thatsound", "A-b_9", "x".repeat(64), banId("Vol. 2 (Deluxe)")])("accepts %p", (id) => {
    expect(isValidBanId(id)).toBe(true);
  });

  test.each(["", "..", "../evil", "a/b", "/etc/passwd", "a.json", "x".repeat(65)])("rejects %p", (id) => {
    expect(isValidBanId(id)).toBe(false);
  });
});

describe("BanStore", () => {
  test("save then get round-trips the ban, filed under banId(pack)", async () => {
    const b = fixtureBan({ pack: "That Sound", reason: "every loop has that crash", from: { soundUuid: "u1", fileName: "TS_crash.wav" } });
    expect(await store.save(b)).toEqual(b);
    expect(await store.get("pack-thatsound")).toEqual(b);
    expect(await readdir(dir)).toEqual(["pack-thatsound.json"]);
  });

  test("list is newest-first by bannedAt", async () => {
    await store.save(fixtureBan({ pack: "one", bannedAt: 1 }));
    await store.save(fixtureBan({ pack: "three", bannedAt: 3 }));
    await store.save(fixtureBan({ pack: "two", bannedAt: 2 }));
    expect((await store.list()).map((b) => b.pack)).toEqual(["three", "two", "one"]);
  });

  test("save rejects a record whose id disagrees with its pack", async () => {
    await expect(store.save({ ...fixtureBan({ pack: "That Sound" }), id: "pack-other" })).rejects.toThrow();
    expect(await store.list()).toEqual([]);
  });

  test("delete returns true then false", async () => {
    await store.save(fixtureBan());
    expect(await store.delete(fixtureBan().id)).toBe(true);
    expect(await store.delete(fixtureBan().id)).toBe(false);
  });

  test.each(["../evil", "a/b", ""])("rejects the traversal id %p", async (bad) => {
    await expect(store.get(bad)).rejects.toThrow(/invalid ban id/);
    await expect(store.delete(bad)).rejects.toThrow(/invalid ban id/);
    expect(existsSync(join(dir, "..", "evil.json"))).toBe(false);
  });
});

describe("ban library", () => {
  test("banning the same pack twice is one ban, and the log says so", async () => {
    const lib = banLibrary(join(dir, "bans"));
    await lib.save(fixtureBan({ pack: "That Sound", bannedAt: 1 }));
    await lib.save(fixtureBan({ pack: "that-sound", bannedAt: 2, reason: "still" }));
    const all = await lib.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: "pack-thatsound", bannedAt: 2, reason: "still" });
    await lib.close();

    const lines = (await Bun.file(logPathFor(join(dir, "bans"), "bans")).text()).trim().split("\n");
    expect(lines).toHaveLength(2);
    // A fresh library over the same log folds to the same one ban.
    const again = banLibrary(join(dir, "bans"));
    expect((await again.list()).map((b) => b.id)).toEqual(["pack-thatsound"]);
    await again.close();
  });

  test("all() is the synchronous fold the song service reads on every search", async () => {
    const lib = banLibrary(join(dir, "bans"));
    await lib.save(fixtureBan({ pack: "Tessatura" }));
    expect(lib.all().map((b) => b.pack)).toEqual(["Tessatura"]);
    await lib.delete(banId("Tessatura"));
    expect(lib.all()).toEqual([]);
    await lib.close();
  });
});
