import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import pkg from "../package.json" with { type: "json" };

// Stage a separate manifest so Turso still gets its platform-specific optional binding.
const stage = mkdtempSync(join(tmpdir(), "opencode-mem-remote-"));
try {
  const manifest = structuredClone(pkg);
  delete manifest.optionalDependencies["@huggingface/transformers"];
  delete manifest.optionalDependencies["onnxruntime-node"];
  delete manifest.overrides["onnxruntime-node"];
  delete manifest["//"];
  delete manifest.scripts;
  delete manifest.devDependencies;
  delete manifest["lint-staged"];
  delete manifest.publishConfig;
  manifest.private = true;
  manifest.files.push("index.js", "tui.js");
  for (const path of ["dist", "index.js", "tui.js", "LICENSE", "README.md"]) {
    cpSync(path, join(stage, path), { recursive: true });
  }
  writeFileSync(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
  const result = spawnSync(
    process.execPath,
    ["pm", "pack", "--ignore-scripts", "--quiet", "--filename", resolve("opencode-mem-remote.tgz")],
    { cwd: stage, stdio: "inherit" }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Failed to pack remote-only plugin");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
