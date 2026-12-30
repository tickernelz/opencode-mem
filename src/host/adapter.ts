import { isAbsolute, resolve } from "node:path";
import type { Context } from "@opencode/plugin/promise/plugin";
import { memoryToolDescription, type MemoryRuntime } from "../index.js";
import { CONFIG } from "../config.js";
import { skillMemoryTool } from "../skills/agent-skills.js";
import { backupModes } from "../runtime/backup-tool.js";
import { log } from "../shared/logger.js";
import { onSkillsChanged, skillsManager } from "../skills/skills-manager.js";
import { isCaptureEvidenceEvent } from "../capture/capture-evidence-events.js";
import { getTags } from "../memory/tags.js";
import { eventBelongsToLocation, normalizeHostEvent, toToolResult } from "./mem-host-client.js";

const recallKey = "opencode-mem.recall.v1";

const memoryInput = {
  type: "object",
  properties: {
    mode: {
      type: "string",
      enum: [
        "add",
        "search",
        "profile",
        "list",
        "forget",
        "help",
        "migrate",
        "list-shards",
        "export",
        "import",
        ...backupModes,
      ],
    },
    local: { type: "boolean", description: "backup: force a local snapshot without syncing" },
    revision: { type: "string" },
    keys: { type: "array", items: { type: "string" } },
    replace: {
      type: "boolean",
      description: "Replace included data, deleting entries absent from the revision",
    },
    key: { type: "string" },
    choice: { type: "string", enum: ["local", "remote", "both"] },
    token: {
      type: "string",
      description: "Preview or conflict token; supply only after explicit user confirmation",
    },
    content: { type: "string" },
    query: { type: "string" },
    tags: { type: "string" },
    type: { type: "string" },
    memoryId: { type: "string" },
    limit: { type: "number" },
    scope: { type: "string", enum: ["project", "all-projects"] },
    fromPath: { type: "string" },
    fromHash: { type: "string" },
    outputPath: { type: "string" },
    inputPath: { type: "string" },
    dryRun: { type: "boolean" },
    allowLinkedSource: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export async function registerMemoryPlugin(ctx: Context, runtime: MemoryRuntime) {
  if (typeof ctx.session?.hook !== "function") {
    throw new Error(
      "opencode-mem: OpenCode v2 session.hook is required (OpenCode v1 / incomplete host APIs are unsupported)"
    );
  }
  if (typeof ctx.event?.subscribe !== "function") {
    throw new Error(
      "opencode-mem: OpenCode v2 event.subscribe is required (OpenCode v1 / incomplete host APIs are unsupported)"
    );
  }

  const controller = new AbortController();
  const contexts = new Map<string, string>();
  const messageIDs = new Map<string, string>();
  const suppressed = new Set<string>();
  const memoryContext = runtime.memoryContext;
  /** Skill IDs last registered from opencode-mem DB (so we can remove stale ones). */
  const registeredSkillIds = new Set<string>();

  async function registerDbSkills(): Promise<void> {
    if (!ctx.skill?.transform) return;

    const projectTag = getTags(ctx.location.directory).project.tag;
    let skills: Awaited<ReturnType<typeof skillsManager.list>> = [];
    try {
      skills = await skillsManager.list({
        enabledOnly: true,
        containerTag: projectTag,
      });
    } catch (error) {
      log("Failed to load skills for OpenCode registration", { error: String(error) });
      return;
    }

    if (controller.signal.aborted) return;
    const nextIds = new Set(skills.map((skill) => skill.id));

    await ctx.skill.transform((editor) => {
      for (const id of registeredSkillIds) {
        if (
          !nextIds.has(id) &&
          editor.get(id) &&
          (!id.startsWith("agent-") ||
            editor.get(id)?.path === resolve(skillsManager.skillPath(id)))
        ) {
          editor.remove(id);
        }
      }

      for (const skill of skills) {
        const path = skillsManager.skillPath(skill.id);
        const absolutePath = isAbsolute(path) ? path : resolve(path);
        const payload = {
          id: skill.id,
          name: skill.name,
          description: skill.description || undefined,
          autoinvoke: skill.autoinvoke,
          path: absolutePath,
          content: skill.content,
        } as any;

        if (editor.get(skill.id)) {
          // Never replace a same-named native skill with a managed procedure.
          if (skill.id.startsWith("agent-") && editor.get(skill.id)?.path !== absolutePath)
            continue;
          editor.update(skill.id, (entry) => {
            entry.name = payload.name;
            entry.description = payload.description;
            entry.autoinvoke = payload.autoinvoke;
            entry.path = payload.path;
            entry.content = payload.content;
          });
        } else {
          editor.add(payload);
        }
      }
    });

    registeredSkillIds.clear();
    for (const id of nextIds) registeredSkillIds.add(id);
  }

  await ctx.tool.transform((editor) =>
    editor.add({
      name: "memory",
      description: memoryToolDescription(),
      input: memoryInput as any,
      execute: async (args: any, toolContext: any) =>
        toToolResult(
          await runtime.executeMemoryTool(args, {
            sessionID: toolContext.sessionID,
            messageID: toolContext.messageID,
            agent: toolContext.agent,
            directory: ctx.location.directory,
            worktree: ctx.location.project.directory,
            abort: new AbortController().signal,
            metadata() {},
            assertBackup:
              typeof ctx.permission?.assert === "function"
                ? (operation: string) =>
                    ctx.permission.assert({
                      sessionID: toolContext.sessionID,
                      agent: toolContext.agent,
                      action: "memory.backup",
                      resources: [operation],
                      source: {
                        type: "tool",
                        messageID: toolContext.messageID,
                        id: toolContext.id,
                      },
                    })
                : undefined,
          })
        ) as any,
    } as any)
  );

  if (CONFIG.agentSkills) {
    await ctx.tool.transform((editor) => editor.add(skillMemoryTool as any));
  }

  const refreshSkills = async () => {
    try {
      if (runtime.storageReady && !(await runtime.storageReady)) return;
      if (controller.signal.aborted) return;
      await registerDbSkills();
      if (!controller.signal.aborted) await ctx.skill?.reload?.();
    } catch (error) {
      log("Failed to reload OpenCode skills", { error: String(error) });
    }
  };
  const unsubscribeSkills = onSkillsChanged(() => {
    void refreshSkills();
  });

  await ctx.session.hook("prompt", async (event) => {
    messageIDs.set(event.sessionID, event.messageID);
    const original = { type: "text", text: event.prompt.text };
    const output = { message: { id: event.messageID }, parts: [original] };

    try {
      if (!(await memoryContext.capturePrompt({ sessionID: event.sessionID }, output))) {
        suppressed.add(event.sessionID);
        return;
      }
      suppressed.delete(event.sessionID);
      if (CONFIG.chatMessage.cacheStableRecall) {
        contexts.delete(event.sessionID);
        const text = await memoryContext.load(event.sessionID);
        if (text) event.metadata = { ...event.metadata, [recallKey]: text };
        return;
      }
      // System parts exist only for one request, so retain loaded context
      // across user turns unless refreshOnPrompt asks for a new load.
      if (memoryContext.refreshOnPrompt()) contexts.delete(event.sessionID);
      if (!contexts.has(event.sessionID)) {
        contexts.set(event.sessionID, await memoryContext.load(event.sessionID));
      }
    } catch (error) {
      contexts.delete(event.sessionID);
      log("V2 prompt memory context failed", { error: String(error) });
    }
  });

  await ctx.session.hook("context", async (event) => {
    if (!memoryContext.enabled()) {
      contexts.clear();
    } else if (CONFIG.chatMessage.cacheStableRecall) {
      contexts.delete(event.sessionID);
      if (!suppressed.has(event.sessionID)) {
        for (const [index, message] of event.messages.entries()) {
          if (message.role !== "user") continue;
          const text = message.metadata?.[recallKey];
          if (typeof text !== "string" || !text) continue;
          const last = message.content.at(-1);
          if (last?.type === "text" && last.text === text) continue;
          event.messages[index] = {
            ...message,
            content: [...message.content, { type: "text", text }],
          };
        }
      }
    } else if (!suppressed.has(event.sessionID) && !contexts.has(event.sessionID)) {
      try {
        // Rehydrate from the canonical memory store, without replaying the
        // prompt hook or persisting a second plaintext copy in host storage.
        contexts.set(event.sessionID, await memoryContext.load(event.sessionID));
      } catch (error) {
        log("V2 restored memory context failed", { error: String(error) });
      }
    }
    const injected = suppressed.has(event.sessionID) ? undefined : contexts.get(event.sessionID);
    if (injected) event.system.push({ type: "text", text: injected });

    // Pass the live SessionContext so thinking-disable (#253) mutates
    // event.options in place when this is the internal structured agent.
    await runtime.handleChatParams(
      {
        message: { id: messageIDs.get(event.sessionID) ?? event.sessionID },
        model: { providerID: event.model.providerID, id: event.model.id },
        agent: event.agent,
      },
      event
    );
  });

  const watcher = (async () => {
    if (!ctx.event?.subscribe) return;
    try {
      for await (const raw of ctx.event.subscribe({ signal: controller.signal })) {
        // Match handleEvent in index.ts before resolving a session on the global stream.
        const event = normalizeHostEvent(raw);
        if (
          !isCaptureEvidenceEvent(event.type) &&
          event.type !== "session.compaction.ended" &&
          event.type !== "provider.updated" &&
          event.type !== "model.updated"
        )
          continue;
        if (await eventBelongsToLocation(ctx, raw, memoryContext.ownsPendingCaptureSession)) {
          if (event.type === "session.compaction.ended" && event.properties?.sessionID) {
            contexts.delete(event.properties.sessionID);
          }
          await runtime.handleEvent({ event });
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error("opencode-mem event bridge failed", error);
      }
    }
  })();

  // The host must be able to finish setup before the DB becomes available.
  if (runtime.storageReady) void refreshSkills();
  else await registerDbSkills();

  return async () => {
    unsubscribeSkills();
    controller.abort();
    await watcher;
    contexts.clear();
    messageIDs.clear();
    suppressed.clear();
    await runtime.dispose();
  };
}
