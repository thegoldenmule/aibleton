import { MAX_BPM, MIN_BPM, stringifyForm } from "@aibleton/protocol";
import type { FormEntry, Section } from "@aibleton/protocol";
import { defaultSections } from "../../core/generator.ts";
import type { TemplateDraft, TemplateRequest } from "./types.ts";

/** The letters a written form may use; six is more than any real form needs. */
export const SECTION_LETTERS = ["a", "b", "c", "d", "e", "f"] as const;
export const MAX_OCCURRENCES = 12;
export const MAX_SECTION_BARS = 32;
export const MAX_TOTAL_BARS = 160;
const MAX_NAME_LENGTH = 40;

/**
 * Turn the model's form JSON into a draft, repairing what the schema cannot enforce: letters
 * lowercased and limited to `SECTION_LETTERS`, every occurrence snapped to a whole multiple of the
 * request's loop (never below one loop), occurrences and total bars capped, a section brief filled
 * in for any letter the model forgot, intensities clamped, and the tempo the request pinned kept
 * whatever the model said. Deterministic, so a draft is the same for the same answer.
 * @throws when no occurrence survives.
 */
export function normalizeTemplate(raw: unknown, request: TemplateRequest): TemplateDraft {
  if (!isRecord(raw)) throw new Error("form was not an object");
  const letters = new Set<string>(SECTION_LETTERS);
  const entries: FormEntry[] = [];
  let total = 0;
  for (const item of asArray(raw.form)) {
    if (!isRecord(item)) continue;
    const label = text(item.label).toLowerCase();
    if (!letters.has(label) || typeof item.bars !== "number" || !Number.isFinite(item.bars)) continue;
    const bars = fitBars(item.bars, request.loopBars);
    if (total + bars > MAX_TOTAL_BARS) break;
    entries.push({ label, bars });
    total += bars;
    if (entries.length === MAX_OCCURRENCES) break;
  }
  if (entries.length === 0) throw new Error("form has no usable occurrence");

  const used = [...new Set(entries.map((e) => e.label))];
  const fallback = defaultSections(used);
  const given = new Map<string, Record<string, unknown>>();
  for (const item of asArray(raw.sections)) {
    if (isRecord(item)) given.set(text(item.label).toLowerCase(), item);
  }
  const sections: Record<string, Section> = {};
  for (const label of used) {
    const note = given.get(label);
    const brief = note ? text(note.brief) : "";
    const intensity = note && typeof note.intensity === "number" && Number.isFinite(note.intensity) ? clamp(note.intensity, 0, 1) : undefined;
    sections[label] = { label, brief: brief || fallback[label]!.brief, ...(intensity !== undefined ? { intensity } : {}) };
  }

  const name = text(raw.name).slice(0, MAX_NAME_LENGTH).trim();
  const bpm = request.bpm ?? (typeof raw.bpm === "number" && Number.isFinite(raw.bpm) ? Math.round(clamp(raw.bpm, MIN_BPM, MAX_BPM)) : null);
  return { name: name || null, form: stringifyForm(entries), sections, bpm };
}

/** Bars as a whole multiple of the loop, at least one loop and at most `MAX_SECTION_BARS` (rounded down to a multiple). */
export function fitBars(bars: number, loopBars: number | null): number {
  const unit = loopBars !== null && loopBars > 0 ? loopBars : 1;
  const most = Math.max(unit, Math.floor(MAX_SECTION_BARS / unit) * unit);
  return clamp(Math.round(bars / unit) * unit, unit, most);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}
