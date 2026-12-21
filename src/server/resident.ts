import { memoryClient } from "../memory/client.js";
import { log } from "../shared/logger.js";
import { retainPluginTurso } from "../storage/turso/plugin-refs.js";
import { assertWebServerNetworkAuth } from "./web-api-auth.js";
import { WebServer, type WebServerConfig } from "./web-server.js";

interface Location {
  config: WebServerConfig;
  takeover: () => Promise<void>;
  exhausted: () => void;
}

export interface WebLocation {
  ready: Promise<void>;
  getUrl(): string;
  isServerOwner(): boolean;
  detach(): void;
}

// Each location can evaluate the package separately. Publish the intent before
// claiming storage so even a still-warming old install cannot pin its generation.
const key = Symbol.for("opencode-mem.web.resident");
type Slot = {
  identity: string;
  previous?: Promise<void>;
  resident?: Resident;
  closing?: Promise<void>;
};
const host = globalThis as typeof globalThis & { [key]?: Slot };

class Resident {
  readonly server: WebServer;
  readonly ready: Promise<void>;
  private locations = new Set<Location>();
  private started = false;

  constructor(
    private slot: Slot,
    config: WebServerConfig
  ) {
    this.server = new WebServer(config);
    retainPluginTurso();
    process.once("beforeExit", this.beforeExit);
    this.ready = this.server.start().then(
      () => {
        this.started = true;
      },
      async (error) => {
        await this.stop();
        throw error;
      }
    );
  }

  private beforeExit = () => {
    void this.stop().catch((error) => log("Web server shutdown failed", { error: String(error) }));
  };

  stop(): Promise<void> {
    if (this.slot.closing) return this.slot.closing;
    process.off("beforeExit", this.beforeExit);
    this.locations.clear();
    this.slot.resident = undefined;
    this.slot.closing = this.server.stop().finally(() => memoryClient.close());
    return this.slot.closing;
  }

  private get owner(): Location | undefined {
    return this.locations.values().next().value;
  }

  private route(location: Location) {
    this.server.reconfigure(location.config);
    this.server.setOnTakeoverCallback(location.takeover);
    this.server.setOnPortsExhaustedCallback(location.exhausted);
  }

  attach(location: Location): WebLocation {
    if (!this.owner) this.route(location);
    this.locations.add(location);
    return {
      ready: this.ready,
      getUrl: () => this.server.getUrl(),
      isServerOwner: () => this.owner === location && this.server.isServerOwner(),
      detach: () => {
        const wasOwner = this.owner === location;
        if (!this.locations.delete(location) || !wasOwner) return;
        if (this.owner) return this.route(this.owner);
        if (!this.started) return this.beforeExit();
        // Keep auth and the bound socket, not project writes, providers or TUI.
        const { host, port, enabled, apiToken, auth } = location.config;
        this.server.reconfigure({ host, port, enabled, apiToken, auth });
      },
    };
  }
}

export async function prepareWebServer(
  enabled: boolean,
  hostname: string,
  port: number,
  storagePath: string
) {
  const identity = JSON.stringify([import.meta.url, enabled, hostname, port, storagePath]);
  let slot = host[key];
  if (!slot || slot.identity !== identity || slot.closing) {
    const previous = slot?.resident?.stop() ?? slot?.closing ?? slot?.previous;
    slot = { identity, previous };
    host[key] = slot;
  }
  await slot.previous;
  slot.previous = undefined;
  const current = slot;
  return {
    attach(location: Location): WebLocation | undefined {
      if (!enabled || host[key] !== current || current.closing) return;
      if (location.config.host !== hostname || location.config.port !== port) return;
      const { config } = location;
      assertWebServerNetworkAuth(config.host, config.apiToken, config.auth?.isEnabled());
      current.resident ??= new Resident(current, config);
      return current.resident.attach(location);
    },
    async shutdown() {
      if (host[key] === current) delete host[key];
      await (current.resident?.stop() ?? current.closing);
    },
  };
}
