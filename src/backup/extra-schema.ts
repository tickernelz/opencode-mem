import { z } from "zod";
import { sanitizeMemoryContent } from "../memory/privacy.js";
import { isValidSkillId } from "../skills/types.js";

const text = z
  .string()
  .max(64 * 1024)
  .refine((s) => !s.includes("\0"));
const required = text.refine((s) => !!s.trim());
const body = z
  .string()
  .max(1024 * 1024)
  .refine((s) => !!s.trim() && !s.includes("\0"));
const timestamp = z.int().min(0).max(8640000000000000);
const count = z.int().min(0).max(2147483647);
const weight = z.number().min(0).max(2147483647).optional();
const strings = z.array(text).max(1024);
const observation = {
  description: required,
  confidence: z.number().min(0).max(1).optional(),
  frequency: count.optional(),
  evidence: strings.optional(),
  lastSeen: timestamp.optional(),
  firstSeen: timestamp.optional(),
  lastMatchTime: timestamp.optional(),
  lastWeakHitAt: timestamp.nullish(),
  lastUpdated: timestamp.optional(),
  weakHitCount: count.optional(),
  driftBelowCount: count.optional(),
  pendingValidation: z.boolean().optional(),
  alpha: weight,
  beta: weight,
  weakAlpha: weight,
  weakBeta: weight,
};
const categorized = z.array(z.strictObject({ ...observation, category: required })).max(4096);
const profileData = z.strictObject({
  preferences: categorized,
  patterns: categorized,
  workflows: z.array(z.strictObject({ ...observation, steps: strings })).max(4096),
  learning_paths: z
    .array(z.strictObject({ topic: required, chain: strings, description: text }))
    .max(4096)
    .optional(),
});
const skillId = z
  .string()
  .refine(isValidSkillId)
  .refine((s) => !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(s));
const schema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("profile"),
    id: z.literal("current"),
    data: z.strictObject({ profileData, totalPromptsAnalyzed: count }),
  }),
  z.strictObject({
    kind: z.literal("skill"),
    id: skillId,
    data: z.strictObject({
      name: required,
      description: text,
      content: body,
      containerTag: text.nullable(),
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
  }),
  z.strictObject({
    kind: z.literal("prompt"),
    id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    data: z.strictObject({ content: body, createdAt: timestamp }),
  }),
]);
export type Extra = z.infer<typeof schema>;

// Parse before walking any nested archive data; only bounded, known fields survive.
export function parseExtra(value: unknown): Extra {
  const parsed = schema.safeParse(value);
  if (!parsed.success || sanitizeMemoryContent(parsed.data.id) !== parsed.data.id)
    throw new Error("Invalid backup extra");
  const json = JSON.stringify(parsed.data);
  if (json.length > 8 * 1024 * 1024) throw new Error("Backup extra too large");
  const clean = JSON.parse(json, (_key, v) =>
    typeof v === "string"
      ? sanitizeMemoryContent(v).replace(/(\b[a-z][\w+.-]{0,31}:\/\/)[^\s/]+@/gi, "$1[REDACTED]@")
      : v
  );
  const result = schema.safeParse(clean);
  if (!result.success) throw new Error("Invalid redacted backup extra");
  return result.data;
}
