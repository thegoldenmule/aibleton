import { FULL_MIX_ROLE } from "./bands.ts";
import type { Band, BandPart } from "./bands.ts";
import { formLabels, parseForm } from "./form.ts";
import type { SongBrief } from "./songs.ts";
import type { Template } from "./templates.ts";

/**
 * Who plays in each occurrence of the form. The brief may say (its
 * `arrangement`, read by letter); where it says nothing about an occurrence
 * or a part, a deterministic rule fills in: parts ranked by how
 * foundational their role is, each section's intensity deciding how many of
 * them play, and the first pass through a section thinner than later ones.
 * No part of the band is left out of every occurrence. Pure; the same inputs
 * always give the same lineup.
 */

/** Lower plays first: rhythm section, then harmony, then colour. Unknown roles sit with harmony. */
const FOUNDATION_RANK: Record<string, number> = {
  drums: 0,
  percussion: 1,
  bass: 2,
  keys: 3,
  guitar: 3,
  synth: 3,
  strings: 4,
  horns: 4,
  vocals: 4,
  fx: 5,
  [FULL_MIX_ROLE]: 2,
};
const UNKNOWN_RANK = 3;

/** Intensity for a section the brief and template are silent about, by the order the form introduces it: groove, lift, breakdown, variations. */
const DEFAULT_INTENSITY = [0.6, 0.9, 0.35];
const VARIATION_INTENSITY = 0.7;

/** How much thinner the first occurrence of a section plays than its later ones. */
const FIRST_PASS = 0.7;

/** Parts in foundation order, band order breaking ties. */
export function foundationOrder(parts: readonly BandPart[]): BandPart[] {
  return parts
    .map((part, i) => ({ part, i, rank: FOUNDATION_RANK[part.role] ?? UNKNOWN_RANK }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.part);
}

/** The section's intensity as saved, else a default by its position in the form. */
export function sectionIntensity(template: Template, label: string): number {
  const saved = template.sections[label]?.intensity;
  if (saved !== undefined) return saved;
  const index = formLabels(parseForm(template.form)).indexOf(label);
  return DEFAULT_INTENSITY[index] ?? VARIATION_INTENSITY;
}

/**
 * The rule alone: per occurrence, the first `ceil(n * intensity * pass)`
 * parts in foundation order, never fewer than one, where `pass` is thinner
 * for the first occurrence of each letter.
 */
export function fallbackLineup(template: Template, band: Band): Set<string>[] {
  const ordered = foundationOrder(band.parts);
  const seen = new Set<string>();
  return parseForm(template.form).map((entry) => {
    const pass = seen.has(entry.label) ? 1 : FIRST_PASS;
    seen.add(entry.label);
    const count = Math.min(ordered.length, Math.max(1, Math.ceil(ordered.length * sectionIntensity(template, entry.label) * pass - 1e-9)));
    return new Set(ordered.slice(0, count).map((p) => p.id));
  });
}

/**
 * The section a part plays when nothing else put it anywhere: the form's most
 * intense label (first in the form on a tie), every occurrence of it. One
 * label, so one slot and one search.
 */
export function peakLabel(template: Template): string {
  const labels = formLabels(parseForm(template.form));
  let best = labels[0]!;
  for (const label of labels) if (sectionIntensity(template, label) > sectionIntensity(template, best)) best = label;
  return best;
}

/**
 * Every part of the band plays somewhere: one the lineup leaves out of every
 * occurrence comes in on each occurrence of the peak section. A part on the
 * band is a track in the set, and a track with nothing on it is a bug, not a
 * rest. Mutates and returns `lineup`.
 */
function everyPartPlays(template: Template, band: Band, lineup: Set<string>[]): Set<string>[] {
  const peak = peakLabel(template);
  const entries = parseForm(template.form);
  for (const part of band.parts) {
    if (lineup.some((plays) => plays.has(part.id))) continue;
    entries.forEach((entry, i) => {
      if (entry.label === peak) lineup[i]!.add(part.id);
    });
  }
  return lineup;
}

/**
 * The lineup the layout uses. The brief's `arrangement` is read by letter:
 * the k-th occurrence of a letter in the form takes the k-th arrangement
 * entry with that letter (the last one, when the arrangement has fewer). So
 * an arrangement written for the template's form before the brief revised
 * it still says who plays in each pass, instead of being thrown away. Ids
 * the band does not have are ignored. A part the brief was never shown (one
 * its `bandFeedback` added, whose id it could not know) plays where the
 * rule would put it. An occurrence the arrangement has nothing for, or
 * leaves empty, falls back to the rule. Every part plays at least once
 * (`everyPartPlays`).
 */
export function songLineup(template: Template, band: Band, brief: SongBrief): Set<string>[] {
  const fallback = fallbackLineup(template, band);
  const byLabel = new Map<string, string[][]>();
  for (const g of brief.arrangement) byLabel.set(g.label, [...(byLabel.get(g.label) ?? []), g.parts]);

  const known = new Set(band.parts.map((p) => p.id));
  const shown = new Set(brief.parts.map((p) => p.partId));
  const seen = new Map<string, number>();
  const explicit: boolean[] = [];
  const lineup = parseForm(template.form).map((entry, i) => {
    const k = seen.get(entry.label) ?? 0;
    seen.set(entry.label, k + 1);
    explicit[i] = false;
    const given = byLabel.get(entry.label);
    if (!given) return new Set(fallback[i]!);
    const plays = new Set(given[Math.min(k, given.length - 1)]!.filter((id) => known.has(id)));
    if (plays.size === 0) return new Set(fallback[i]!);
    explicit[i] = true;
    for (const id of fallback[i]!) if (!shown.has(id)) plays.add(id);
    return plays;
  });
  const anchor = brief.anchor?.partId;
  if (anchor !== undefined && known.has(anchor)) anchorPlays(template, anchor, lineup, explicit);
  return everyPartPlays(template, band, lineup);
}

/** A section this sparse is a breakdown: the one place the anchor's part may sit out by rule. */
const BREAKDOWN_INTENSITY = 0.5;

/**
 * The part playing the song's anchor carries the song. Where the brief's arrangement says who
 * plays, it is obeyed (in or out); everywhere the rule decides, the anchor plays — except, at
 * most, one occurrence: the form's quietest, and only when that is a real breakdown. Then a
 * floor: it plays in at least half the occurrences, loudest first, so an arrangement that rests
 * it nearly everywhere cannot turn a song built on a sound into one that hardly plays it.
 * Mutates `lineup`.
 */
function anchorPlays(template: Template, anchor: string, lineup: Set<string>[], explicit: readonly boolean[]): void {
  const entries = parseForm(template.form);
  const intensity = entries.map((entry) => sectionIntensity(template, entry.label));
  let rest = -1;
  intensity.forEach((value, i) => {
    if (!explicit[i] && value < BREAKDOWN_INTENSITY && (rest < 0 || value < intensity[rest]!)) rest = i;
  });
  entries.forEach((_, i) => {
    if (explicit[i]) return;
    if (i === rest) lineup[i]!.delete(anchor);
    else lineup[i]!.add(anchor);
  });
  const floor = Math.ceil(entries.length / 2);
  const loudest = intensity.map((value, i) => ({ i, value })).sort((a, b) => b.value - a.value || a.i - b.i);
  let count = lineup.filter((plays) => plays.has(anchor)).length;
  for (const { i } of loudest) {
    if (count >= floor) break;
    if (lineup[i]!.has(anchor)) continue;
    lineup[i]!.add(anchor);
    count += 1;
  }
}
