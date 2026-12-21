import { log } from "../shared/logger.js";
import { CONFIG } from "../config.js";
import {
  MODEL_ID_PATTERN,
  writeModelOverride,
  type ModelOverride,
} from "../shared/model-config-writer.js";
import { type ApiResponse } from "./api-common.js";

export type ProviderDirectoryEntry = {
  id: string;
  name: string;
  connected: boolean;
  models: Array<{ id: string; name: string }>;
};

export interface ModelProviderStatus {
  /** True when opencodeProvider + explicit opencodeModel are set (not "inherit"). */
  configured: boolean;
  /** True when memoryModel + memoryApiUrl are set (external manual path). */
  externalConfigured: boolean;
  providerID: string | null;
  modelID: string | null;
}

export interface ModelProviderCatalog extends ModelProviderStatus {
  available: boolean;
  reason?: string;
  providers: Array<{
    id: string;
    name: string;
    connected: boolean;
    models: Array<{ id: string; name: string }>;
  }>;
}

function modelProviderStatus(): ModelProviderStatus {
  const configured = Boolean(
    CONFIG.opencodeProvider && CONFIG.opencodeModel && CONFIG.opencodeModel !== "inherit"
  );
  const externalConfigured = Boolean(CONFIG.memoryModel && CONFIG.memoryApiUrl);
  return {
    configured,
    externalConfigured,
    providerID: CONFIG.opencodeProvider ?? null,
    modelID: CONFIG.opencodeModel ?? null,
  };
}

/** Keep the first entry per model id so keyed UI lists cannot crash (#535). */
export function dedupeProviderModelsById(
  models: Array<{ id: string; name: string }>
): Array<{ id: string; name: string }> {
  const seen = new Map<string, { id: string; name: string }>();
  for (const model of models) {
    const id = String(model.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.set(id, { id, name: String(model.name ?? id) });
  }
  return [...seen.values()];
}

export function normalizeProviderDirectory(
  providers: ProviderDirectoryEntry[]
): ProviderDirectoryEntry[] {
  return providers.map((provider) => ({
    ...provider,
    models: dedupeProviderModelsById(provider.models ?? []),
  }));
}

export async function handleGetModelProvider(
  loadDirectory?: () => Promise<ProviderDirectoryEntry[]>
): Promise<ApiResponse<ModelProviderCatalog>> {
  const status = modelProviderStatus();

  try {
    const { loadOpencodeProvider } = await import("../ai/opencode-provider-loader.js");
    const { getProviderCatalog, isProviderConnected } = await loadOpencodeProvider();
    let catalog: ProviderDirectoryEntry[] = getProviderCatalog().map((provider) => ({
      id: provider.id,
      name: provider.name,
      connected: isProviderConnected(provider.id),
      models: provider.models,
    }));
    if (catalog.length === 0 && loadDirectory) {
      catalog = await loadDirectory();
    }
    catalog = normalizeProviderDirectory(catalog);
    if (catalog.length === 0) {
      return {
        success: true,
        data: {
          ...status,
          available: false,
          reason: "provider directory not loaded",
          providers: [],
        },
      };
    }
    return {
      success: true,
      data: { ...status, available: true, providers: catalog },
    };
  } catch (error) {
    return { success: false, error: String(error) };
  }
}

export async function handleSetModelProvider(
  body: unknown,
  projectDirectory?: string,
  reloadConfig?: () => void
): Promise<
  ApiResponse<{
    writtenTo: string;
    providerID: string;
    modelID: string;
    requiresReload: boolean;
  }>
> {
  const input = (body ?? {}) as Partial<ModelOverride>;
  const providerID = typeof input.providerID === "string" ? input.providerID.trim() : "";
  const modelID = typeof input.modelID === "string" ? input.modelID.trim() : "";
  if (!MODEL_ID_PATTERN.test(providerID) || !MODEL_ID_PATTERN.test(modelID)) {
    return {
      success: false,
      error: "providerID and modelID must be non-empty provider/model identifiers",
    };
  }

  try {
    const { initConfig, resolveModelConfigPath } = await import("../config.js");
    const writtenTo = resolveModelConfigPath(projectDirectory);
    writeModelOverride(writtenTo, { providerID, modelID });

    let requiresReload = true;
    if (reloadConfig) {
      reloadConfig();
    } else if (projectDirectory) {
      initConfig(projectDirectory);
    }
    if (reloadConfig || projectDirectory) {
      requiresReload = CONFIG.opencodeProvider !== providerID || CONFIG.opencodeModel !== modelID;
    }

    log("model provider override saved", { writtenTo, providerID, modelID, requiresReload });
    return { success: true, data: { writtenTo, providerID, modelID, requiresReload } };
  } catch (error) {
    log("model provider override failed", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
