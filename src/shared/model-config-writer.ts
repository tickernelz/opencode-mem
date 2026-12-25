import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { stripJsoncComments } from "./jsonc.js";

export type ModelOverride = {
  providerID: string;
  modelID: string;
};

/** Provider/model ids as the host reports them; slashes appear in ids like "auto/glm-5.3-flash". */
export const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._/-]*$/;

const KEYS = [
  ["providerID", "opencodeProvider"],
  ["modelID", "opencodeModel"],
] as const;

/**
 * Rewrites only the opencodeProvider/opencodeModel values in place so comments
 * and layout survive. Missing keys are appended to the root object.
 * The caller must validate the result before writing it to disk.
 */
export function applyModelOverride(content: string, override: ModelOverride): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const text = content.trim() ? content : `{${eol}}`;
  const found = new Set<string>();
  let depth = 0;
  let previous: RegExpExecArray | undefined;
  let closing: RegExpExecArray | undefined;
  let head = "";
  let cursor = 0;

  // Keep offsets in the original text even when replacement values differ in length.
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|\/\/.*|\/\*[\s\S]*?\*\/|\S/g)) {
    if (token[0].startsWith("//") || token[0].startsWith("/*")) continue;
    if (depth === 1 && closing?.[0] === ":" && previous && token[0].startsWith('"')) {
      for (const [field, key] of KEYS) {
        if (previous[0] !== `"${key}"`) continue;
        head += text.slice(cursor, token.index) + JSON.stringify(override[field]);
        cursor = token.index + token[0].length;
        found.add(key);
      }
    }
    if (token[0] === "{" || token[0] === "[") depth++;
    if (token[0] === "}" || token[0] === "]") depth--;
    previous = closing;
    closing = token;
  }
  const missing = KEYS.filter(([, key]) => !found.has(key));
  if (!missing.length) return head + text.slice(cursor);
  if (closing?.[0] !== "}") throw new Error("model-config: target file has no root object");

  const lineStart = text.lastIndexOf("\n", closing.index) + 1;
  const inline = text.slice(lineStart, closing.index).trim() !== "";
  const insertAt = inline ? closing.index : lineStart;
  const inserted = missing
    .map(([field, key]) => `  "${key}": ${JSON.stringify(override[field])}`)
    .join(`,${eol}`);
  // The member that becomes second-to-last needs a separating comma, placed before any comment.
  if (previous && previous[0] !== "{" && previous[0] !== ",") {
    const end = previous.index + previous[0].length;
    head += text.slice(cursor, end) + ",";
    cursor = end;
  }
  head += text.slice(cursor, insertAt);
  if (inline) head += eol;
  return `${head}${inserted}${eol}${text.slice(insertAt)}`;
}

/**
 * Writes the override to `targetPath` via tmp + rename. The rewritten content
 * must still parse as JSONC and carry the requested values, otherwise nothing
 * is written and the original file stays untouched.
 */
export function writeModelOverride(targetPath: string, override: ModelOverride): void {
  const original = existsSync(targetPath) ? readFileSync(targetPath, "utf-8") : "";
  const next = applyModelOverride(original, override);

  const parsed = JSON.parse(stripJsoncComments(next)) as Record<string, unknown>;
  if (
    parsed.opencodeProvider !== override.providerID ||
    parsed.opencodeModel !== override.modelID
  ) {
    throw new Error("model-config: rewrite would not apply the requested override");
  }

  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmpPath, next, "utf-8");
    renameSync(tmpPath, targetPath);
  } finally {
    if (existsSync(tmpPath)) unlinkSync(tmpPath);
  }
}
