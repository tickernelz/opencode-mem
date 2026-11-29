/** Only final evidence, never deltas, reasoning, attachments or arbitrary metadata. */
export function isCaptureEvidenceEvent(type: string): boolean {
  return [
    "session.inbox.delivered",
    "session.step.started",
    "session.text.ended",
    "session.tool.input.started",
    "session.tool.success",
    "session.tool.failed",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.deleted",
  ].includes(type);
}
