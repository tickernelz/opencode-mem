/** Upper bound for LLM-inferred preference confidence (0–1 scale). */
export const USER_PROFILE_LLM_CONFIDENCE_MAX = 1;

/** Shared analysis schema for OpenCode structured output and external tool calls. */
export function createUserProfileAnalysisSchema(z: typeof import("zod").z) {
  return z.object({
    preferences: z.array(
      z.object({
        category: z.string(),
        description: z.string(),
        confidence: z.number().min(0).max(USER_PROFILE_LLM_CONFIDENCE_MAX),
        evidence: z.array(z.string()),
      })
    ),
    patterns: z.array(
      z.object({
        category: z.string(),
        description: z.string(),
      })
    ),
    workflows: z.array(
      z.object({
        description: z.string(),
        steps: z.array(z.string()),
      })
    ),
    validations: z
      .array(
        z.object({
          index: z.number(),
          verdict: z.enum([
            "confirmed",
            "contradicted",
            "no_evidence",
            "inaccurate",
            "oversimplified",
          ]),
          reason: z.string(),
        })
      )
      .optional(),
  });
}

export function createUserProfileToolSchema(existingProfile: boolean) {
  return {
    type: "function" as const,
    function: {
      name: "update_user_profile",
      description: existingProfile
        ? "Update existing user profile with new insights"
        : "Create new user profile",
      parameters: {
        type: "object",
        properties: {
          preferences: {
            type: "array",
            items: {
              type: "object",
              properties: {
                category: { type: "string" },
                description: { type: "string" },
                confidence: {
                  type: "number",
                  minimum: 0,
                  maximum: USER_PROFILE_LLM_CONFIDENCE_MAX,
                },
                evidence: { type: "array", items: { type: "string" }, maxItems: 3 },
              },
              required: ["category", "description", "confidence", "evidence"],
            },
          },
          patterns: {
            type: "array",
            items: {
              type: "object",
              properties: {
                category: { type: "string" },
                description: { type: "string" },
              },
              required: ["category", "description"],
            },
          },
          workflows: {
            type: "array",
            items: {
              type: "object",
              properties: {
                description: { type: "string" },
                steps: { type: "array", items: { type: "string" } },
              },
              required: ["description", "steps"],
            },
          },
          validations: {
            type: "array",
            items: {
              type: "object",
              properties: {
                index: { type: "number" },
                verdict: {
                  type: "string",
                  enum: [
                    "confirmed",
                    "contradicted",
                    "no_evidence",
                    "inaccurate",
                    "oversimplified",
                  ],
                },
                reason: { type: "string" },
              },
              required: ["index", "verdict", "reason"],
            },
          },
        },
        required: ["preferences", "patterns", "workflows"],
      },
    },
  };
}
