import { afterEach, describe, expect, it } from "bun:test";

describe("plugin generation handoff", () => {
  afterEach(async () => {
    const { resetPluginTursoRefsForTests } = await import("../../src/storage/turso/lifecycle.js");
    resetPluginTursoRefsForTests();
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
