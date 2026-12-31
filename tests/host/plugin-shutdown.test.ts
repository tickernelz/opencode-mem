import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createMemHostClient } from "../../src/host/mem-host-client.js";
import { createContext } from "./host-client-context.js";

describe("plugin shutdown", () => {
  it("does not force host process exit from signal handlers", () => {
    const source = readFileSync(new URL("../../src/index.ts", import.meta.url), "utf-8");

    expect(source).not.toContain("process.exit(");
  });

  it("re-raises SIGINT/SIGTERM after cleanup so the host can exit", () => {
    const source = readFileSync(new URL("../../src/index.ts", import.meta.url), "utf-8");

    // Listeners suppress default termination; after cleanup we must drop them
    // and re-deliver the signal (#408) without process.exit (#114).
    expect(source).toContain('process.off("SIGINT", shutdownHandler)');
    expect(source).toContain('process.off("SIGTERM", shutdownHandler)');
    expect(source).toContain("process.kill(process.pid, signal)");
  });

  it("clears pending idle auto-capture work during cleanup", () => {
    const source = readFileSync(new URL("../../src/index.ts", import.meta.url), "utf-8");

    // Per-session debounce timers must all be cleared on cleanup, and the
    // plugin lifetime signal must abort queued-but-unstarted capture jobs.
    expect(source).toContain("idleTimers");
    expect(source).toMatch(/for \(const timer of idleTimers\.values\(\)\) clearTimeout\(timer\)/);
    expect(source).toContain("idleTimers.clear()");
    expect(source).toContain("pluginLifetime.abort()");
    // In-flight captures must drain before storage close.
    expect(source).toContain("awaitCaptureDrain");
  });

  it("deletes the sessions of in-flight captures", async () => {
    const removed: string[] = [];
    let nextID = 0;
    const client = createMemHostClient(
      createContext({
        session: {
          create: async () => ({ id: `ses_capture_${++nextID}` }),
          remove: async ({ sessionID }: { sessionID: string }) => {
            removed.push(sessionID);
          },
        },
      })
    );
    const finished = await client.session.create();
    const aborted = await client.session.create();
    await client.session.abort({ sessionID: aborted.data.id });
    await client.session.create();
    await client.session.delete({ sessionID: finished.data.id });

    await client.session.deleteGenerated();

    expect(removed).toEqual(["ses_capture_1", "ses_capture_2", "ses_capture_3"]);
  });

  it("does not try to remove synthetic fallback IDs on shutdown", async () => {
    let attempts = 0;
    const client = createMemHostClient(
      createContext({
        session: {
          create: async () => {
            throw new Error("unsupported");
          },
          remove: async () => {
            attempts++;
          },
        },
      })
    );
    const created = await client.session.create();
    await client.session.delete({ sessionID: created.data.id });
    await client.session.deleteGenerated();
    expect(attempts).toBe(0);
  });

  it("retries a failed capture-session delete at shutdown", async () => {
    let attempts = 0;
    const client = createMemHostClient(
      createContext({
        session: {
          create: async () => ({ id: "ses_capture_1" }),
          remove: async () => {
            if (++attempts === 1) throw new Error("remove failed");
          },
        },
      })
    );
    const created = await client.session.create();
    await client.session.delete({ sessionID: created.data.id });

    await client.session.deleteGenerated();
    await client.session.deleteGenerated();

    expect(attempts).toBe(2);
  });

  it("deletes in-flight capture sessions before waiting for captures to drain", () => {
    const source = readFileSync(new URL("../../src/host/plugin.ts", import.meta.url), "utf-8");

    expect(source).toMatch(
      /await client\.session\.deleteGenerated\(\);\s+\} finally \{\s+await dispose\(\);/
    );
  });
});
