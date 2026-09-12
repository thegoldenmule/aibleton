"use client";

import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { clipRefKey, MAX_SELECTED_CLIPS, type ClipRef, type RequestContext } from "@aibleton/protocol";

/**
 * The workspaces the rail moves between, in rail order. One list, so the rail
 * and what the bandmate is told can never drift apart.
 */
export const WORKSPACES = [
  { href: "/", page: "song" },
  { href: "/templates", page: "templates" },
  { href: "/bands", page: "bands" },
  { href: "/recipes", page: "recipes" },
  { href: "/bans", page: "banned packs" },
] as const;

/** The song is the fallback: it is the root, and an unknown route is not worth a lie. */
export function pageFor(pathname: string): string {
  return WORKSPACES.find((w) => w.href === pathname)?.page ?? "song";
}

/** Everything in the context except the page and the clips, which have owners of their own. */
type Selection = Omit<RequestContext, "page" | "selection">;

interface SelectionApi {
  selection: Selection;
  publish: (next: Selection) => void;
  clips: ClipRef[];
  /** Plain click replaces; `additive` (shift/meta) toggles membership, keeping click order. */
  toggle: (ref: ClipRef, additive: boolean) => void;
  clear: () => void;
  /**
   * Re-derive every ref against a song that moved under it: `fix` returns the
   * ref itself to keep it, a new one when the cell changed kind, null to drop it.
   * The array is kept when nothing changed, so nothing downstream re-renders.
   */
  reconcile: (fix: (ref: ClipRef) => ClipRef | null) => void;
}

const SelectionContext = createContext<SelectionApi | null>(null);

function sameClip(a: ClipRef, b: ClipRef): boolean {
  return clipRefKey(a) === clipRefKey(b) && a.slotId === b.slotId;
}

/**
 * Holds what the workspace has selected, for the composer that sits beside it.
 *
 * It is here rather than in `useMate` because this is not mate's picture of
 * anything: it is where the drummer is looking, which only the page knows and
 * only the message they type next cares about. The clicked clips live here
 * too, and not in `SongView`, because the chips and the clear button are on
 * the conversation, which the router never unmounts.
 */
export function WorkspaceSelectionProvider({ children }: { children: ReactNode }) {
  const [selection, setSelection] = useState<Selection>({});
  const [clips, setClips] = useState<ClipRef[]>([]);
  const publish = useCallback((next: Selection) => setSelection(next), []);
  const toggle = useCallback((ref: ClipRef, additive: boolean) => {
    setClips((current) => {
      const at = current.findIndex((c) => sameClip(c, ref));
      if (!additive) return at !== -1 && current.length === 1 ? [] : [ref];
      if (at !== -1) return current.filter((_, i) => i !== at);
      return current.length >= MAX_SELECTED_CLIPS ? current : [...current, ref];
    });
  }, []);
  const clear = useCallback(() => setClips((current) => (current.length === 0 ? current : [])), []);
  const reconcile = useCallback((fix: (ref: ClipRef) => ClipRef | null) => {
    setClips((current) => {
      let changed = false;
      const next: ClipRef[] = [];
      for (const ref of current) {
        const fixed = fix(ref);
        if (fixed !== ref) changed = true;
        if (fixed) next.push(fixed);
      }
      return changed ? next : current;
    });
  }, []);
  const value = useMemo(() => ({ selection, publish, clips, toggle, clear, reconcile }), [selection, publish, clips, toggle, clear, reconcile]);
  return <SelectionContext value={value}>{children}</SelectionContext>;
}

/**
 * A page says what it has selected. Cleared when the page unmounts, so a
 * selection never outlives the view it belongs to — navigate away from recipes
 * and the chip goes with you.
 *
 * The effect keys on the serialised selection rather than the object, which is
 * a fresh literal on every render: that keeps this hook general, so the band or
 * template that joins `recipe` later needs no change here.
 */
export function usePublishSelection(selection: Selection): void {
  const api = use(SelectionContext);
  const publish = api?.publish;
  const key = JSON.stringify(selection);
  useEffect(() => {
    if (!publish) return;
    publish(JSON.parse(key) as Selection);
    return () => publish({});
  }, [publish, key]);
}

const NO_CLIPS: ClipRef[] = [];
const noop = () => undefined;

/**
 * The cells clicked on the song, in click order, and the three ways they
 * change. The song page owns the clicks and the reconciling; the conversation
 * shows them as chips with one clear button. They are not cleared on
 * navigation, only hidden from the context — walk to the bands page and back
 * and your clips are still lit.
 */
export function useClipSelection(): Pick<SelectionApi, "clips" | "toggle" | "clear" | "reconcile"> {
  const api = use(SelectionContext);
  return {
    clips: api?.clips ?? NO_CLIPS,
    toggle: api?.toggle ?? noop,
    clear: api?.clear ?? noop,
    reconcile: api?.reconcile ?? noop,
  };
}

/**
 * What the bandmate is told about where the drummer was standing when they
 * typed — sent with every message, and shown as chips above the box so it is
 * never a secret. The page comes from the route, the page's own selection
 * through `usePublishSelection`, and the clicked clips ride as `selection` only
 * from the song page, since "this clip" means nothing said from the bands page.
 * **This is the one place the rest of it grows**: both ends render whatever
 * fields this returns.
 */
export function useRequestContext(): RequestContext {
  const api = use(SelectionContext);
  const page = pageFor(usePathname());
  const selection = api?.selection;
  const clips = api?.clips;
  return useMemo(() => {
    const context: RequestContext = { page, ...selection };
    if (page === "song" && clips && clips.length > 0) context.selection = clips;
    return context;
  }, [page, selection, clips]);
}
