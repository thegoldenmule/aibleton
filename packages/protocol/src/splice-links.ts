/**
 * Splice sample links, as the drummer pastes them: `https://splice.com/sounds/sample/<hash>/<slug>`.
 *
 * The 64-hex hash is Splice's sample hash, not the asset uuid its MCP tools take, and the slug is
 * whatever page the link was copied from (an SEO slug as often as the file name), so the hash is
 * the only part worth keeping. A pack page lives under `/sounds/packs/` and never matches: a link
 * that does is one sound, never a pack. Pure, shared by mate and the app.
 */
const SAMPLE_URL_RE = /https?:\/\/(?:www\.)?splice\.com\/sounds\/sample\/([0-9a-f]{64})(?:\/[\w-]*)?/gi;
const BARE_HASH_RE = /^[0-9a-f]{64}$/i;

export interface SpliceSampleLink {
  /** The link exactly as it appears in the text. */
  url: string;
  /** Lowercased sample hash. */
  hash: string;
}

/** Every Splice sample link in `text`, first occurrence of each hash only, in order. */
export function parseSpliceSampleUrls(text: string): SpliceSampleLink[] {
  const seen = new Set<string>();
  const out: SpliceSampleLink[] = [];
  for (const m of text.matchAll(SAMPLE_URL_RE)) {
    const hash = m[1]!.toLowerCase();
    if (seen.has(hash)) continue;
    seen.add(hash);
    out.push({ url: m[0], hash });
  }
  return out;
}

/** The sample hash in a link or a bare 64-hex hash; null for anything else. */
export function spliceSampleHash(ref: string): string | null {
  const trimmed = ref.trim();
  if (BARE_HASH_RE.test(trimmed)) return trimmed.toLowerCase();
  const [link] = parseSpliceSampleUrls(trimmed);
  return link?.hash ?? null;
}

/** The canonical page for a sample hash; splice.com redirects it to whichever slug it prefers. */
export function spliceSampleUrl(hash: string): string {
  return `https://splice.com/sounds/sample/${hash.toLowerCase()}`;
}
