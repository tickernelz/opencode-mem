import { z } from "zod";
import { sanitizeMemoryContent, sanitizeMemoryField } from "../memory/privacy.js";

const text = z
  .string()
  .max(65536)
  .refine((s) => !!s.trim() && !s.includes("\0"));
const timestamp = z.int().min(0).max(8640000000000000);
const id = z
  .string()
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/)
  .refine(
    (s) =>
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s) && sanitizeMemoryContent(s) === s
  );
const schema = z.strictObject({
  kind: z.literal("memory"),
  id,
  data: z.strictObject({
    scope: z.enum(["project", "user"]),
    projectId: z
      .string()
      .regex(/^[a-f0-9]{16}$/)
      .optional(),
    content: z
      .string()
      .max(1024 * 1024)
      .refine((s) => !!s.trim() && !s.includes("\0")),
    type: text.optional(),
    tags: z.array(text.refine((s) => s === s.trim() && !s.includes(","))).max(1024),
    createdAt: timestamp,
    updatedAt: timestamp,
    isPinned: z.boolean(),
    metadata: z.record(z.string(), z.unknown()),
    sessionId: text.optional(),
    projectName: text.optional(),
    displayName: text.optional(),
  }),
});
export type Memory = z.infer<typeof schema>;

export const localKey =
  /^(?:markdown.*|backupProjectId|containerTag|projectPath|gitRepoUrl|userEmail|userName|vector|tagsVector)$/i;
const sensitive =
  /(?:password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key|credential)$/i;
function clean(value: unknown, key = "", depth = 0): unknown {
  if (depth > 32) throw new Error("Invalid memory nesting");
  if (sensitive.test(key)) return "[REDACTED]";
  if (typeof value === "string")
    return String(sanitizeMemoryField(key, value)).replace(/(\w+:\/\/)[^\s/]+@/g, "$1[REDACTED]@");
  if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((v) => clean(v, "", depth + 1));
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error("Invalid memory value");
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      if (
        ["__proto__", "prototype", "constructor"].includes(k) ||
        localKey.test(k) ||
        sanitizeMemoryContent(k) !== k
      )
        throw new Error("Invalid memory field");
      return [k, clean(v, k, depth + 1)];
    })
  );
}

export function parseMemory(input: unknown): Memory {
  if (
    typeof input !== "object" ||
    input === null ||
    !("id" in input) ||
    !id.safeParse(input.id).success
  )
    throw new Error("Invalid memory ID");
  const result = schema.safeParse(clean(input));
  if (!result.success) throw new Error("Invalid backup memory");
  const { data } = result.data;
  if (
    (data.scope === "project") !== (data.projectId !== undefined) ||
    (data.scope === "user" && (data.projectName !== undefined || data.displayName !== undefined)) ||
    (data.projectName !== undefined && /[\\/]/.test(data.projectName)) ||
    (data.displayName !== undefined && /^(?:[a-z]:)?[\\/]/i.test(data.displayName)) ||
    JSON.stringify(data).length > 8 * 1024 * 1024
  )
    throw new Error("Invalid backup memory data");
  const { sessionID, promptId, captureTimestamp } = data.metadata;
  if (
    (sessionID !== undefined &&
      (!text.safeParse(sessionID).success || sessionID !== data.sessionId)) ||
    (promptId !== undefined && !text.safeParse(promptId).success) ||
    (captureTimestamp !== undefined && !timestamp.safeParse(captureTimestamp).success)
  )
    throw new Error("Invalid memory provenance");
  return result.data;
}
