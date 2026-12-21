import { safeLog } from "../shared/logger.js";
import { userPromptManager } from "../profile/user-prompt/user-prompt-manager.js";
import { sanitizeMemoryContent, isFullyPrivate } from "../memory/privacy.js";
import { utf8ByteLength } from "../shared/utils/context-limit.js";
import { isCaptureEvidenceEvent } from "./capture-evidence-events.js";
import { isSessionExecutionTerminal } from "../host/mem-host-client.js";

const MAX_BINDINGS = 128;
const MAX_TEXT_BYTES = 65536;
const EVIDENCE_FLUSH_DEBOUNCE_MS = 200;
const MAX_WRITE_ATTEMPTS = 2;

// A false result can mean a deliberate redaction or a no-longer-pending prompt.
// Retry only exceptions, in order, before a newer part or checkpoint can overtake us.
async function writeEvidence(
  kind: "text" | "tool" | "checkpoint",
  write: () => Promise<unknown>
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    try {
      await write();
      return;
    } catch {
      // Storage errors may include private content or query parameters.
      safeLog("Capture evidence write failed", {
        kind,
        attempt,
        retrying: attempt < MAX_WRITE_ATTEMPTS,
      });
    }
  }
}

interface Binding {
  promptId: string;
  texts: Map<string, string>;
  tools: Map<string, string>;
  textFull: boolean;
}

/** Stream-ordered bindings prevent a queued next prompt from stealing earlier results. */
export class CaptureEvidenceRecorder {
  private delivered = new Map<string, string>();
  private bindings = new Map<string, Binding>();
  /** After execution-terminal/deleted, refuse new binds until the next authored user input. */
  private sealed = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private pendingText = new Map<string, { binding: Binding; assistantID: string }>();
  private pendingTools: Array<() => Promise<void>> = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushTail: Promise<void> = Promise.resolve();

  constructor(private directory: string) {}

  observe(event: { type: string; properties?: any }): Promise<void> {
    if (!isCaptureEvidenceEvent(event.type)) return Promise.resolve();
    const next = this.chain.then(() => this.record(event));
    // Never reject to callers: deleted-session capture must still run after a
    // best-effort checkpoint even if one evidence write fails.
    this.chain = next.catch(() => {
      safeLog("Capture evidence observation failed");
    });
    return this.chain;
  }

  async drain(): Promise<void> {
    await this.chain;
    await this.flushPending();
    this.delivered.clear();
    this.bindings.clear();
    this.sealed.clear();
  }

  private trim(map: Map<string, unknown>): void {
    while (map.size > MAX_BINDINGS) map.delete(map.keys().next().value!);
  }

  private async bind(sessionID: string, assistantID: string, messageID: string): Promise<void> {
    if (this.sealed.has(sessionID)) return;
    const key = `${sessionID}:${assistantID}`;
    if (this.bindings.has(key)) return;
    const prompt = await userPromptManager.getPendingPromptForMessage(
      sessionID,
      messageID,
      this.directory
    );
    if (!prompt || isFullyPrivate(prompt.content)) return;
    this.bindings.set(key, {
      promptId: prompt.id,
      texts: new Map(),
      tools: new Map(),
      textFull: false,
    });
    this.trim(this.bindings);
  }

  private async text(
    binding: Binding,
    assistantID: string,
    key: string,
    text: string
  ): Promise<void> {
    if (binding.textFull || typeof text !== "string") return;
    const parts = new Map(binding.texts);
    parts.set(key, text);
    // Keep a bounded raw in-memory prefix solely to redact tags spanning final
    // text parts. No raw buffer is persisted. Stop, rather than retain a tail
    // that could lose an opening <private> marker.
    if (parts.size > 32 || utf8ByteLength([...parts.values()].join("\n")) > MAX_TEXT_BYTES) {
      binding.textFull = true;
      binding.texts.clear();
      this.pendingText.delete(assistantID);
      const clean = sanitizeMemoryContent([...parts.values()].join("\n"));
      // Finish any older snapshot before publishing the final bounded replacement.
      await this.flushTail;
      await writeEvidence("text", () =>
        userPromptManager.saveCaptureEvidence(
          binding.promptId,
          this.directory,
          `${assistantID}:text`,
          isFullyPrivate(clean) ? clean : `Assistant text (bounded observations):\n${clean}`
        )
      );
      return;
    }
    binding.texts = parts;
    this.pendingText.set(assistantID, { binding, assistantID });
    this.armFlush();
  }

  private armFlush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushPending().catch(() => {
        safeLog("Capture evidence flush failed");
      });
    }, EVIDENCE_FLUSH_DEBOUNCE_MS);
    this.flushTimer.unref?.();
  }

  private async flushPending(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const run = this.flushTail.then(() => this.writePending());
    this.flushTail = run.then(
      () => undefined,
      () => undefined
    );
    await run;
  }

  private async writePending(): Promise<void> {
    const texts = [...this.pendingText.values()];
    this.pendingText.clear();
    const tools = this.pendingTools.splice(0);
    for (const item of texts) {
      await writeEvidence("text", () => this.persistText(item.binding, item.assistantID));
    }
    for (const write of tools) await writeEvidence("tool", write);
  }

  private async persistText(binding: Binding, assistantID: string): Promise<void> {
    if (binding.textFull || binding.texts.size === 0) return;
    const clean = sanitizeMemoryContent([...binding.texts.values()].join("\n"));
    await userPromptManager.saveCaptureEvidence(
      binding.promptId,
      this.directory,
      `${assistantID}:text`,
      isFullyPrivate(clean) ? clean : `Assistant text (observed):\n${clean}`
    );
  }

  private async tool(
    binding: Binding,
    assistantID: string,
    id: string,
    name: string,
    status: string,
    text: string
  ): Promise<void> {
    // No tool inputs: results are evidence, arguments alone are not success.
    const content = sanitizeMemoryContent(
      `Tool ${sanitizeMemoryContent(typeof name === "string" ? name : "tool").slice(0, 128)} (${status}):\n${text}`
    );
    this.pendingTools.push(() =>
      userPromptManager
        .saveCaptureEvidence(binding.promptId, this.directory, `${assistantID}:tool:${id}`, content)
        .then(() => undefined)
    );
    this.armFlush();
  }

  private async record(event: { type: string; properties?: any }): Promise<void> {
    const data = event.properties ?? {};
    const sessionID =
      data.sessionID ??
      data.info?.sessionID ??
      data.part?.sessionID ??
      (event.type === "session.deleted" ? data.info?.id : undefined);
    if (typeof sessionID !== "string") return;
    if (event.type === "session.inbox.delivered") {
      // A new authored input opens the next turn after an idle/deleted seal.
      this.sealed.delete(sessionID);
      // Always replace/clear, even for synthetic or private/untracked inputs.
      this.delivered.delete(sessionID);
      if (typeof data.inboxID === "string") this.delivered.set(sessionID, data.inboxID);
      this.trim(this.delivered);
      return;
    }
    if (event.type === "session.step.started") {
      const messageID = this.delivered.get(sessionID);
      if (messageID && typeof data.assistantMessageID === "string") {
        await this.bind(sessionID, data.assistantMessageID, messageID);
      }
      return;
    }
    if (isSessionExecutionTerminal(event.type) || event.type === "session.deleted") {
      await this.flushPending();
      await writeEvidence("checkpoint", () =>
        userPromptManager.markCaptureEvidenceReady(sessionID, this.directory)
      );
      this.delivered.delete(sessionID);
      for (const key of this.bindings.keys())
        if (key.startsWith(`${sessionID}:`)) this.bindings.delete(key);
      // Seal so buffered late parts cannot rebind and flip ready back to 0.
      this.sealed.add(sessionID);
      return;
    }
    const assistantID = data.assistantMessageID;
    if (typeof assistantID !== "string") return;
    const binding = this.bindings.get(`${sessionID}:${assistantID}`);
    if (!binding) return; // Never guess the latest prompt after a missed event.
    if (event.type === "session.text.ended") {
      await this.text(binding, assistantID, String(data.ordinal), data.text);
    } else if (event.type === "session.tool.input.started") {
      if (typeof data.id === "string" && typeof data.name === "string") {
        binding.tools.set(data.id, data.name);
        while (binding.tools.size > 32) binding.tools.delete(binding.tools.keys().next().value!);
      }
    } else if (event.type === "session.tool.success" || event.type === "session.tool.failed") {
      if (typeof data.id !== "string") return;
      const text = Array.isArray(data.content)
        ? data.content
            .filter((p: any) => p?.type === "text" && typeof p.text === "string")
            .map((p: any) => p.text)
            .join("\n")
        : "";
      // The terminal state is useful even if the host exposes no text result.
      await this.tool(
        binding,
        assistantID,
        data.id,
        binding.tools.get(data.id) ?? "tool",
        event.type.endsWith("success") ? "completed" : "failed",
        text
      );
    }
  }
}
