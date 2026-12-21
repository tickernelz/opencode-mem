// Run from a clean project with the remote tarball installed, never the source checkout.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve("node_modules/opencode-mem");
const require = createRequire(resolve(root, "index.js"));
for (const name of ["@huggingface/transformers", "onnxruntime-node", "onnxruntime-web"]) {
  assert.throws(() => require.resolve(name), { code: "MODULE_NOT_FOUND" });
}
const load = (file) => import(pathToFileURL(resolve(root, file)).href);
assert.equal((await load("index.js")).default.id, "opencode-mem");
const { connect } = require("@tursodatabase/database");
const db = await connect(":memory:");
try {
  await db.all("SELECT 1");
} finally {
  await db.close();
}
const { CONFIG } = await load("dist/config.js");
CONFIG.embeddingApiUrl = "https://remote.invalid/v1";
CONFIG.embeddingApiKey = "test-only";
const { embeddingService } = await load("dist/embedding/embedding.js");
const originalFetch = globalThis.fetch;
const inputs = [];
try {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://remote.invalid/v1/embeddings");
    inputs.push(JSON.parse(init.body).input);
    return Response.json({ data: [{ embedding: [0.25, 0.75] }] });
  };
  assert.deepEqual(await embeddingService.embed("test"), new Float32Array([0.25, 0.75]));
  assert.equal(inputs[0], "ping");
  assert.equal(inputs.length, 2);
} finally {
  globalThis.fetch = originalFetch;
}
console.log("Remote package: Turso and mocked embeddings work without Transformers or ONNX");
