import { containsInjectionMarker } from "../capture/injected-prompt-filter.js";
import { sanitizeMemoryContent } from "./privacy.js";

// Match whole utterances only: a short standalone topic must not inherit context.
const FOLLOW_UP =
  /^(?:(?:ja|ok(?:ay)?|bitte|dann|also|yes|please|then|sure|now) )*(?:ja|genau|passt|weiter|weiter so|mach(?:e)? (?:das|es|weiter)(?: so)?|bau(?:e)? (?:das|es|alles) ein|mach so weiter|setz(?:e)? (?:das|es)(?: so)? um|so machen|ok(?:ay)?|yes|sure|sounds good|go ahead|go on|continue|proceed|do (?:it|that)(?: (?:like that|that way))?|implement (?:it|that))(?:(?: bitte| please))?$/;

function isFollowUp(text: string): boolean {
  if (text.length > 80) return false;
  return FOLLOW_UP.test(
    text
      .toLowerCase()
      .replace(/[,.!?\s]+/g, " ")
      .trim()
  );
}

function clean(text: string): string {
  return sanitizeMemoryContent(text)
    .replace(/\[REDACTED(?::[^\]]+)?\]/g, " ")
    .trim();
}

export async function buildRecallQuery(
  latest: string | null,
  loadPrevious: () => Promise<string[]>,
  injectionMarkers?: readonly string[]
): Promise<string | null> {
  if (!latest) return null;
  const current = clean(latest);
  if (!current || !isFollowUp(current)) return current || null;

  let previous: string[];
  try {
    previous = await loadPrevious();
  } catch {
    return current;
  }
  for (const prompt of previous) {
    if (containsInjectionMarker(prompt, injectionMarkers)) continue;
    const topic = clean(prompt);
    if (!/\p{L}{3}/u.test(topic) || isFollowUp(topic)) continue;
    const excerpt = topic.slice(0, 512).replace(/[\uD800-\uDBFF]$/, "");
    return `${current}\n${excerpt}`;
  }
  return current;
}
