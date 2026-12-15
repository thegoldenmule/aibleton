/**
 * The JSON schema sent as `output_config.format` for a form. Structured-output subset: closed
 * objects, every property required, arrays of keyed objects instead of records, no numeric or
 * length constraints (see `normalizeTemplate`, which repairs what this cannot say).
 */

type JsonSchema = Record<string, unknown>;

const str = (description?: string): JsonSchema => (description ? { type: "string", description } : { type: "string" });
const object = (properties: Record<string, JsonSchema>, description?: string): JsonSchema => ({
  type: "object",
  ...(description ? { description } : {}),
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const TEMPLATE_JSON_SCHEMA: JsonSchema = object({
  name: str("A short evocative name for the form, two or three words."),
  bpm: { type: "number", description: "The tempo the form is written for." },
  form: {
    type: "array",
    description: "The occurrences in playing order: a section letter and its length in bars.",
    items: object({ label: str("One lowercase letter, a to f."), bars: { type: "integer" } }),
  },
  sections: {
    type: "array",
    description: "One entry per letter used in the form.",
    items: object({
      label: str(),
      brief: str("What the section does in this genre, in searchable sound words."),
      intensity: { type: "number", description: "0 (sparsest) to 1 (fullest)." },
    }),
  },
  notes: str("One line of reasoning."),
});
