import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { connect } from "node:net";
import { serveFetch } from "../../src/server/http-transport.js";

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

it("keeps a body-less Bun POST alive past the default idle timeout (#611)", async () => {
  const handle = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async () => {
      await new Promise((resolve) => setTimeout(resolve, 14_000));
      return new Response("ok");
    },
  });
  try {
    const response = await new Promise<string>((resolve, reject) => {
      const socket = connect(handle.port, "127.0.0.1", () => {
        socket.write(
          "POST /api/v2/dreaming/run HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
        );
      });
      let data = "";
      let settled = false;
      const settle = (value: string) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        data += chunk;
        const headerEnd = data.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const length = /content-length:\s*(\d+)/i.exec(data.slice(0, headerEnd));
        const bodyStart = headerEnd + 4;
        if (length && data.length >= bodyStart + Number(length[1])) {
          socket.destroy();
          settle(data);
        }
      });
      socket.on("end", () => settle(data));
      socket.on("error", reject);
    });
    expect(response).toMatch(/^HTTP\/1\.1 200/);
    expect(response.endsWith("\r\n\r\nok")).toBe(true);
  } finally {
    handle.stop();
  }
}, 25_000);
