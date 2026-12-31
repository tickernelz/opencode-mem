import { afterEach, describe, expect, it } from "bun:test";

describe("plugin generation handoff", () => {
  afterEach(async () => {
    const { resetPluginTursoRefsForTests } = await import("../../src/storage/turso/lifecycle.js");
    resetPluginTursoRefsForTests();
  });

  it("times out shared claims without releasing the owner or poisoning retries", async () => {
    const {
      claimPluginTurso,
      releasePluginTurso,
      pluginTursoRefCount,
      resetPluginTursoRefsForTests,
    } = await import("../../src/storage/turso/lifecycle.js");
    const { beginPluginGeneration, endPluginGeneration } =
      await import("../../src/storage/turso/plugin-generation.js");
    resetPluginTursoRefsForTests();
    await beginPluginGeneration();
    const attempts = await Promise.allSettled([claimPluginTurso(20), claimPluginTurso(20)]);
    expect(attempts.map((a) => a.status)).toEqual(["rejected", "rejected"]);
    expect(pluginTursoRefCount()).toBe(0);
    await expect(claimPluginTurso(20)).rejects.toThrow("still owns storage");
    endPluginGeneration();
    await claimPluginTurso(500);
    expect(pluginTursoRefCount()).toBe(1);
    expect(await releasePluginTurso()).toBe(true);
  });

  it("keeps successors behind the owner when a middle waiter expires", async () => {
    const { beginPluginGeneration, endPluginGeneration } =
      await import("../../src/storage/turso/plugin-generation.js");
    await beginPluginGeneration();
    const middle = beginPluginGeneration(20);
    let claimed = false;
    const last = beginPluginGeneration(500).then(() => {
      claimed = true;
    });
    await expect(middle).rejects.toThrow("still owns storage");
    await Bun.sleep(0);
    expect(claimed).toBe(false);
    endPluginGeneration();
    await last;
    expect(claimed).toBe(true);
    endPluginGeneration();
  });

  it("shares a pending generation between concurrent locations", async () => {
    const {
      claimPluginTurso,
      releasePluginTurso,
      pluginTursoRefCount,
      resetPluginTursoRefsForTests,
    } = await import("../../src/storage/turso/lifecycle.js");
    const { beginPluginGeneration, endPluginGeneration } =
      await import("../../src/storage/turso/plugin-generation.js");
    resetPluginTursoRefsForTests();
    await beginPluginGeneration();
    const claims = Promise.all([claimPluginTurso(), claimPluginTurso()]);
    await Bun.sleep(0);
    expect(pluginTursoRefCount()).toBe(0);
    endPluginGeneration();
    await Bun.sleep(0);
    expect(pluginTursoRefCount()).toBe(2);
    await claims;
    expect(await releasePluginTurso()).toBe(false);
    expect(await releasePluginTurso()).toBe(true);
  });

  it("waits for the previous generation to release before the next claim", async () => {
    const {
      claimPluginTurso,
      releasePluginTurso,
      resetPluginTursoRefsForTests,
      closeTursoAndInvalidateCaches,
    } = await import("../../src/storage/turso/lifecycle.js");
    const { beginPluginGeneration, endPluginGeneration, resetPluginGenerationForTests } =
      await import("../../src/storage/turso/plugin-generation.js");

    await closeTursoAndInvalidateCaches();
    resetPluginTursoRefsForTests();
    resetPluginGenerationForTests();

    // Simulate an older package copy that still holds storage.
    await beginPluginGeneration();

    let nextClaimed = false;
    const nextClaim = claimPluginTurso().then(() => {
      nextClaimed = true;
    });

    await Promise.resolve();
    expect(nextClaimed).toBe(false);

    endPluginGeneration();
    await nextClaim;
    expect(nextClaimed).toBe(true);

    const closed = await releasePluginTurso();
    expect(closed).toBe(true);
  });
});
