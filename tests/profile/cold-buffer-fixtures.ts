export function observation(description: string) {
  return { description, confidence: 0.5, frequency: 1, evidence: [], lastSeen: Date.now() };
}

export function pref(description: string) {
  return { category: "style", ...observation(description) };
}
