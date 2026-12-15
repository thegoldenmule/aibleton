import { parseKey } from "./markdown.ts";
import type { SoundKey } from "./types.ts";

/**
 * What splice.com's public sample page says about one sample. No MCP tool takes a sample link or
 * its hash, so the page is the bridge: it carries the MCP asset uuid (`catalog_uuid`) and the file
 * name, which a `describe_a_sound` search then finds exactly.
 *
 * This is a scrape of an undocumented page — SvelteKit inlines the GraphQL responses it fetched as
 * `<script type="application/json" data-sveltekit-fetched>` blocks, each `{status, headers, body}`
 * with `body` a JSON string — so it lives here, behind the MCP adapter, and nowhere else. The
 * page's signed preview URLs are never read: nothing here keeps a URL that expires.
 */
export interface SamplePage {
  /** Splice's 64-hex sample hash, as in the link. */
  hash: string;
  /** The MCP "Asset UUID": what `find_similar_sounds` and friends take. */
  catalogUuid: string;
  /** The file name alone, `OS_UMS_133_songstarter_closure_C#m.wav`. */
  fileName: string;
  bpm: number | null;
  key: SoundKey | null;
  type: "loop" | "oneshot";
  tags: string[];
  /** The tags the page files under its "Genre" taxonomy, in page order. */
  genres: string[];
  /** The provider, which is what MCP calls the pack ("Origin Sound"). */
  label: string;
  /** The pack's own title ("under my skin - soulful rnb"), which MCP never gives. */
  packTitle: string | null;
}

const FETCHED_RE = /<script type="application\/json" data-sveltekit-fetched[^>]*>([\s\S]*?)<\/script>/g;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PageAsset {
  uuid?: unknown;
  name?: unknown;
  bpm?: unknown;
  key?: unknown;
  chord_type?: unknown;
  asset_category_slug?: unknown;
  catalog_uuid?: unknown;
  tags?: { label?: unknown; taxonomy?: { name?: unknown } }[];
  parents?: { items?: { name?: unknown; provider?: { name?: unknown } }[] };
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The sample asset among the page's inlined responses, or null when there is none to read. */
function findAsset(html: string): PageAsset | null {
  for (const m of html.matchAll(FETCHED_RE)) {
    try {
      const outer = JSON.parse(m[1]!) as { body?: unknown };
      const body = (typeof outer.body === "string" ? JSON.parse(outer.body) : outer.body) as { data?: { asset?: PageAsset } } | undefined;
      const asset = body?.data?.asset;
      if (asset && typeof asset === "object" && asset.catalog_uuid) return asset;
    } catch {
      // One unreadable block is no reason to give up on the rest.
    }
  }
  return null;
}

/**
 * True when the page says, in the shape this scrape knows, that there is no sample here: an inlined
 * GraphQL answer whose `data.asset` is null. That is a dead link. A page with no such answer at all
 * is not — it is a page this scrape can no longer read (`SplicePageUnreadableError`).
 */
export function pageNamesNoSample(html: string): boolean {
  for (const m of html.matchAll(FETCHED_RE)) {
    try {
      const outer = JSON.parse(m[1]!) as { body?: unknown };
      const body = (typeof outer.body === "string" ? JSON.parse(outer.body) : outer.body) as { data?: Record<string, unknown> } | undefined;
      if (body?.data && "asset" in body.data && body.data.asset === null) return true;
    } catch {
      // As in findAsset: one unreadable block says nothing about the rest.
    }
  }
  return false;
}

/** Splice's sample page answered, but carried nothing this scrape can read: its layout has likely changed. */
export class SplicePageUnreadableError extends Error {
  readonly unreadable = true;
  constructor() {
    super("Splice's sample page could not be read (its layout may have changed); the link itself may be fine");
  }
}

/** Parse a sample page. Null when the page carries no sample (a 404 page, a pack, a layout change). */
export function parseSamplePage(html: string): SamplePage | null {
  const asset = findAsset(html);
  if (!asset) return null;
  const hash = str(asset.uuid)?.toLowerCase();
  const catalogUuid = str(asset.catalog_uuid)?.toLowerCase();
  const path = str(asset.name);
  if (!hash || !catalogUuid || !UUID_RE.test(catalogUuid) || !path) return null;
  const bpm = typeof asset.bpm === "number" && Number.isFinite(asset.bpm) && asset.bpm > 0 ? asset.bpm : null;
  const keyRoot = str(asset.key);
  const mode = str(asset.chord_type);
  const pack = asset.parents?.items?.[0];
  return {
    hash,
    catalogUuid,
    fileName: path.split("/").pop()!,
    bpm,
    key: keyRoot ? parseKey(mode ? `${keyRoot} ${mode}` : keyRoot) : null,
    type: /one/i.test(str(asset.asset_category_slug) ?? "") ? "oneshot" : "loop",
    tags: (asset.tags ?? []).map((t) => str(t?.label)).filter((t): t is string => t !== null),
    genres: (asset.tags ?? [])
      .filter((t) => /^genre$/i.test(str(t?.taxonomy?.name) ?? ""))
      .map((t) => str(t?.label))
      .filter((t): t is string => t !== null),
    label: str(pack?.provider?.name) ?? "",
    packTitle: str(pack?.name),
  };
}
