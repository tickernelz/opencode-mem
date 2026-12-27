import { z } from "zod";
import { CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import type { DreamingNearDupGroup } from "./dreaming-groups.js";
import { sanitizeMemoryContent } from "./privacy.js";

export const dreamSkillSchema = z.object({
  id: z
    .string()
    .max(58)
    .regex(/^(?!agent-)[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().min(1).max(1024),
  content: z.string().trim().min(1).max(16000),
});

export function dreamSkillsEnabled(): boolean {
  return CONFIG.agentSkills === true && CONFIG.dreamSkills === true;
}

export const DREAM_SKILL_PROMPT = `
- Only for merge/update/supersede, optionally propose a skill for human review if the evidence supports a general reusable procedure. Otherwise omit skill.
- skill: {id (lowercase kebab-case, at most 58 characters, no agent- prefix), description (when to use), content (general steps and verification)}.
- Never include raw memories, identifiers, private details, credentials, project-specific facts or paths in a skill.`;

export async function maybeSubmitDreamSkill(
  proposal: unknown,
  group: DreamingNearDupGroup,
  consolidated: string
): Promise<void> {
  if (!proposal || !dreamSkillsEnabled()) return;
  try {
    const parsed = dreamSkillSchema.safeParse(proposal);
    if (!parsed.success) return;
    const skill = parsed.data;
    const fields = Object.values(skill);
    if (fields.some((s) => sanitizeMemoryContent(s) !== s || /\[REDACTED/i.test(s))) return;

    const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
    const sources = [
      consolidated,
      group.representative.content,
      ...group.duplicates.map((d) => d.content),
    ].map(normalize);
    if (
      fields
        .map(normalize)
        .some((field) => sources.some((source) => source && field.includes(source)))
    )
      return;

    const { submitDreamSkill } = await import("../skills/agent-skills.js");
    if (dreamSkillsEnabled()) await submitDreamSkill(skill);
  } catch {
    // Never log model output or turn a committed merge into a failed group.
    log("dreaming: skill submission failed");
  }
}
