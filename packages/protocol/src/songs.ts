import { z } from "zod";
import { BandSchema } from "./bands.ts";
import { SectionLabelSchema, parseForm } from "./form.ts";
import type { Track } from "./state.ts";
import { TemplateSchema } from "./templates.ts";

/**
 * A song is a template (time) crossed with a band (space), briefed by the LLM
 * and laid out deterministically. Everything the model returns is a
 * `SongBrief`; everything mate derives from it is a `SongPlan`. Both are stored
 * verbatim on the `Song`, so a plan can be re-derived without another model call.
 */

export const KEY_ROOTS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
export const KeyRootSchema = z.enum(KEY_ROOTS);
export type KeyRoot = z.infer<typeof KeyRootSchema>;

export const KEY_MODES = ["major", "minor", "dorian", "mixolydian", "lydian", "phrygian"] as const;
export const KeyModeSchema = z.enum(KEY_MODES);
export type KeyMode = z.infer<typeof KeyModeSchema>;

export const MusicalKeySchema = z.object({ root: KeyRootSchema, mode: KeyModeSchema });
export type MusicalKey = z.infer<typeof MusicalKeySchema>;

/** Render a key the way sample libraries tag it: `"F minor"`. */
export function keyName(key: MusicalKey): string {
  return `${key.root} ${key.mode}`;
}

export const MIN_BPM = 40;
export const MAX_BPM = 220;

export const BpmRangeSchema = z
  .object({
    min: z.number().int().min(MIN_BPM).max(MAX_BPM),
    max: z.number().int().min(MIN_BPM).max(MAX_BPM),
    target: z.number().int().min(MIN_BPM).max(MAX_BPM),
  })
  .refine((r) => r.min <= r.target && r.target <= r.max, { message: "bpm must satisfy min <= target <= max" });
export type BpmRange = z.infer<typeof BpmRangeSchema>;

export const TimeSignatureSchema = z.object({
  numerator: z.number().int().min(1).max(32),
  denominator: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
});
export type TimeSignature = z.infer<typeof TimeSignatureSchema>;

/**
 * The standard loop lengths, in bars: what the model is offered and what a section falls back to
 * when a part's loop does not divide it.
 */
export const LOOP_BARS = [1, 2, 4, 8, 16] as const;
/** The longest loop a slot may hold, in bars: the longest section a written form has. */
export const MAX_LOOP_BARS = 32;
/**
 * A loop length a slot may hold: any whole number of bars up to `MAX_LOOP_BARS`. Usually one of
 * `LOOP_BARS`; a linked sound keeps its own length (a 6- or 12-bar songstarter), because snapping
 * it to a standard one would cut it or overlap its copies.
 */
export const LoopBarsSchema = z.number().int().min(1).max(MAX_LOOP_BARS);
export type LoopBars = z.infer<typeof LoopBarsSchema>;

export const MAX_BRIEF_GENRES = 5;
export const MAX_BRIEF_HINTS = 5;
export const MAX_ADDED_PARTS = 2;

/** What the brief says about one band part, keyed by the part's id. */
export const BriefPartSchema = z.object({
  partId: z.string().min(1),
  /** False drops the part from the song. */
  keep: z.boolean(),
  /** Replaces the part's Splice brief when set. */
  brief: z.string().nullable(),
  /** Extra Splice search words for this part. */
  soundHints: z.array(z.string()).max(MAX_BRIEF_HINTS),
  /** Preferred loop length; the layout fits it to each section's bars. */
  loopBars: LoopBarsSchema,
});
export type BriefPart = z.infer<typeof BriefPartSchema>;

/** What the brief says about one template section, keyed by label. */
export const BriefSectionSchema = z.object({
  label: SectionLabelSchema,
  /** Replaces the section's brief when set. */
  brief: z.string().nullable(),
  descriptors: z.array(z.string()).max(MAX_BRIEF_HINTS),
  intensity: z.number().min(0).max(1).nullable(),
});
export type BriefSection = z.infer<typeof BriefSectionSchema>;

/**
 * Who plays in one occurrence of the form, in form order. Parts left out
 * rest for that occurrence. One entry per occurrence of the final form
 * (the revised one when `templateFeedback.form` is set); when the entries
 * do not line up with the form, the layout falls back to its own rule.
 */
export const BriefLineupSchema = z.object({
  /** The occurrence's section letter, so a misaligned answer is caught. */
  label: SectionLabelSchema,
  /** Ids of the parts that play. */
  parts: z.array(z.string().min(1)),
});
export type BriefLineup = z.infer<typeof BriefLineupSchema>;

export const AddedPartSchema = z.object({
  role: z.string().min(1),
  name: z.string().min(1),
  brief: z.string().min(1),
});
export type AddedPart = z.infer<typeof AddedPartSchema>;

/**
 * The model's structured answer to "what should this song be?". Validated
 * after a deterministic normalisation pass, so ranges here are hard limits
 * rather than something the model has to hit exactly.
 */
export const SongBriefSchema = z.object({
  /** One line, shown in the UI and spoken to the drummer. */
  summary: z.string().min(1),
  /** Splice-searchable genre words. */
  genres: z.array(z.string().min(1)).min(1).max(MAX_BRIEF_GENRES),
  /** Mood and texture words: "upbeat", "syncopated", "dry". */
  descriptors: z.array(z.string().min(1)).max(MAX_BRIEF_HINTS),
  key: MusicalKeySchema,
  bpm: BpmRangeSchema,
  timeSignature: TimeSignatureSchema,
  swing: z.number().min(0).max(1).nullable(),
  parts: z.array(BriefPartSchema),
  sections: z.array(BriefSectionSchema),
  /** Who plays where, one entry per form occurrence. Empty leaves it to the layout's rule. */
  arrangement: z.array(BriefLineupSchema).default([]),
  templateFeedback: z.object({
    /** A revised form string using only the template's labels, or null to keep it. */
    form: z.string().nullable(),
    notes: z.string(),
  }),
  bandFeedback: z.object({
    addParts: z.array(AddedPartSchema).max(MAX_ADDED_PARTS),
    notes: z.string(),
  }),
  /**
   * Which part plays the song's anchor (`request.anchor`), when it has one. Set by mate, never
   * the model: compose decides the part before the brief and pins it on the way out.
   */
  anchor: z.object({ partId: z.string().min(1) }).optional(),
});
export type SongBrief = z.infer<typeof SongBriefSchema>;

/** One Ableton track the song needs; one per surviving band part, in band order. */
export const SongTrackSchema = z.object({
  index: z.number().int().min(0),
  partId: z.string().min(1),
  name: z.string().min(1),
  role: z.string().min(1),
  kind: z.literal("audio"),
  /**
   * The name of the track mate created for this part in the Live set, once it
   * has. Names are the only identity Live exposes, so this is how the track is
   * found again; null until the song is arranged in Live.
   */
  liveName: z.string().min(1).nullable().default(null),
});
export type SongTrack = z.infer<typeof SongTrackSchema>;

/** One occurrence of a section in the form, placed on the timeline. */
export const SongOccurrenceSchema = z.object({
  index: z.number().int().min(0),
  label: SectionLabelSchema,
  bars: z.number().int().positive(),
  startBar: z.number().int().min(0),
  startBeat: z.number().min(0),
  lengthBeats: z.number().positive(),
});
export type SongOccurrence = z.infer<typeof SongOccurrenceSchema>;

/** A sample once Splice has been asked for it. Null until then. */
export const ResolvedSampleSchema = z.object({
  soundUuid: z.string().min(1),
  fileName: z.string(),
  /** Absolute path once downloaded. */
  localPath: z.string().nullable(),
});
export type ResolvedSample = z.infer<typeof ResolvedSampleSchema>;

/** A key as Splice tags a sound: a root, and a mode only when the tag has one ("Key: a"). */
export const SoundKeySchema = z.object({ root: KeyRootSchema, mode: z.enum(["major", "minor"]).nullable() });
export type SoundKey = z.infer<typeof SoundKeySchema>;

/** One Splice search hit kept on a slot, scored against the slot. Stored best first. */
export const SpliceCandidateSchema = z.object({
  uuid: z.string().min(1),
  fileName: z.string(),
  /** The sample's splice.com page; the app links to it for preview. */
  url: z.string(),
  bpm: z.number().nullable(),
  key: SoundKeySchema.nullable(),
  durationSec: z.number().nullable(),
  pack: z.string(),
  tags: z.array(z.string()),
  /** Whole bars at the sound's own bpm in the song's time signature; null when not derivable. */
  bars: z.number().int().positive().nullable(),
  /** Resolver score, higher is better. */
  score: z.number(),
});
export type SpliceCandidate = z.infer<typeof SpliceCandidateSchema>;

/** Id of the slot for a part in a section: `"<partId>:<label>"`. */
export function sampleSlotId(partId: string, label: string): string {
  return `${partId}:${label}`;
}

/**
 * The sample one part plays in one section. Every occurrence of that section
 * reuses the same slot, so `material[part.id][section.label]` is one lookup.
 */
export const SampleSlotSchema = z.object({
  id: z.string().min(1),
  partId: z.string().min(1),
  label: SectionLabelSchema,
  /** Query text for Splice, composed deterministically from the briefs. */
  query: z.string().min(1),
  bpm: BpmRangeSchema,
  key: MusicalKeySchema,
  tags: z.array(z.string()),
  loopBars: LoopBarsSchema,
  /** The sample on disk, once downloaded. Null until then. */
  resolved: ResolvedSampleSchema.nullable(),
  /** Best search hits, best first. Empty until the song is resolved on Splice. */
  candidates: z.array(SpliceCandidateSchema).default([]),
  /** The candidate to download: auto-picked on resolve, overridable per slot. */
  pickedUuid: z.string().nullable().default(null),
});
export type SampleSlot = z.infer<typeof SampleSlotSchema>;

/** One slot played for one occurrence: the sample looped `repeats` times. */
export const PlacementSchema = z.object({
  partId: z.string().min(1),
  label: SectionLabelSchema,
  occurrence: z.number().int().min(0),
  slotId: z.string().min(1),
  startBar: z.number().int().min(0),
  bars: z.number().int().positive(),
  loopBars: LoopBarsSchema,
  repeats: z.number().int().positive(),
  startBeat: z.number().min(0),
  lengthBeats: z.number().positive(),
});
export type Placement = z.infer<typeof PlacementSchema>;

/** Most cells a drummer can hand the bandmate in one message: a whole row of a long form, not the grid. */
export const MAX_SELECTED_CLIPS = 16;

/**
 * "This cell, here": a part × occurrence, the one identity that survives a
 * re-pick, a re-resolve or a form edit (the picked sound, a repeat index or a bar
 * number all change under the drummer's feet). `slotId` rides along because
 * `pick_slot` and `get_slot_candidates` take it verbatim. Identifiers only — the
 * song they point into is the one the brain is already shown. An empty cell
 * selects too: `kind: "rest"` (absent = clip) has no placement and maybe no slot,
 * so its `slotId` is `sampleSlotId(partId, label)` — what `set_placement` makes.
 */
export const ClipRefSchema = z.object({
  partId: z.string().min(1),
  occurrence: z.number().int().min(0).max(255),
  slotId: z.string().min(1),
  kind: z.enum(["clip", "rest"]).optional(),
});
export type ClipRef = z.infer<typeof ClipRefSchema>;

/** A selected empty cell, as opposed to a clip (the default when `kind` is absent). */
export function isRestRef(ref: Pick<ClipRef, "kind">): boolean {
  return ref.kind === "rest";
}

/** The key a selection is deduplicated and pruned by: the placement's identity, `"<partId>@<occurrence>"`. */
export function clipRefKey(ref: Pick<ClipRef, "partId" | "occurrence">): string {
  return `${ref.partId}@${ref.occurrence}`;
}

const SongPlanShape = z.object({
  bpm: z.number().int().min(MIN_BPM).max(MAX_BPM),
  key: MusicalKeySchema,
  timeSignature: TimeSignatureSchema,
  tracks: z.array(SongTrackSchema).min(1),
  timeline: z.array(SongOccurrenceSchema).min(1),
  slots: z.array(SampleSlotSchema),
  placements: z.array(PlacementSchema),
  /**
   * Live names of `[mate]` tracks this song made and no longer wants (a removed
   * part's track). `dawStatus` deletes only these: it never infers an orphan
   * from the set, because a `[mate]` track it does not recognise may be another
   * song's. Pruned as each is deleted; a name still in use by a plan track is
   * never deleted even if listed.
   */
  retiredTracks: z.array(z.string()).default([]),
});

/**
 * The DAW-shaped result: what tracks, what samples, and when. A part need not
 * play in every occurrence: a missing placement is a rest. Every slot must
 * be played somewhere, though, since resolving and downloading it costs.
 */
export const SongPlanSchema = SongPlanShape.superRefine((plan, ctx) => {
  const tracks = new Set(plan.tracks.map((t) => t.partId));
  const slots = new Set(plan.slots.map((s) => s.id));
  const played = new Set(plan.placements.map((p) => p.slotId));
  plan.slots.forEach((s, i) => {
    if (!played.has(s.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slots", i], message: `slot ${JSON.stringify(s.id)} is never played` });
    }
  });
  plan.placements.forEach((p, i) => {
    if (!tracks.has(p.partId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["placements", i, "partId"], message: `no track for part ${JSON.stringify(p.partId)}` });
    }
    if (!slots.has(p.slotId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["placements", i, "slotId"], message: `no slot ${JSON.stringify(p.slotId)}` });
    }
    if (p.repeats * p.loopBars !== p.bars) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placements", i, "repeats"],
        message: `${p.repeats} x ${p.loopBars} bars does not fill ${p.bars} bars`,
      });
    }
  });
});
export type SongPlan = z.infer<typeof SongPlanSchema>;

/**
 * The one Splice sound a song is built on: the sample the drummer linked, looked up once at
 * compose and written down whole, because it came from outside and every later search, pick and
 * replay leans on it. A loop only — a song cannot be laid out over a one-shot. `url` is the
 * sample's page; `genres` are the page's genre tags (empty when Splice did not say).
 */
export const SongAnchorSchema = z.object({
  uuid: z.string().min(1),
  fileName: z.string(),
  url: z.string(),
  bpm: z.number().nullable(),
  key: SoundKeySchema.nullable(),
  durationSec: z.number().nullable(),
  /** MCP's "pack", which is really the label ("Origin Sound"). Bans key on it. */
  pack: z.string(),
  /** The pack's own title, when the sample page named it. */
  packTitle: z.string().optional(),
  tags: z.array(z.string()),
  genres: z.array(z.string()).default([]),
  /** Whole bars at its own tempo in 4/4, or null when not derivable. */
  bars: z.number().int().positive().nullable(),
  type: z.literal("loop"),
});
export type SongAnchor = z.infer<typeof SongAnchorSchema>;

export const SongRequestSchema = z.object({
  /** What the drummer typed. */
  text: z.string().min(1),
  /** Seed for the deterministic picks, so the same request reproduces. */
  seed: z.number().int(),
  /** The sound the song is built on, when the drummer linked one. */
  anchor: SongAnchorSchema.optional(),
});
export type SongRequest = z.infer<typeof SongRequestSchema>;

/**
 * A composed song. Carries revised copies of the template and band rather than
 * references, so later edits or deletes in the libraries cannot break it.
 */
export const SongSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  request: SongRequestSchema,
  templateId: z.string().min(1),
  bandId: z.string().min(1),
  template: TemplateSchema,
  band: BandSchema,
  brief: SongBriefSchema,
  plan: SongPlanSchema,
  createdAt: z.number(),
});
export type Song = z.infer<typeof SongSchema>;

/** The song's anchor and the part that plays it, or null when it was not built on a sound (or the part is gone). */
export function songAnchor(song: Pick<Song, "request" | "brief" | "band">): { anchor: SongAnchor; partId: string } | null {
  const anchor = song.request.anchor;
  const partId = song.brief.anchor?.partId;
  if (!anchor || !partId || !song.band.parts.some((p) => p.id === partId)) return null;
  return { anchor, partId };
}

/**
 * The anchor as a slot candidate: what the anchor part's slots open with and keep through every
 * re-search. `score` is the resolver's to fill in; a slot made outside a search carries 0.
 */
export function anchorCandidate(anchor: SongAnchor, sig: TimeSignature, score = 0): SpliceCandidate {
  return {
    uuid: anchor.uuid,
    fileName: anchor.fileName,
    url: anchor.url,
    bpm: anchor.bpm,
    key: anchor.key,
    durationSec: anchor.durationSec,
    pack: anchor.pack,
    tags: anchor.tags,
    bars: loopBarsAt(anchor, sig),
    score,
  };
}

/** Whole bars a loop spans at its own tempo in `sig`, or null when it is not a clean bar count. */
export function loopBarsAt(sound: { bpm: number | null; durationSec: number | null }, sig: TimeSignature): number | null {
  if (sound.bpm === null || sound.durationSec === null || sound.bpm <= 0) return null;
  const bars = (sound.durationSec * sound.bpm) / 60 / beatsPerBar(sig);
  const rounded = Math.round(bars);
  if (rounded < 1 || Math.abs(bars - rounded) > 0.2) return null;
  return rounded;
}

/** Beats in one bar for a time signature, in quarter-note beats as Ableton counts them. */
export function beatsPerBar(sig: TimeSignature): number {
  return (sig.numerator * 4) / sig.denominator;
}

/** True when the slot's pick is on disk. */
export function slotDownloaded(slot: Pick<SampleSlot, "pickedUuid" | "resolved">): boolean {
  return slot.pickedUuid !== null && slot.resolved?.soundUuid === slot.pickedUuid && slot.resolved.localPath !== null;
}

/**
 * Distinct picked uuids no slot has on disk yet, in first-seen order. One
 * Splice credit each; a uuid another slot already downloaded is reused for free.
 */
export function pendingDownloadUuids(plan: Pick<SongPlan, "slots">): string[] {
  const onDisk = new Set<string>();
  for (const slot of plan.slots) if (slot.resolved?.localPath) onDisk.add(slot.resolved.soundUuid);
  const out: string[] = [];
  for (const slot of plan.slots) {
    const uuid = slot.pickedUuid;
    if (uuid && !onDisk.has(uuid) && !out.includes(uuid)) out.push(uuid);
  }
  return out;
}

/**
 * Project a plan onto the DAW picture the app already renders: one clip slot
 * per section label in form order (a scene per section), and one arrangement
 * clip per placement. Repeats live on placements only, so the same slot may
 * loop twice under `b8` and once under `b4`. An occurrence a part rests in
 * has no arrangement clip; a section it never plays has no session clip.
 */
export function songTracks(song: Pick<Song, "plan" | "template">): Track[] {
  const { plan } = song;
  const labels: string[] = [];
  for (const entry of parseForm(song.template.form)) {
    if (!labels.includes(entry.label)) labels.push(entry.label);
  }
  const bpb = beatsPerBar(plan.timeSignature);
  const slotById = new Map(plan.slots.map((s) => [s.id, s]));

  return plan.tracks.map((track) => ({
    index: track.index,
    name: track.name,
    kind: track.kind,
    mute: false,
    solo: false,
    arm: false,
    volume: 0.85,
    clipSlots: labels.map((label, i) => {
      const slot = slotById.get(sampleSlotId(track.partId, label));
      return {
        index: i,
        clip: slot ? { name: `${label} · ${slot.loopBars} bar${slot.loopBars === 1 ? "" : "s"}`, length: slot.loopBars * bpb } : null,
      };
    }),
    arrangementClips: plan.placements
      .filter((p) => p.partId === track.partId)
      .map((p) => ({
        name: `${p.label} · ${p.loopBars}×${p.repeats}`,
        startTime: p.startBeat,
        endTime: p.startBeat + p.lengthBeats,
        length: p.lengthBeats,
        type: "audio",
      })),
  }));
}
