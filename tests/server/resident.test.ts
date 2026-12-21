import { expect, it } from "bun:test";
import { prepareWebServer } from "../../src/server/resident.js";
import {
  claimPluginTurso,
  pluginTursoRefCount,
  releasePluginTurso,
} from "../../src/storage/turso/lifecycle.js";
import {
  beginPluginGeneration,
  endPluginGeneration,
} from "../../src/storage/turso/plugin-generation.js";

const host = "127.0.0.1";
const prepare = (enabled = true) => prepareWebServer(enabled, host, 0, "test");
function location(apiToken: string) {
  return {
    config: { enabled: true, host, port: 0, apiToken },
    takeover: async () => {},
    exhausted: () => {},
  };
}

it("shares startup, transfers ownership and serves authenticated requests across zero locations", async () => {
  const [a, b] = await Promise.all([prepare(), prepare()]);
  await Promise.all([claimPluginTurso(), claimPluginTurso()]);
  try {
    const first = a.attach(location("one"))!;
    const second = b.attach(location("two"))!;
    expect(first.ready).toBe(second.ready);
    await first.ready;
    const url = first.getUrl();
    const probe = async (token: string) =>
      (
        await fetch(`${url}/api/v2/stats?probe=1`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status;
    expect(first.isServerOwner()).toBe(true);
    expect(second.isServerOwner()).toBe(false);
    expect(await probe("one")).toBe(200);
    first.detach();
    first.detach();
    await releasePluginTurso();
    expect(first.isServerOwner()).toBe(false);
    expect(second.isServerOwner()).toBe(true);
    expect(await probe("one")).toBe(401);
    expect(await probe("two")).toBe(200);
    second.detach();
    await releasePluginTurso();
    expect(pluginTursoRefCount()).toBe(1);
    expect(await probe("two")).toBe(200);
    expect((await fetch(`${url}/api/v2/health`)).status).toBe(200);
    await claimPluginTurso();
    const third = (await prepare()).attach(location("three"))!;
    expect(third.getUrl()).toBe(url);
    expect(third.isServerOwner()).toBe(true);
    expect(await probe("three")).toBe(200);
    third.detach();
    await releasePluginTurso();
    const disabled = await prepare(false);
    expect(disabled.attach(location("four"))).toBeUndefined();
    expect(pluginTursoRefCount()).toBe(0);
    await expect(fetch(`${url}/api/v2/health`)).rejects.toThrow();
  } finally {
    await a.shutdown();
  }
});

it("retires an old install before waiting for its storage generation", async () => {
  const old = await prepare();
  await claimPluginTurso();
  const active = old.attach(location("old"))!;
  await active.ready;
  const replacement = await prepareWebServer(true, host, 0, "changed-store");
  const next = beginPluginGeneration();
  expect(old.attach(location("late"))).toBeUndefined();
  expect(active.isServerOwner()).toBe(false);
  active.detach();
  await releasePluginTurso();
  await next;
  endPluginGeneration();
  await replacement.shutdown();
  expect(pluginTursoRefCount()).toBe(0);
});

it("does not leave a pending start or a storage lease after early disposal", async () => {
  const web = await prepare();
  await claimPluginTurso();
  const pending = web.attach(location("pending"))!;
  pending.detach();
  await pending.ready;
  await web.shutdown();
  await web.shutdown();
  expect(pending.isServerOwner()).toBe(false);
  expect(await releasePluginTurso()).toBe(true);
});
