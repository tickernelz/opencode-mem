import { log } from "../shared/logger.js";
import { CONFIG } from "../config.js";
import type { UserPrompt } from "./user-prompt/user-prompt-manager.js";
import { userProfileManager } from "./user-profile/user-profile-manager.js";
import type { UserProfile, UserProfileData } from "./user-profile/types.js";
import { loadOpencodeProvider } from "../ai/opencode-provider-loader.js";
import { bearerAuthHeader } from "../ai/local-endpoint.js";

import { buildProfileSystemPrompt } from "./profile-analysis-prompts.js";
import {
  createUserProfileAnalysisSchema,
  createUserProfileToolSchema,
} from "./profile-analysis-schema.js";

type AnalysisResult = { raw: UserProfileData; merged: UserProfileData | null };

/**
 * Outer safety-net timeout wrapping one structured-output call: the configured
 * timeout plus a fixed margin, so the inner, more informative provider
 * timeout always fires first. Local (not imported from config.ts) because
 * subprocess test scenarios mock the config module with a minimal export
 * surface.
 */
function outerStructuredTimeoutMs(configured: number | undefined): number {
  return (configured ?? 90_000) + 30_000;
}

export async function analyzeUserProfile(
  context: string,
  existingProfile: UserProfile | null,
  langName: string,
  directory: string
): Promise<AnalysisResult | null> {
  // Outer safety net for the structured-output call. Derived from the same
  // configured timeout the inner (informative) structured-output timeout uses,
  // plus a margin, so the inner one always fires first and the error message
  // names the real cause instead of a generic race timeout.
  const outerTimeoutMs = outerStructuredTimeoutMs(CONFIG.opencodeTimeoutMs);
  let opencodeProviderError: unknown;
  if (CONFIG.opencodeProvider && CONFIG.opencodeModel) {
    const systemPrompt = buildProfileSystemPrompt(existingProfile, langName, "json");
    log("user-profile-learning: analyze called", { hasProfile: !!existingProfile });
    log("user-profile-learning: trying opencode provider");
    // The try/catch boundary is the provider only: LLM client construction,
    // the structured-output call, and schema binding. Stored-profile parsing
    // and merging happen AFTER a successful LLM response and outside this
    // try — a cold-storage read/parse/merge failure must propagate to the
    // caller (logged + rethrown there), never be mistaken for a provider
    // fault that silently falls back to the external API and then
    // re-reads/re-merges the same broken storage.
    let rawData: UserProfileData | null = null;
    try {
      const { generateStructuredOutput } = await loadOpencodeProvider();
      const { getOpenCodeClient } = await import("../ai/profile-llm-client.js");

      log("user-profile-learning: opencode provider diag", {
        provider: CONFIG.opencodeProvider,
        model: CONFIG.opencodeModel,
        ...(CONFIG.opencodeVariant ? { variant: CONFIG.opencodeVariant } : {}),
      });

      const v2Client = await getOpenCodeClient();

      const { z } = await import("zod");
      const schema = createUserProfileAnalysisSchema(z);

      log("user-profile-learning: calling LLM", { contextLen: context.length });

      const result = await Promise.race([
        generateStructuredOutput({
          client: v2Client,
          directory,
          providerID: CONFIG.opencodeProvider,
          modelID: CONFIG.opencodeModel,
          ...(CONFIG.opencodeVariant ? { variant: CONFIG.opencodeVariant } : {}),
          systemPrompt,
          userPrompt: context,
          schema,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("user-profile-learning: timeout")), outerTimeoutMs)
        ),
      ]);

      log("user-profile-learning: LLM returned", {
        prefCount: result.preferences?.length,
        patCount: result.patterns?.length,
        wfCount: result.workflows?.length,
      });

      rawData = result as unknown as UserProfileData;
    } catch (e) {
      opencodeProviderError = e;
      log("user-profile-learning: opencode provider failed, falling back to external API", {
        error: String(e),
      });
    }

    // Stored-profile parse/merge runs only after a native success and is
    // deliberately OUTSIDE the provider catch: storage faults here are not
    // provider faults and must not trigger the external fallback.
    if (rawData !== null) {
      if (existingProfile) {
        const existingData: UserProfileData = JSON.parse(existingProfile.profileData);
        const merged = await userProfileManager.mergeProfileData(
          existingData,
          rawData as unknown as Partial<UserProfileData>,
          undefined,
          existingProfile.id,
          directory
        );
        return { raw: rawData, merged };
      }
      return { raw: rawData, merged: null };
    }
  }

  if (!CONFIG.memoryModel || !CONFIG.memoryApiUrl) {
    if (opencodeProviderError) {
      throw opencodeProviderError;
    }
    log("User Profile Config Check Failed:", {
      memoryModel: CONFIG.memoryModel,
      memoryApiUrl: CONFIG.memoryApiUrl,
    });
    throw new Error("External API not configured for user memory learning");
  }

  const { AIProviderFactory } = await import("../ai/ai-provider-factory.js");
  const { buildMemoryProviderConfig } = await import("../ai/provider-config.js");

  const providerConfig = buildMemoryProviderConfig(CONFIG);

  const provider = AIProviderFactory.createProvider(CONFIG.memoryProvider, providerConfig);

  const toolSchema = createUserProfileToolSchema(Boolean(existingProfile));

  const result = await provider.executeToolCall(
    buildProfileSystemPrompt(existingProfile, langName, "tool"),
    context,
    toolSchema,
    `user-profile-${Date.now()}`
  );

  if (!result.success || !result.data) {
    throw new Error(result.error || "Failed to analyze user profile");
  }

  const rawData = result.data as UserProfileData;

  if (existingProfile) {
    const existingData: UserProfileData = JSON.parse(existingProfile.profileData);
    const merged = await userProfileManager.mergeProfileData(
      existingData,
      rawData,
      undefined,
      existingProfile.id,
      directory
    );
    return { raw: rawData, merged };
  }

  return { raw: rawData, merged: null };
}

type LearningPathsResult = { paths: { topic: string; chain: string[]; description: string }[] };

export async function buildLearningPaths(
  prompts: UserPrompt[],
  profileId: string,
  directory: string
): Promise<void> {
  const promptTexts = prompts.map((p, i) => `${i + 1}. ${p.content}`).join("\n");
  const systemPrompt =
    "You are a learning path analyst. Identify causal chains across a user's prompts. Output valid JSON.";
  const userPrompt = `Analyze these user prompts for causal learning chains:

${promptTexts}

Identify sequences where earlier prompts led to later ones (e.g. "learned X → applied X → refined X"). Return JSON:
{ "paths": [{ "topic": "string", "chain": ["step1", "step2", "step3"], "description": "one sentence summary" }] }
If no clear chains, return { "paths": [] }.`;

  let result: LearningPathsResult | null = null;

  if (CONFIG.opencodeProvider && CONFIG.opencodeModel) {
    try {
      const { z } = await import("zod");
      const { generateStructuredOutput } = await loadOpencodeProvider();
      const { getOpenCodeClient } = await import("../ai/profile-llm-client.js");

      let v2Client;
      try {
        v2Client = await getOpenCodeClient();
      } catch {
        // provider not available, skip learning paths
      }
      if (v2Client) {
        result = (await Promise.race([
          generateStructuredOutput({
            client: v2Client,
            directory,
            providerID: CONFIG.opencodeProvider,
            modelID: CONFIG.opencodeModel,
            ...(CONFIG.opencodeVariant ? { variant: CONFIG.opencodeVariant } : {}),
            systemPrompt,
            userPrompt,
            schema: z.object({
              paths: z.array(
                z.object({
                  topic: z.string(),
                  chain: z.array(z.string()),
                  description: z.string(),
                })
              ),
            }),
          }),
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error("learning paths: opencode timeout")),
              outerStructuredTimeoutMs(CONFIG.opencodeTimeoutMs)
            )
          ),
        ])) as LearningPathsResult;
      }
    } catch (e) {
      log("learning paths: native provider failed", { error: String(e) });
    }
  }

  if (!result && CONFIG.memoryModel && CONFIG.memoryApiUrl) {
    try {
      const response = await fetch(`${CONFIG.memoryApiUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...bearerAuthHeader(CONFIG.memoryApiKey),
        },
        body: JSON.stringify({
          model: CONFIG.memoryModel,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          temperature: 0.3,
          response_format: { type: "json_object" },
        }),
        signal: AbortSignal.timeout(60000),
      });

      if (response.ok) {
        const data = (await response.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const content = data.choices?.[0]?.message?.content;
        if (content) result = JSON.parse(content) as LearningPathsResult;
      }
    } catch (e) {
      log("learning paths: external API failed", { error: String(e) });
    }
  }

  if (!result?.paths?.length) return;

  log("learning paths: detected", {
    profileId,
    pathCount: result.paths.length,
    topics: result.paths.map((p) => p.topic).join(", "),
  });

  const profile = await userProfileManager.getProfileById(profileId);
  if (!profile) return;

  const data: UserProfileData = JSON.parse(profile.profileData);
  data.learning_paths = result.paths;
  await userProfileManager.updateProfile(
    profileId,
    data,
    0,
    `Updated learning paths: ${result.paths.map((p) => p.topic).join(", ")}`
  );
}
