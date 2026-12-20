import { file, Glob } from "bun";
import { Scanner } from "@tailwindcss/oxide";
import { __unstable__loadDesignSystem as loadDesignSystem } from "tailwindcss";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const theme = await file(fileURLToPath(import.meta.resolve("tailwindcss/theme.css"))).text();
const design = await loadDesignSystem(theme);
const scanner = new Scanner({ sources: [] });
const files = [
  "{web,github-site}/src/**/*.{svelte,astro,html,ts,js}",
  "web/*.html",
  "web/public/**/*.html",
].flatMap((pattern) => [...new Glob(pattern).scanSync(root)]);
if (!files.length) throw new Error("No Tailwind sources found");
let warnings = 0;

for (const path of files) {
  const source = await file(root + path).text();
  // CSS declarations such as flex-shrink are not utility classes.
  const content = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (block) =>
    block.replace(/[^\n]/g, " ")
  );
  const extension = path.split(".").pop();
  for (const { candidate, position } of scanner.getCandidatesWithPositions({
    content,
    extension,
  })) {
    const [canonical] = design.canonicalizeCandidates([candidate], { rem: 16 });
    if (!canonical || canonical === candidate) continue;
    const line = content.slice(0, position).split("\n").length;
    console.error(`${path}:${line}: replace ${candidate} with ${canonical}`);
    warnings++;
  }
}
console.log(`Tailwind: ${files.length} files, ${warnings} non-canonical classes`);
if (warnings) process.exitCode = 1;
