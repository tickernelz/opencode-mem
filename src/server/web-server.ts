import { log } from "../shared/logger.js";
import { assertWebServerNetworkAuth } from "./web-api-auth.js";
import { WebAuth } from "./web-auth.js";
import { type ProviderDirectoryEntry } from "./api-handlers.js";
import { type PortableServerHandle, serveFetch } from "./http-transport.js";
import { routeRequest } from "./http-routes.js";

const MIN_FAILED_TAKEOVERS = 3;

/**
 * Port fallback policy for the takeover loop. A port that fails to bind AND
 * answers no HTTP is treated as orphaned Windows kernel residue; after
 * `minFailedTakeovers` consecutive failed takeovers the web server moves to
 * `currentPort + 1`, bounded by `maxFallbackPort`.
 */
export function nextFallbackPort(
  currentPort: number,
  failedTakeovers: number,
  maxFallbackPort: number,
  minFailedTakeovers: number = MIN_FAILED_TAKEOVERS
): number {
  if (failedTakeovers < minFailedTakeovers || currentPort >= maxFallbackPort) {
    return currentPort;
  }
  return currentPort + 1;
}

export interface WebServerConfig {
  port: number;
  host: string;
  enabled: boolean;
  auth?: WebAuth;
  apiToken?: string;
  /** Project root used for project-scoped config writes and reloads. */
  projectDirectory?: string;
  /** Fresh provider directory straight from the host (snapshot may be empty). */
  loadProviderDirectory?: () => Promise<ProviderDirectoryEntry[]>;
  /** Reloads the running config after a config file write. */
  reloadConfig?: () => void;
}

export class WebServer {
  private server: PortableServerHandle | null = null;
  private config: WebServerConfig;
  private isOwner: boolean = false;
  private startPromise: Promise<void> | null = null;
  private lifetime = new AbortController();
  private healthCheckInterval: NodeJS.Timeout | null = null;
  private onTakeoverCallback: (() => Promise<void>) | null = null;
  private onPortsExhaustedCallback: (() => void) | null = null;
  private portsExhaustedNotified = false;
  private takeoverFailures: number = 0;
  private readonly maxFallbackPort: number;

  constructor(config: WebServerConfig) {
    this.config = { ...config };
    this.maxFallbackPort = config.port + 10;
  }

  reconfigure(config: WebServerConfig): void {
    const { host, port } = this.config;
    assertWebServerNetworkAuth(host, config.apiToken, config.auth?.isEnabled() ?? false);
    this.config = { ...config, host, port };
    this.onTakeoverCallback = null;
    this.onPortsExhaustedCallback = null;
  }

  setOnTakeoverCallback(callback: () => Promise<void>): void {
    this.onTakeoverCallback = callback;
  }

  setOnPortsExhaustedCallback(callback: () => void): void {
    this.onPortsExhaustedCallback = callback;
  }

  async start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }

    if (this.lifetime.signal.aborted) {
      this.lifetime = new AbortController();
      this.takeoverFailures = 0;
      this.portsExhaustedNotified = false;
    }
    this.startPromise = this._start(this.lifetime.signal);
    return this.startPromise;
  }

  private async _start(signal: AbortSignal): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    assertWebServerNetworkAuth(
      this.config.host,
      this.config.apiToken,
      this.config.auth?.isEnabled() ?? false
    );

    try {
      const server = await serveFetch({
        port: this.config.port,
        hostname: this.config.host,
        fetch: this.handleRequest.bind(this),
      });
      if (signal.aborted) {
        server.stop();
        return;
      }
      this.server = server;
      this.config.port = server.port;
      this.isOwner = true;
    } catch (error) {
      if (signal.aborted) return;
      const errorMsg = String(error);

      if (
        (error as NodeJS.ErrnoException | null)?.code === "EADDRINUSE" ||
        errorMsg.includes("EADDRINUSE") ||
        errorMsg.includes("address already in use") ||
        /Failed to start server.*Is port \d+ in use/.test(errorMsg)
      ) {
        this.isOwner = false;
        this.server = null;
        this.startHealthCheckLoop();
      } else {
        this.isOwner = false;
        this.server = null;
        log("Web server failed to start", { error: errorMsg });
        throw error;
      }
    }
  }

  private startHealthCheckLoop(): void {
    if (this.healthCheckInterval) {
      return;
    }

    const interval = setInterval(async () => {
      const isAvailable = await this.checkServerAvailable();

      if (this.healthCheckInterval === interval && !isAvailable) {
        this.stopHealthCheckLoop();
        await this.attemptTakeover();
      }
    }, 30_000);
    this.healthCheckInterval = interval;
    interval.unref?.();
  }

  private stopHealthCheckLoop(): void {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
  }

  private async attemptTakeover(): Promise<void> {
    const { signal } = this.lifetime;
    if (signal.aborted || this.isOwner || this.portsExhaustedNotified) return;
    // prevent thundering herd: multiple non-owners racing to bind port
    const jitterMs = 500 + Math.random() * 1000;
    await new Promise((resolve) => setTimeout(resolve, jitterMs).unref());
    if (signal.aborted) return;

    const available = await this.checkServerAvailable();
    if (signal.aborted) return;
    if (available) {
      // The original owner recovered. Reset the failure counter so a stale
      // count can't advance the port on the next, unrelated failure.
      this.takeoverFailures = 0;
      this.startHealthCheckLoop();
      return;
    }

    // Windows can leave an orphaned LISTEN socket in the TCP table after a
    // crash: the port refuses to bind (EADDRINUSE) yet nothing answers HTTP,
    // so repeated takeovers fail forever. After a few consecutive failures,
    // fall back to a free neighbor port instead of looping.
    this.takeoverFailures += 1;
    const nextPort = nextFallbackPort(
      this.config.port,
      this.takeoverFailures,
      this.maxFallbackPort
    );
    if (nextPort !== this.config.port) {
      this.takeoverFailures = 0;
      log("Web server port held by a non-responsive process; falling back to next port", {
        previousPort: this.config.port,
        newPort: nextPort,
      });
      this.config.port = nextPort;
    } else if (
      this.config.port >= this.maxFallbackPort &&
      this.takeoverFailures >= MIN_FAILED_TAKEOVERS
    ) {
      // Every candidate port is held by a non-responsive process. Stop the
      // health loop instead of retrying every five seconds forever.
      this.stopHealthCheckLoop();
      this.notifyPortsExhausted();
      return;
    }

    try {
      this.startPromise = this._start(signal);
      await this.startPromise;
    } catch {
      if (!signal.aborted) this.startHealthCheckLoop();
      return;
    }

    if (!signal.aborted && this.isOwner) {
      this.takeoverFailures = 0;
      log("Web server takeover successful", { port: this.config.port });

      if (this.onTakeoverCallback) {
        try {
          await this.onTakeoverCallback();
        } catch (error) {
          log("Takeover callback error", { error: String(error) });
        }
      }
    }
  }

  private notifyPortsExhausted(): void {
    if (this.portsExhaustedNotified) return;
    this.portsExhaustedNotified = true;
    log("Web server unavailable: every candidate port is held by a non-responsive process", {
      port: this.config.port,
      maxFallbackPort: this.maxFallbackPort,
    });
    try {
      this.onPortsExhaustedCallback?.();
    } catch (error) {
      log("Ports exhausted callback error", { error: String(error) });
    }
  }

  async stop(): Promise<void> {
    this.lifetime.abort();
    this.startPromise = null;
    this.stopHealthCheckLoop();

    if (!this.isOwner || !this.server) {
      return;
    }

    this.server.stop();
    this.server = null;
    this.isOwner = false;
  }

  isRunning(): boolean {
    return this.server !== null;
  }

  isServerOwner(): boolean {
    return this.isOwner;
  }

  getUrl(): string {
    return `http://${this.config.host}:${this.config.port}`;
  }

  async checkServerAvailable(): Promise<boolean> {
    try {
      const headers = this.config.apiToken
        ? { Authorization: `Bearer ${this.config.apiToken}` }
        : undefined;
      // With an API token, probe authenticated /api/v2/stats?probe=1 (cheap) so we
      // prove ownership without walking shards or scanning logs. Health stays
      // unauthenticated and is only safe when no token is configured.
      const endpoint = this.config.apiToken ? "/api/v2/stats?probe=1" : "/api/v2/health";
      const response = await fetch(`${this.getUrl()}${endpoint}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) return false;
      // Fallback spans 10 neighbor ports; any 2xx from an unrelated local
      // service must not be mistaken for an opencode-mem owner. Require the
      // response to carry our API envelope.
      const body = (await response.json()) as { success?: boolean; status?: string };
      if (endpoint === "/api/v2/health") {
        return body.success === true && body.status === "ok";
      }
      return body.success === true;
    } catch {
      return false;
    }
  }

  private handleRequest(req: Request, disableIdleTimeout?: () => void): Promise<Response> {
    return routeRequest(req, this.config, disableIdleTimeout);
  }
}
export async function startWebServer(config: WebServerConfig): Promise<WebServer> {
  const server = new WebServer(config);
  await server.start();
  return server;
}
export { attachNodeDisconnectHandlers, nodeIncomingHasBody } from "./http-transport.js";
