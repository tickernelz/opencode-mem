import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { CONFIG } from "../../src/config.js";
import { EmbeddingService } from "../../src/embedding/embedding.js";
import { EmbeddingSubprocessClient } from "../../src/embedding/embedding-subprocess.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function localService() {
  const service = new EmbeddingService();
  service.isWarmedUp = true;
  const requests: ReturnType<typeof deferred<{ data: number[] }>>[] = [];
  service["pipe"] = () => {
    const request = deferred<{ data: number[] }>();
    requests.push(request);
    return request.promise;
  };
  return { service, requests };
}

describe("EmbeddingService concurrent calls", () => {
  let original: Partial<typeof CONFIG>;
  beforeEach(() => {
    const settings = {
      embeddingApiUrl: undefined,
      embeddingApiKey: undefined,
      embeddingIdleTimeoutMs: 0,
      embeddingQueryPrefix: "query: ",
      embeddingDocumentPrefix: "document: ",
      embeddingModel: "fake",
    };
    original = Object.fromEntries(
      Object.keys(settings).map((key) => [key, CONFIG[key as keyof typeof CONFIG]])
    );
    Object.assign(CONFIG, settings);
  });
  afterEach(() => {
    Object.assign(CONFIG, original);
  });

  it("joins identical prefixed inputs but keeps query and document separate", async () => {
    const { service, requests } = localService();
    const query = service.embed("hello", { task: "query" });
    const duplicate = service.embed("query: hello");
    const document = service.embed("hello", { task: "document" });
    expect(requests).toHaveLength(2);
    requests[0]!.resolve({ data: [1] });
    requests[1]!.resolve({ data: [2] });
    expect(await query).toEqual(new Float32Array([1]));
    expect(await duplicate).toEqual(await query);
    expect(await document).toEqual(new Float32Array([2]));
    expect(await service.embed("query: hello")).toEqual(await query);
    expect(requests).toHaveLength(2);
  });

  it("joins calls during warmup and keeps remote requests bound to their original config", async () => {
    const service = new EmbeddingService();
    const probe = deferred<Response>();
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    CONFIG.embeddingApiUrl = "https://first.example";
    CONFIG.embeddingApiKey = "test";
    globalThis.fetch = (async (url, init) => {
      const { input, model } = JSON.parse(String(init?.body));
      calls.push(`${url}:${model}:${input}`);
      if (input === "ping") return probe.promise;
      return Response.json({ data: [{ embedding: [model === "fake" ? 1 : 2] }] });
    }) as typeof fetch;
    try {
      const first = service.embed("hello");
      const duplicate = service.embed("hello");
      CONFIG.embeddingApiUrl = "https://second.example";
      CONFIG.embeddingModel = "new";
      const second = service.embed("hello");
      probe.resolve(Response.json({}));
      expect(await first).toEqual(new Float32Array([1]));
      expect(await duplicate).toEqual(await first);
      expect(await second).toEqual(new Float32Array([2]));
      expect(await service.embed("hello")).toEqual(await second);
      expect(calls.sort()).toEqual([
        "https://first.example/embeddings:fake:hello",
        "https://first.example/embeddings:fake:ping",
        "https://second.example/embeddings:new:hello",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("shares failures and allows a fresh retry", async () => {
    const { service, requests } = localService();
    const results = Promise.allSettled([service.embed("x"), service.embed("x")]);
    expect(requests).toHaveLength(1);
    requests[0]!.reject(new Error("failed"));
    expect((await results).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    const retry = service.embed("x");
    requests[1]!.resolve({ data: [2] });
    expect(await retry).toEqual(new Float32Array([2]));
  });

  for (const reset of ["clear", "config", "dispose"]) {
    it(`does not reuse or publish stale work after ${reset}`, async () => {
      const { service, requests } = localService();
      const old = service.embed("x");
      if (reset === "clear") service.clearCache();
      if (reset === "config") CONFIG.embeddingModel = "new";
      if (reset === "dispose") await service.dispose();
      const current = service.embed("x");
      expect(requests).toHaveLength(2);
      requests[0]!.resolve({ data: [1] });
      await old;
      const joined = service.embed("x");
      expect(requests).toHaveLength(2);
      requests[1]!.resolve({ data: [2] });
      expect(await current).toEqual(new Float32Array([2]));
      expect(await joined).toEqual(await current);
    });
  }

  it("does not overwrite a completed result after a config round trip", async () => {
    const { service, requests } = localService();
    const old = service.embed("x");
    CONFIG.embeddingModel = "other";
    const other = service.embed("x");
    CONFIG.embeddingModel = "fake";
    const current = service.embed("x");
    expect(requests).toHaveLength(3);
    requests[2]!.resolve({ data: [3] });
    await current;
    requests[0]!.resolve({ data: [1] });
    requests[1]!.resolve({ data: [2] });
    await Promise.all([old, other]);
    expect(await service.embed("x")).toEqual(new Float32Array([3]));
  });

  it("restarts a crashed worker once across simultaneous and late failures", async () => {
    const service = new EmbeddingService();
    const crashed = new EmbeddingSubprocessClient();
    const replacement = new EmbeddingSubprocessClient();
    const late = deferred<Float32Array>();
    const started = deferred<void>();
    const ready = deferred<void>();
    crashed.embed = async (text) => {
      if (text === "late") return late.promise;
      throw new Error("worker exited");
    };
    const dispose = mock(() => {});
    crashed.dispose = dispose;
    replacement.embed = async (text) => new Float32Array([text.length]);
    service["subprocess"] = crashed;
    service.isWarmedUp = true;
    const initialize = mock(async () => {
      started.resolve();
      await ready.promise;
      service["subprocess"] = replacement;
      service.isWarmedUp = true;
    });
    service["initializeModel"] = initialize;
    const first = service.embed("a");
    const second = service.embed("bb");
    const last = service.embed("late");
    await started.promise;
    ready.resolve();
    expect(await first).toEqual(new Float32Array([1]));
    expect(await second).toEqual(new Float32Array([2]));
    late.reject(new Error("worker exited"));
    expect(await last).toEqual(new Float32Array([4]));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(service["subprocess"]).toBe(replacement);
  });
});
