import type { MemOpencodeClient } from "../host/mem-host.js";
import { CONFIG } from "../config.js";
import { loadOpencodeProvider } from "./opencode-provider-loader.js";

let _cachedClient: MemOpencodeClient | null = null;
let _cachedProvider: string | null = null;
let _cachedModel: string | null = null;

export async function getOpenCodeClient(): Promise<MemOpencodeClient> {
  const provider = CONFIG.opencodeProvider!;
  const model = CONFIG.opencodeModel!;

  if (!provider || !model) {
    throw new Error("opencode-mem: opencodeProvider and opencodeModel must be configured");
  }

  if (_cachedClient && _cachedProvider === provider && _cachedModel === model) {
    return _cachedClient;
  }

  const { ensureProviderConnected, getV2Client } = await loadOpencodeProvider();

  // One refresh-on-miss before failing: user-config providers register
  // seconds after plugin setup, so the init snapshot may lag the host.
  if (!(await ensureProviderConnected(provider))) {
    throw new Error(
      `opencode provider '${provider}' is not connected. Check your opencode provider configuration.`
    );
  }

  const client = getV2Client();
  if (!client) {
    throw new Error("opencode-mem: v2 client not initialized");
  }

  _cachedClient = client;
  _cachedProvider = provider;
  _cachedModel = model;
  return client;
}
