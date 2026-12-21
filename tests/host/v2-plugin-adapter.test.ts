import { describe, expect, it } from "bun:test";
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
      executeMemoryTool: async (args: any) => JSON.stringify({ success: true, args }),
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
