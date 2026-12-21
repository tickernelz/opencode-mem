import { CONFIG } from "../config.js";
import type { UserPrompt } from "./user-prompt/user-prompt-manager.js";
import { truncateToMaxBytes, utf8ByteLength } from "../shared/utils/context-limit.js";
import type { UserProfile, UserProfileData } from "./user-profile/types.js";

function buildCategorySummary(profileData: UserProfileData): string {
  const prefCats = [...new Set(profileData.preferences.map((p) => p.category))];
  const patCats = [...new Set(profileData.patterns.map((p) => p.category))];

  const catParts: string[] = [];
  if (prefCats.length > 0) {
    const catCounts = prefCats
      .map((cat) => {
        const cnt = profileData.preferences.filter((p) => p.category === cat).length;
        return `${cat} (${cnt})`;
      })
      .join(", ");
    catParts.push(`Preference categories: ${catCounts}`);
  }
  if (patCats.length > 0) {
    const catCounts = patCats
      .map((cat) => {
        const cnt = profileData.patterns.filter((p) => p.category === cat).length;
        return `${cat} (${cnt})`;
      })
      .join(", ");
    catParts.push(`Pattern categories: ${catCounts}`);
  }

  const catSection =
    catParts.length > 0
      ? `## Existing Categories\nUse these exact category names when your observation fits:\n\n${catParts.join("\n")}\n`
      : "";

  const prefCount = profileData.preferences.length;
  const patCount = profileData.patterns.length;
  const wfCount = profileData.workflows.length;

  const wfParts: string[] = [];
  if (wfCount > 0) {
    wfParts.push(
      "## Existing Workflows\nFor reference — only report a workflow when recent prompts show a genuinely NEW sequence, NOT a minor variant of an existing one:"
    );
    profileData.workflows.forEach((wf, i) => {
      const steps = wf.steps?.length
        ? ` (freq ${wf.frequency || 1}x: ${wf.steps.join(" → ")})`
        : "";
      wfParts.push(`${i + 1}. ${wf.description}${steps}`);
    });
  }

  const countSection = `## Profile Size\nPreferences: ${prefCount} | Patterns: ${patCount} | Workflows: ${wfCount}\n
New observations are matched via embedding cosine similarity — write descriptions in your own words; do not reuse existing wording.`;

  return [catSection, ...wfParts, countSection].filter(Boolean).join("\n");
}

export function buildUserAnalysisContext(
  prompts: UserPrompt[],
  existingProfile: UserProfile | null,
  validationPrompt?: string
): string {
  const header = `# User Profile Analysis

Analyze ${prompts.length} user prompts to ${existingProfile ? "update" : "create"} the user profile.
${existingProfile ? `The merge system will automatically connect your observations to existing profile entries — you only need to describe what you see in these recent prompts.` : `Create a new user profile from scratch based on the prompts below.`}

${existingProfile ? buildCategorySummary(JSON.parse(existingProfile.profileData)) : ""}
## Recent Prompts

`;
  const guidelines = `

## Analysis Guidelines

Identify and ${existingProfile ? "report" : "create"}:

 1. **Preferences**
   - Code style, communication style, tool preferences
   - Assign confidence 0.3-0.5 based on evidence strength in these recent prompts
   - Include 1-3 example prompts as evidence
   - **Revealed preferences**: when the user chooses one approach over alternatives (e.g. picks simpler solution, skips certain steps), capture the choice as a lower-confidence preference (0.3-0.5). What the user does NOT do is also a signal.

 2. **Patterns**
   - Recurring topics, problem domains, technical interests seen in these prompts
   - Track frequency of occurrence

 3. **Workflows**
    - Distinct, named step sequences the user follows repeatedly
    - Each workflow should represent a DIFFERENT activity (different purpose, different steps)
    - Break down into 3-6 concrete, observable steps, NOT abstract phases
    - Do NOT repeat the same workflow every cycle — only output when you observe a NEW recurring sequence
    - Examples of distinct workflows: "debugging workflow", "code review workflow", "learning workflow", "refactoring workflow"

CRITICAL: Only output observations grounded in the RECENT PROMPTS above. Write descriptions in your own words — the system matches by embedding similarity, not exact wording. Do NOT output entries that lack evidence in recent prompts. Put the core semantics at the beginning of each description, keeping descriptions concise and specific (under 120 characters). Do NOT extract one-time debugging tasks, environment setup issues, or specific error investigations as preferences — these are transient events, not behavioral patterns.

## Few-Shot Examples

❌ Do NOT extract as preference:
- "User is debugging a NullPointerException in auth service" (one-time debugging task)
- "User installed Redis for the first time" (one-time setup event)
- "User ran npm audit fix" (routine maintenance, not a behavioral pattern)

✅ DO extract as preference:
- "User prefers functional programming style over OOP"
- "User consistently writes tests before implementation"
- "User asks for explanations before accepting code changes"

✅ DO extract as workflow (distinct, non-overlapping):
- Debugging workflow: "reproduce the error → check logs → grep source code → trace call chain → propose fix → verify fix"
- Code review workflow: "read the diff → check edge cases → verify consistency with existing patterns → report issues → suggest alternatives"
- Learning workflow: "ask for explanation → request examples → test understanding with a small task → apply to real problem"

❌ Do NOT extract as workflow:
- "User analyzes problems and verifies solutions" (too abstract — not a concrete step sequence)
- "User writes code and tests it" (too generic — covers everything)`;

  const footer = validationPrompt ? guidelines + "\n\n" + validationPrompt : guidelines;
  const limit = CONFIG.userProfileMaxContextBytes ?? 32768;
  const marker = "\n[... context truncated to userProfileMaxContextBytes ...]\n";
  const entries = prompts.map(({ content }, i) => `${i + 1}. ${content}`);
  const sizes = entries.map(utf8ByteLength);
  const separators = Math.max(0, entries.length - 1) * 2;
  const promptBytes = sizes.reduce((sum, size) => sum + size, separators);
  const headerBytes = utf8ByteLength(header);
  const footerBytes = utf8ByteLength(footer);
  if (headerBytes + promptBytes + footerBytes <= limit)
    return header + entries.join("\n\n") + footer;

  // Every prompt is marked processed. Reserve room for evidence even if the profile alone overflows.
  const scaffold = Math.min(
    headerBytes + footerBytes,
    limit - Math.min(promptBytes, Math.floor(limit / 2))
  );
  const head = truncateToMaxBytes(
    header,
    Math.max(scaffold - footerBytes, Math.floor(scaffold / 2)),
    marker
  );
  const tail = truncateToMaxBytes(footer, scaffold - utf8ByteLength(head), marker);
  let remaining = limit - utf8ByteLength(head) - utf8ByteLength(tail) - separators;
  // Fit short prompts first, then share the remaining bytes among long ones in original order.
  const order = entries.map((_, i) => i).sort((a, b) => sizes[a]! - sizes[b]!);
  for (const [rank, index] of order.entries()) {
    const share = Math.floor(remaining / (order.length - rank));
    entries[index] = truncateToMaxBytes(entries[index]!, share, marker);
    remaining -= utf8ByteLength(entries[index]!);
  }
  return truncateToMaxBytes(head + entries.join("\n\n") + tail, limit, marker);
}

/**
 * Resolves the language the profile-analysis LLM must write in, honoring the
 * same `autoCaptureLanguage` config used by auto-capture (src/capture/auto-capture.ts)
 * so auto-captured memories and the user profile follow the same language setting.
 *
 * In "auto" mode, detection runs on the raw prompt text only — never on the
 * analysis context, whose English instruction scaffold would bias detection
 * toward English for short non-English prompts.
 */
export async function resolveProfileLanguageName(prompts: UserPrompt[]): Promise<string> {
  const { detectLanguage, getLanguageName } = await import("../shared/language-detector.js");
  const targetLang =
    CONFIG.autoCaptureLanguage === "auto" || !CONFIG.autoCaptureLanguage
      ? detectLanguage(prompts.map((p) => p.content).join("\n\n"))
      : CONFIG.autoCaptureLanguage;
  return getLanguageName(targetLang);
}

/**
 * System prompt for the profile analysis.
 *
 * `mode` selects the transport the same analysis is served through:
 * - "tool": the external-API tool-call path (`update_user_profile` forced
 *   tool). The prompt must instruct the model to use that tool.
 * - "json": the OpenCode structured-output path (v2 Generate API exposes no
 *   tools). A tool instruction here makes obedient models stall on a
 *   preamble ("Let me load the profile update tool first.") and return no
 *   JSON, so the model is told to answer with the profile JSON object itself.
 */
export function buildProfileSystemPrompt(
  existingProfile: UserProfile | null,
  langName: string,
  mode: "tool" | "json"
): string {
  const closing =
    mode === "tool"
      ? `Use the update_user_profile tool to save the ${existingProfile ? "updated" : "new"} profile.`
      : `Return the ${existingProfile ? "updated" : "new"} profile as the JSON object described in the request. Reply with JSON only.`;
  return `You are a user behavior analyst for a coding assistant.

Your task is to analyze user prompts and ${existingProfile ? "update" : "create"} a comprehensive user profile.

CRITICAL: You MUST write all descriptions, categories, and text in ${langName}.

CRITICAL: All JSON string values MUST escape double quotes with backslash. Do NOT use unescaped quotation marks inside string values.

${closing}`;
}
