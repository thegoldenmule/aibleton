import { Hono } from "hono";
import { PutBanRequestSchema, type BanListResponse, type BanResponse, type DeleteBanResponse } from "@aibleton/protocol";
import { isValidBanId, type BanLibrary } from "../../core/bans.ts";

export interface BanRouteDeps {
  /** The log-backed library. Reads come off its fold; a save that cannot reach the log rejects, which `onError` turns into a 500. */
  bans: BanLibrary;
}

/**
 * The drummer's own gesture, both ways: `PUT` bans a pack, `DELETE` unbans it.
 * Neither is a brain tool. The id is `banId(pack)` and the client computes it,
 * so a `PUT` whose body disagrees with its path is a 400 rather than a record
 * filed under the wrong name.
 */
export function banRoutes(deps: BanRouteDeps): Hono {
  const r = new Hono();

  r.get("/bans", async (c) => {
    const body: BanListResponse = { bans: await deps.bans.list() };
    return c.json(body);
  });

  r.get("/bans/:id", async (c) => {
    const id = c.req.param("id");
    if (!isValidBanId(id)) return c.json({ error: `invalid ban id ${JSON.stringify(id)}` }, 400);
    const ban = await deps.bans.get(id);
    if (!ban) return c.json({ error: `no ban ${id}` }, 404);
    const body: BanResponse = { ban };
    return c.json(body);
  });

  r.put("/bans/:id", async (c) => {
    const id = c.req.param("id");
    if (!isValidBanId(id)) return c.json({ error: `invalid ban id ${JSON.stringify(id)}` }, 400);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    const parsed = PutBanRequestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "invalid ban", issues: parsed.error.issues }, 400);
    const { ban } = parsed.data;
    if (ban.id !== id) return c.json({ error: `ban id ${JSON.stringify(ban.id)} does not match the path ${JSON.stringify(id)}` }, 400);
    const body: BanResponse = { ban: await deps.bans.save(ban) };
    return c.json(body);
  });

  r.delete("/bans/:id", async (c) => {
    const id = c.req.param("id");
    if (!isValidBanId(id)) return c.json({ error: `invalid ban id ${JSON.stringify(id)}` }, 400);
    const body: DeleteBanResponse = { deleted: await deps.bans.delete(id) };
    return c.json(body);
  });

  return r;
}
