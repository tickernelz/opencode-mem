import { expect, it, spyOn } from "bun:test";
import { spawnSync } from "node:child_process";
import { dreamingService } from "../../src/memory/dreaming-service.js";
import { routeRequest } from "../../src/server/http-routes.js";
import { startWebServer } from "../../src/server/web-server.js";

it("keeps idle protection for unauthorized maintenance and ordinary requests", async () => {
  const config = { enabled: true, host: "127.0.0.1", port: 0, apiToken: crypto.randomUUID() };
  let overrides = 0;
  const disable = () => overrides++;
  for (const path of ["cleanup", "deduplicate", "dreaming/run"]) {
    const req = new Request(`http://localhost/api/v2/${path}`, { method: "POST" });
    expect((await routeRequest(req, config, disable)).status).toBe(401);
  }
  const health = new Request("http://localhost/api/v2/health");
  expect((await routeRequest(health, config, disable)).status).toBe(200);
  expect(overrides).toBe(0);
});

it("delivers a body-less authenticated Dreaming POST past Bun's idle timeout", async () => {
  const apiToken = crypto.randomUUID();
  const server = await startWebServer({ enabled: true, host: "127.0.0.1", port: 0, apiToken });
  const data = {
    groupsConsidered: 1,
    groupsMerged: 1,
    groupsSkipped: 0,
    groupsFailed: 0,
    groupsFlagged: 0,
    memoriesSoftDeleted: 2,
  };
  const run = spyOn(dreamingService, "run").mockImplementation(async () => {
    // Bun checks its default 10s idle deadline on a coarse timer.
    await Bun.sleep(15_000);
    return data;
  });
  try {
    const response = await fetch(`${server.getUrl()}/api/v2/dreaming/run`, {
      method: "POST",
      headers: { "x-opencode-mem-token": apiToken },
      signal: AbortSignal.timeout(22_000),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data });
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    run.mockRestore();
    await server.stop();
  }
}, 25_000);

it("does not keep a Bun process alive for an idle listener", () => {
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `
    import { serveFetch } from "./src/server/http-transport.ts";
    const handle = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch: async () => new Response() });
    console.log(handle.port);
  `,
    ],
    { encoding: "utf8", timeout: 5000 }
  );
  expect(child.error).toBeUndefined();
  expect(child.stderr).toBe("");
  expect(child.status).toBe(0);
  expect(Number(child.stdout)).toBeGreaterThan(0);
}, 10000);

it("waits for Node listening and rejects asynchronous bind errors", async () => {
  // Run the source adapter under real Node without relying on a prebuilt dist/.
  const build = await Bun.build({
    entrypoints: ["src/server/http-transport.ts"],
    target: "node",
    packages: "external",
  });
  const [bundle] = build.outputs;
  if (!build.success || !bundle) throw new AggregateError(build.logs, "Transport build failed");
  const child = spawnSync("node", ["--input-type=module"], {
    input: `${await bundle.text()}
      import assert from "node:assert/strict";
      const options = { hostname: "127.0.0.1", port: 0, fetch: async () => new Response("ok") };
      const owner = await serveFetch(options);
      try {
        assert.ok(owner.port > 0);
        assert.equal(await (await fetch("http://127.0.0.1:" + owner.port)).text(), "ok");
        await assert.rejects(serveFetch({ ...options, port: owner.port }), { code: "EADDRINUSE" });
        await assert.rejects(serveFetch({ ...options, port: -1 }), { code: "ERR_SOCKET_BAD_PORT" });
      } finally {
        owner.stop();
      }
    `,
    encoding: "utf8",
    timeout: 5000,
  });
  expect(child.error).toBeUndefined();
  expect(child.stderr).toBe("");
  expect(child.status).toBe(0);
}, 10000);
