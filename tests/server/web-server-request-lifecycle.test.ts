import { describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { attachNodeDisconnectHandlers, nodeIncomingHasBody } from "../../src/server/web-server.js";
import {
  EXTERNAL_PROFILE_CLEANUP_TIMEOUT_MS,
  NODE_HTTP_IDLE_TIMEOUT_MS,
  OPENCODE_PROFILE_CLEANUP_TIMEOUT_MS,
  USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX,
  resolveNodeHttpIdleTimeoutMs,
} from "../../src/shared/request-timeouts.js";

class RequestStub extends EventEmitter {
  aborted = false;
  complete = false;
  socket = new EventEmitter();
}

class ResponseStub extends EventEmitter {
  writableEnded = false;
}

describe("Node web request lifecycle", () => {
  it("does not disconnect when a fully consumed request body emits close", () => {
    const req = new RequestStub();
    const res = new ResponseStub();
    let disconnects = 0;
    req.complete = true;

    attachNodeDisconnectHandlers(req, res, () => {
      disconnects += 1;
    });
    req.emit("close");

    expect(disconnects).toBe(0);
  });

  it("disconnects once when the client aborts before the response ends", () => {
    const req = new RequestStub();
    const res = new ResponseStub();
    let disconnects = 0;

    attachNodeDisconnectHandlers(req, res, () => {
      disconnects += 1;
    });
    req.aborted = true;
    req.emit("aborted");
    req.emit("close");
    res.emit("close");

    expect(disconnects).toBe(1);
  });

  it("ignores response close after a completed response", () => {
    const req = new RequestStub();
    const res = new ResponseStub();
    let disconnects = 0;
    res.writableEnded = true;

    attachNodeDisconnectHandlers(req, res, () => {
      disconnects += 1;
    });
    res.emit("close");
    req.socket.emit("close");

    expect(disconnects).toBe(0);
  });

  it("keeps the HTTP timeout above every cleanup deadline", () => {
    expect(NODE_HTTP_IDLE_TIMEOUT_MS).toBeGreaterThan(EXTERNAL_PROFILE_CLEANUP_TIMEOUT_MS);
    expect(NODE_HTTP_IDLE_TIMEOUT_MS).toBeGreaterThan(OPENCODE_PROFILE_CLEANUP_TIMEOUT_MS);

    const raised = resolveNodeHttpIdleTimeoutMs(USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX);
    expect(raised).toBeGreaterThan(USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX);
    expect(raised).toBeGreaterThan(OPENCODE_PROFILE_CLEANUP_TIMEOUT_MS);
  });
});

describe("nodeIncomingHasBody", () => {
  const distinctHeaders: IncomingMessage["headersDistinct"] = { "content-length": ["8"] };
  const cases: Array<{
    name: string;
    method: string;
    headers: IncomingMessage["headers"];
    expected: boolean;
  }> = [
    {
      name: "GET ignores content-length",
      method: "GET",
      headers: { "content-length": "12" },
      expected: false,
    },
    {
      name: "HEAD ignores transfer-encoding",
      method: "HEAD",
      headers: { "transfer-encoding": "chunked" },
      expected: false,
    },
    { name: "POST without content-length", method: "POST", headers: {}, expected: false },
    {
      name: "POST with content-length 0",
      method: "POST",
      headers: { "content-length": "0" },
      expected: false,
    },
    {
      name: "POST with content-length > 0",
      method: "POST",
      headers: { "content-length": "12" },
      expected: true,
    },
    {
      name: "POST with transfer-encoding",
      method: "POST",
      headers: { "transfer-encoding": "chunked" },
      expected: true,
    },
    {
      name: "PUT with array content-length > 0",
      method: "PUT",
      headers: distinctHeaders,
      expected: true,
    },
    {
      name: "DELETE with non-numeric content-length",
      method: "DELETE",
      headers: { "content-length": "abc" },
      expected: false,
    },
  ];

  for (const { name, method, headers, expected } of cases) {
    it(name, () => {
      expect(nodeIncomingHasBody({ headers }, method)).toBe(expected);
    });
  }
});

describe("Node empty-body POST under keepAlive timeout (#542)", () => {
  it("keeps a body-less POST alive past keepAliveTimeout while the handler runs", async () => {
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
        const url = `http://127.0.0.1${req.url ?? "/"}`;
        const method = req.method ?? "GET";
        const hasBody = nodeIncomingHasBody(req, method);
        const webReq = new Request(url, {
          method,
          headers: req.headers as Record<string, string>,
          body: hasBody ? (Readable.toWeb(req) as unknown as ReadableStream) : undefined,
          signal: abortController.signal,
          ...(hasBody ? ({ duplex: "half" } as Record<string, unknown>) : {}),
        });

        // Past keepAliveTimeout (10s) / headersTimeout (11s).
        await new Promise((resolve) => setTimeout(resolve, 12_000));
        if (destroyed || abortController.signal.aborted) {
          return;
        }

        void webReq;
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/plain");
        res.setHeader("Connection", "close");
        res.end("ok");
      } catch {
        if (!res.headersSent) {
          res.statusCode = 500;
        }
        if (!res.writableEnded) {
          res.end("error");
        }
      }
    });

    server.keepAliveTimeout = 10_000;
    server.headersTimeout = 11_000;
    server.timeout = 60_000;

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("expected TCP listen address");
    }

    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/slow`, {
        method: "POST",
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ok");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  }, 20_000);
});
