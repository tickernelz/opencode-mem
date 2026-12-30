import { describe, expect, it } from "bun:test";
import { CONFIG } from "../../src/config.js";
import { registerMemoryPlugin } from "../../src/host/adapter.js";

describe("OpenCode v2 plugin adapter", () => {
  it("invalidates the compacted session's cache only for events at this location", async () => {
    const hooks = new Map<string, (event: any) => Promise<void>>();
    let nextEvent!: (event: any) => void;
    let handled!: () => void;
    let revision = 1;
    const ctx = {
      location: { directory: "/workspace/project" },
      tool: { transform: async () => {} },
      session: {
        hook: async (name: string, callback: (event: any) => Promise<void>) => {
          hooks.set(name, callback);
        },
      },
      event: {
        async *subscribe({ signal }: { signal: AbortSignal }) {
          while (!signal.aborted) {
            const event = await new Promise<any>((resolve) => {
              nextEvent = resolve;
              signal.addEventListener("abort", () => resolve(null), { once: true });
            });
            if (event) yield event;
            handled();
          }
        },
      },
    } as any;
    const cleanup = await registerMemoryPlugin(ctx, {
      executeMemoryTool: async () => "{}",
      handleChatParams: async () => {},
      handleEvent: async () => {},
      dispose: async () => {},
      memoryContext: {
        enabled: () => true,
        refreshOnPrompt: () => false,
        capturePrompt: async () => true,
        load: async (sessionID: string) => sessionID + "-" + revision,
      },
    });
    async function context(sessionID: string) {
      const event = { sessionID, model: {}, system: [] as any[] };
      await hooks.get("context")!(event);
      return event.system.map((part) => part.text);
    }
    async function compact(directory: string) {
      const completed = new Promise<void>((resolve) => {
        handled = resolve;
      });
      nextEvent({
        type: "session.compaction.ended",
        location: { directory },
        data: { sessionID: "ses-1" },
      });
      await completed;
    }
    expect(await context("ses-1")).toEqual(["ses-1-1"]);
    expect(await context("ses-2")).toEqual(["ses-2-1"]);
    revision++;
    await compact("/other/project");
    expect(await context("ses-1")).toEqual(["ses-1-1"]);
    await compact("/workspace/project");
    expect(await context("ses-1")).toEqual(["ses-1-2"]);
    expect(await context("ses-2")).toEqual(["ses-2-1"]);
    await cleanup();
  });

  it("registers the tool and bridges prompt, context, model, events, and cleanup", async () => {
    const hooks = new Map<string, (event: any) => Promise<void>>();
    let tool: any;
    let modelInput: any;
    let eventInput: any;
    const lookups: string[] = [];
    let disposed = false;
    let resolveEvent!: () => void;
    const eventHandled = new Promise<void>((resolve) => {
      resolveEvent = resolve;
    });

    const ctx = {
      location: {
        directory: "/workspace/project",
        project: { id: "project", directory: "/workspace/project", canonical: "project" },
      },
      tool: {
        transform: async (callback: (editor: any) => void) => {
          callback({ add: (definition: any) => (tool = definition) });
        },
      },
      session: {
        hook: async (name: string, callback: (event: any) => Promise<void>) => {
          hooks.set(name, callback);
        },
        get: async ({ sessionID }: { sessionID: string }) => {
          lookups.push(sessionID);
          return { location: { directory: "/workspace/project" } };
        },
      },
      event: {
        async *subscribe({ signal }: { signal: AbortSignal }) {
          yield { type: "session.text.delta.1", data: { sessionID: "ignored" } };
          yield {
            payload: {
              type: "sync",
              syncEvent: { type: "session.execution.succeeded.1", data: { sessionID: "ses-1" } },
            },
          };
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true })
          );
        },
      },
    } as any;

    const cleanup = await registerMemoryPlugin(ctx, {
      executeMemoryTool: async (args: any, context: any) => {
        if (args.mode === "restore") await context.assertBackup("restore revision");
        return JSON.stringify({ success: true, args });
      },
      memoryContext: {
        enabled: () => true,
        refreshOnPrompt: () => false,
        capturePrompt: async () => true,
        load: async () => "remembered context",
      },
      handleChatParams: async (input: any, output?: any) => {
        modelInput = { input, output };
      },
      handleEvent: async (input: any) => {
        eventInput = input;
        resolveEvent();
      },
      dispose: async () => {
        disposed = true;
      },
    });

    expect(tool.name).toBe("memory");
    const properties = tool.input.properties;
    for (const mode of [
      "backup-status",
      "backup-history",
      "backup",
      "sync",
      "restore",
      "backup-resolve",
    ])
      expect(properties.mode.enum).toContain(mode);
    expect(properties.keys).toEqual({ type: "array", items: { type: "string" } });
    expect(properties.choice.enum).toEqual(["local", "remote", "both"]);
    for (const field of ["scheduled", "snapshot", "remote", "path"])
      expect(properties[field]).toBeUndefined();
    expect(tool.description).toContain("explicit user confirmation");
    let permission: unknown;
    ctx.permission = {
      assert: async (input: unknown) => {
        permission = input;
        throw new Error("denied");
      },
    };
    await expect(
      tool.execute(
        { mode: "restore" },
        { sessionID: "ses-1", agent: "build", messageID: "msg-1", id: "call-1" }
      )
    ).rejects.toThrow("denied");
    expect(permission).toEqual({
      sessionID: "ses-1",
      agent: "build",
      action: "memory.backup",
      resources: ["restore revision"],
      source: { type: "tool", messageID: "msg-1", id: "call-1" },
    });
    expect(
      JSON.parse(
        (
          await tool.execute(
            { mode: "help" },
            {
              sessionID: "ses-1",
              messageID: "msg-1",
              agent: "build",
            }
          )
        ).content
      )
    ).toEqual({ success: true, args: { mode: "help" } });

    await hooks.get("prompt")?.({
      sessionID: "ses-1",
      messageID: "msg-1",
      prompt: { text: "Implement V2" },
    });
    const contextEvent = {
      sessionID: "ses-1",
      model: { providerID: "anthropic", id: "claude" },
      agent: "build",
      options: { temperature: 0.2 },
      system: [] as Array<{ type: string; text: string }>,
    };
    await hooks.get("context")?.(contextEvent);

    expect(contextEvent.system).toEqual([{ type: "text", text: "remembered context" }]);
    expect(modelInput).toEqual({
      input: {
        message: { id: "msg-1" },
        model: { providerID: "anthropic", id: "claude" },
        agent: "build",
      },
      output: contextEvent,
    });
    expect(contextEvent.options).toEqual({ temperature: 0.2 });

    await eventHandled;
    expect(lookups).toEqual(["ses-1"]);
    expect(eventInput).toEqual({
      event: { type: "session.execution.succeeded", properties: { sessionID: "ses-1" } },
    });

    await cleanup();
    expect(disposed).toBe(true);
  });

  it("fails closed when the host lacks OpenCode v2 session.hook", async () => {
    const ctx = {
      location: { directory: "/workspace/project" },
      tool: { transform: async () => {} },
      session: {},
      event: { subscribe: async function* () {} },
    } as any;

    await expect(
      registerMemoryPlugin(ctx, {
        executeMemoryTool: async () => "{}",
        handleChatParams: async () => {},
        handleEvent: async () => {},
        dispose: async () => {},
        memoryContext: {
          enabled: () => true,
          refreshOnPrompt: () => false,
          capturePrompt: async () => true,
          load: async () => "",
        },
      })
    ).rejects.toThrow(/session\.hook is required/);
  });
});

it("replays fixed user snapshots across tool calls, reloads and compaction without reloading recall", async () => {
  const hooks = new Map<string, (event: any) => Promise<void>>();
  let loads = 0;
  let enabled = true;
  const start = () =>
    registerMemoryPlugin(
      {
        tool: { transform: async () => {} },
        event: { async *subscribe() {} },
        session: {
          hook: async (name: string, callback: (event: any) => Promise<void>) => {
            hooks.set(name, callback);
          },
        },
      } as any,
      {
        executeMemoryTool: async () => "{}",
        handleChatParams: async () => {},
        handleEvent: async () => {},
        dispose: async () => {},
        memoryContext: {
          enabled: () => enabled,
          refreshOnPrompt: () => true,
          capturePrompt: async (_, output) => output.message.id !== "skip",
          load: async () => "snapshot-" + ++loads,
        },
      }
    );
  async function prompt(text: string) {
    const event = {
      sessionID: "session",
      messageID: text,
      prompt: { text },
      metadata: { other: 1 },
    };
    await hooks.get("prompt")!(event);
    expect(event.prompt).toEqual({ text });
    expect(event.metadata.other).toBe(1);
    return { role: "user", content: [{ type: "text", text }], metadata: event.metadata };
  }
  async function request(messages: unknown[]) {
    const event = {
      sessionID: "session",
      model: {},
      messages: structuredClone(messages),
      system: [],
    };
    await hooks.get("context")!(event);
    expect(event.system).toEqual([]);
    return event.messages;
  }
  const previous = CONFIG.chatMessage.cacheStableRecall;
  let cleanup = await start();
  try {
    CONFIG.chatMessage.cacheStableRecall = true;
    const first = await prompt("one");
    const prefix = await request([first]);
    expect(prefix[0]).toEqual({
      ...first,
      content: [...first.content, { type: "text", text: "snapshot-1" }],
    });
    const tool = { role: "tool", content: [], metadata: first.metadata };
    expect(await request([...prefix, tool])).toEqual([...prefix, tool]);
    const second = await prompt("two");
    const history = [first, tool, second];
    const expected = [
      ...prefix,
      tool,
      { ...second, content: [...second.content, { type: "text", text: "snapshot-2" }] },
    ];
    expect(await request(history)).toEqual(expected);
    await cleanup();
    cleanup = await start();
    expect(await request(history)).toEqual(expected);
    expect(await request([second])).toEqual(expected.slice(-1));
    enabled = false;
    expect(await request(history)).toEqual(history);
    enabled = true;
    const skipped = await prompt("skip");
    expect(await request([first, skipped])).toEqual([first, skipped]);
    expect(loads).toBe(2);
  } finally {
    CONFIG.chatMessage.cacheStableRecall = previous;
    await cleanup();
  }
});
