import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
/** Last host-reported session model from `chat.params` / the V2 context hook. */
let rememberedSessionModel: { providerID: string; modelID: string } | undefined;

/**
 * Remember the concrete model the host is using for the current session.
 * OpenCode v2 no longer writes `model.json`, so profile-learning and other
 * non-prompt structured-output paths need this in-process fallback for
 * `opencodeModel: "inherit"` (issue #453).
 */
export function rememberSessionModel(providerID: string, modelID: string): void {
  if (!providerID || !modelID || modelID === "inherit") return;
  rememberedSessionModel = { providerID, modelID };
}

/** Test helper: drop the in-process session model between cases. */
export function clearRememberedSessionModelForTests(): void {
  rememberedSessionModel = undefined;
}

/**
 * Resolve `opencodeModel: "inherit"` to a concrete provider/model.
 *
 * Prefer an explicit prompt-recorded model (auto-capture path). Otherwise use
 * the last host-reported session model, then OpenCode's recent `model.json`
 * list (v1 hosts), so profile-learning / conflict / dedup paths don't send the
 * literal model id "inherit" (ProviderModelNotFoundError).
 */
export function resolveOpencodeModelRef(opts: {
  providerID: string;
  modelID: string;
  prompt?: { providerId?: string | null; modelId?: string | null };
}): { providerID: string; modelID: string } {
  if (opts.modelID !== "inherit") {
    return { providerID: opts.providerID, modelID: opts.modelID };
  }

  if (opts.prompt?.providerId && opts.prompt?.modelId) {
    return { providerID: opts.prompt.providerId, modelID: opts.prompt.modelId };
  }

  if (rememberedSessionModel) {
    return rememberedSessionModel;
  }

  const recent = readRecentOpencodeModel(opts.providerID);
  if (recent) return recent;

  throw new Error(
    "opencode-mem: opencodeModel is 'inherit' but no session model was recorded and no recent OpenCode model is available"
  );
}

function readRecentOpencodeModel(
  preferredProvider?: string
): { providerID: string; modelID: string } | undefined {
  try {
    // OpenCode state path mirrors `opencode debug paths` → state.
    const stateDir = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
    const modelPath = join(stateDir, "opencode", "model.json");
    if (!existsSync(modelPath)) return undefined;
    const raw = JSON.parse(readFileSync(modelPath, "utf8")) as {
      recent?: Array<{ providerID?: string; modelID?: string }>;
    };
    const recent = Array.isArray(raw.recent) ? raw.recent : [];
    const match =
      (preferredProvider
        ? recent.find((r) => r.providerID === preferredProvider && r.modelID)
        : undefined) ?? recent.find((r) => r.providerID && r.modelID);
    if (!match?.providerID || !match.modelID) return undefined;
    return { providerID: match.providerID, modelID: match.modelID };
  } catch {
    return undefined;
  }
}
