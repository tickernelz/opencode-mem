import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";

// Include new files before staging, but skip generated and ignored output.
const paths = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
  encoding: "utf8",
}).split("\0");
let checked = 0;
for (const path of paths) {
  if (!path || path.endsWith(".lock") || !lstatSync(path, { throwIfNoEntry: false })?.isFile())
    continue;
  const data = readFileSync(path);
  if (data.includes(0)) continue;
  checked++;
  const lines = data.toString().split("\n").length - Number(!data.length || data.at(-1) === 10);
  if (lines >= 500) {
    console.error(`${path}: ${lines} lines (maximum 499). Split by responsibility.`);
    process.exitCode = 1;
  }
}
console.log(`Checked ${checked} text files for the 499-line limit.`);
