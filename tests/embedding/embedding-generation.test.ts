import { expect, it } from "bun:test";

it("shares embeddings within an install but isolates hot-reloaded generations (#609)", async () => {
  // Distinct module URLs model two installed copies in the same OpenCode process.
  const load = (generation: number): Promise<typeof import("../../src/embedding/embedding.js")> =>
    import(`../../src/embedding/embedding.ts?generation=${generation}`);
  const old = await load(1000);
  const previous = old.embeddingService;
  previous.initError = "missing dependency in previous generation";
  try {
    const next = await load(2000);
    expect(old.EmbeddingService.getInstance()).toBe(previous);
    expect(next.EmbeddingService.getInstance()).toBe(next.embeddingService);
    expect(next.embeddingService).not.toBe(previous);
    expect(next.embeddingService).toBeInstanceOf(next.EmbeddingService);
    expect(next.embeddingService.initError).toBeNull();
  } finally {
    await previous.dispose("client-close");
  }
});
