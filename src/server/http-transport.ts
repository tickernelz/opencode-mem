import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { CONFIG } from "../config.js";
import { resolveNodeHttpIdleTimeoutMs } from "../shared/request-timeouts.js";

/**
 * Runtime-portable HTTP server handle.
 *
 * Under Bun we delegate to `Bun.serve` which is the fastest path on that
 * runtime. Under Node we use `node:http` and adapt between IncomingMessage/
 * ServerResponse and the Web `Request`/`Response` primitives used by the
 * fetch-style handler.
 *
 * Both paths expose the same minimal surface — `stop()` and `url` — that the
 * rest of this class relies on, so the WebServer class itself does not need
 * to branch.
 */
export interface PortableServerHandle {
  stop(): void;
}

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

type NodeEventSource = {
  on(event: string, listener: (...args: any[]) => void): unknown;
};

export function attachNodeDisconnectHandlers(
  req: NodeEventSource & {
    aborted: boolean;
    complete: boolean;
    socket: NodeEventSource;
  },
  res: NodeEventSource & { writableEnded: boolean },
  onDisconnect: () => void
): void {
  let disconnected = false;
  const disconnectOnce = () => {
    if (disconnected || res.writableEnded) return;
    disconnected = true;
    onDisconnect();
  };

  req.on("aborted", disconnectOnce);
  req.on("close", () => {
    if (req.aborted || !req.complete) disconnectOnce();
  });
  req.socket.on("error", disconnectOnce);
  req.socket.on("close", disconnectOnce);
  res.on("close", disconnectOnce);
}

/**
 * Decide whether the Node IncomingMessage carries a body that must be
 * wrapped as a WHATWG ReadableStream.
 *
 * Attaching `Readable.toWeb(req)` for every non-GET/HEAD method leaves the
 * stream unread when clients send no body (common for Web UI POSTs). Then
 * `req.complete` stays false and keepAlive/headersTimeout (~10s) destroy the
 * socket while long-running handlers are still awaiting — see #542.
 */
export function nodeIncomingHasBody(
  req: { headers: IncomingMessage["headers"] },
  method: string
): boolean {
  if (method === "GET" || method === "HEAD") return false;
  if (req.headers["transfer-encoding"]) return true;
  const raw = req.headers["content-length"];
  if (raw == null) return false;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const length = Number(value);
  return Number.isFinite(length) && length > 0;
}

export function serveFetch(opts: {
  port: number;
  hostname: string;
  fetch: (req: Request) => Promise<Response>;
}): PortableServerHandle {
  if (isBun) {
    const bunHandle = (
      globalThis as unknown as { Bun: { serve: (opts: unknown) => { stop: () => void } } }
    ).Bun.serve({
      port: opts.port,
      hostname: opts.hostname,
      fetch: opts.fetch,
    });
    return { stop: () => bunHandle.stop() };
  }

  // Node path: wrap node:http around the fetch-style handler. The adapter
  // converts IncomingMessage → Web Request and Web Response → ServerResponse.
  // Bodies stream both directions via the WHATWG Streams ↔ Node Streams
  // helpers that ship with Node 18+.
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let destroyed = false;
    const abortController = new AbortController();
    const cleanup = () => {
      if (destroyed) return;
      destroyed = true;
      abortController.abort();
      if (!res.writableEnded) res.destroy();
      if (!req.socket.destroyed) req.socket.destroy();
    };
    attachNodeDisconnectHandlers(req, res, cleanup);

    try {
      const url = `http://${opts.hostname}:${opts.port}${req.url ?? "/"}`;
      const method = req.method ?? "GET";
      const hasBody = nodeIncomingHasBody(req, method);
      const webReq = new Request(url, {
        method,
        headers: req.headers as Record<string, string>,
        body: hasBody ? (Readable.toWeb(req) as unknown as ReadableStream) : undefined,
        signal: abortController.signal,
        ...(hasBody ? ({ duplex: "half" } as Record<string, unknown>) : {}),
      });

      const webRes = await opts.fetch(webReq);
      if (destroyed) return;
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, name) => res.setHeader(name, value));
      res.setHeader("Connection", "close");

      if (webRes.body) {
        const src = Readable.fromWeb(
          webRes.body as unknown as Parameters<typeof Readable.fromWeb>[0]
        );
        res.on("close", () => {
          if (!src.destroyed) src.destroy();
        });
        src.pipe(res);
      } else {
        res.end();
      }
    } catch (error) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain");
      }
      if (!res.writableEnded) {
        res.end(`Internal Server Error: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });

  // Surface EADDRINUSE synchronously so callers can detect the
  // already-running-instance case the same way they do under Bun.
  let listenError: Error | undefined;
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      listenError = err;
    }
  });
  // exclusive: false disables SO_EXCLUSIVEADDRUSE on Windows, allowing
  // rebind after a crashed predecessor left orphaned sockets behind.
  server.listen({ port: opts.port, host: opts.hostname, reuseAddr: true, exclusive: false });
  server.unref();
  server.timeout = resolveNodeHttpIdleTimeoutMs(CONFIG.userProfileCleanupTimeoutMs);
  server.keepAliveTimeout = 10000;
  server.headersTimeout = 11000;

  if (listenError) {
    throw listenError;
  }
  return {
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
