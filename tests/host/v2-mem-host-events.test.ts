import { describe, expect, it } from "bun:test";
import { eventBelongsToLocation, normalizeHostEvent } from "../../src/host/mem-host-client.js";
import { createContext } from "./host-client-context.js";
describe("OpenCode v2 host client", () => {
  it("preserves released V2 compaction event type through normalizeHostEvent", () => {
    expect(
      normalizeHostEvent({
        type: "session.compaction.ended",
        data: { sessionID: "ses-1" },
      })
    ).toEqual({
      type: "session.compaction.ended",
      properties: { sessionID: "ses-1" },
    });
  });

  it("does not rename V2 execution or compaction event types", () => {
    const t = (raw: string) => normalizeHostEvent({ type: raw, data: { sessionID: "s1" } }).type;

    expect(t("session.execution.succeeded")).toBe("session.execution.succeeded");
    expect(t("session.execution.failed")).toBe("session.execution.failed");
    expect(t("session.execution.interrupted")).toBe("session.execution.interrupted");
    expect(t("session.compaction.ended")).toBe("session.compaction.ended");
    expect(t("session.execution.succeeded.1")).toBe("session.execution.succeeded");
  });

  it("filters the global event stream by direct or session location", async () => {
    const ctx = createContext();
    expect(
      await eventBelongsToLocation(ctx, {
        location: { directory: "/workspace/project" },
        data: { sessionID: "ses-1" },
      })
    ).toBe(true);
    expect(
      await eventBelongsToLocation(ctx, {
        location: { directory: "/workspace/other" },
        data: { sessionID: "ses-1" },
      })
    ).toBe(false);
    expect(
      await eventBelongsToLocation(ctx, {
        data: { sessionID: "ses-1" },
      })
    ).toBe(true);
  });

  it("forwards process-scoped provider/model inventory events without location", async () => {
    const ctx = createContext();
    expect(await eventBelongsToLocation(ctx, { type: "provider.updated", data: {} })).toBe(true);
    expect(await eventBelongsToLocation(ctx, { type: "model.updated", data: {} })).toBe(true);
    expect(
      await eventBelongsToLocation(ctx, {
        payload: { type: "provider.updated", data: {} },
      })
    ).toBe(true);
    // Still location-scoped when the host does attach a directory.
    expect(
      await eventBelongsToLocation(ctx, {
        type: "provider.updated",
        location: { directory: "/workspace/other" },
        data: {},
      })
    ).toBe(false);
    // Unrelated events without location/session stay filtered out.
    expect(
      await eventBelongsToLocation(ctx, { type: "session.execution.succeeded", data: {} })
    ).toBe(false);
  });
});
describe("buffered capture evidence after session deletion", () => {
  it("normalizes v2 terminal event versions and sync envelopes", () => {
    expect(
      normalizeHostEvent({
        type: "sync",
        syncEvent: { type: "session.tool.success.2", data: { sessionID: "s" } },
      })
    ).toEqual({ type: "session.tool.success", properties: { sessionID: "s" } });
  });
  it("uses pending project ownership only for recognized evidence events after lookup failure", async () => {
    const ctx = {
      location: { directory: "/project" },
      session: {
        get: async () => {
          throw new Error("gone");
        },
      },
    } as any;
    const own = async (id: string) => id === "ours";
    expect(
      await eventBelongsToLocation(
        ctx,
        { type: "session.text.ended.1", data: { sessionID: "ours" } },
        own
      )
    ).toBe(true);
    expect(
      await eventBelongsToLocation(
        ctx,
        { type: "session.text.ended.1", data: { sessionID: "other" } },
        own
      )
    ).toBe(false);
    expect(
      await eventBelongsToLocation(
        ctx,
        { type: "session.permissions.1", data: { sessionID: "ours" } },
        own
      )
    ).toBe(false);
    expect(
      await eventBelongsToLocation(
        ctx,
        { directory: "/other", type: "session.text.ended.1", data: { sessionID: "ours" } },
        own
      )
    ).toBe(false);
    // V1 part events are no longer capture-evidence; pending ownership must not apply.
    expect(
      await eventBelongsToLocation(
        ctx,
        { type: "message.part.updated", properties: { part: { sessionID: "ours" } } },
        own
      )
    ).toBe(false);
  });
});
