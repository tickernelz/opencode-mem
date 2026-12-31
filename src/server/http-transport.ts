import { once } from "node:events";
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
 * Both paths resolve only after binding, including the assigned port for port 0.
 */
export interface PortableServerHandle {
  port: number;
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

export async function serveFetch(opts: {
  port: number;
  hostname: string;
  fetch: (req: Request, disableIdleTimeout?: () => void) => Promise<Response>;
}): Promise<PortableServerHandle> {
  if (isBun) {
    const idleTimeout = 10; // Bun's default, also restored before sending the response.
    const bunHandle = Bun.serve({
      ...opts,
      idleTimeout,
      async fetch(req, server) {
        let suspended = false;
        try {
          return await opts.fetch(req, () => {
            server.timeout(req, 0);
            suspended = true;
          });
        } finally {
          if (suspended && !req.signal.aborted) server.timeout(req, idleTimeout);
        }
      },
    });
    bunHandle.unref();
    return { port: bunHandle.port ?? opts.port, stop: () => bunHandle.stop(true) };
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

  // Node emits bind errors asynchronously. once rejects on 'error' and
  // removes the other listener when either event wins.
  server.listen({ port: opts.port, host: opts.hostname, reuseAddr: true, exclusive: false });
  await once(server, "listening");
  server.unref();
  server.timeout = resolveNodeHttpIdleTimeoutMs(CONFIG.userProfileCleanupTimeoutMs);
  server.keepAliveTimeout = 10000;
  server.headersTimeout = 11000;

  const address = server.address();
  return {
    port: address && typeof address !== "string" ? address.port : opts.port,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
