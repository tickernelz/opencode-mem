/**
 * Provider-connectivity refresh scenarios (late provider registration).
 *
 * Root cause being regression-guarded: at plugin setup the provider
 * directory often lists only the built-in broker ('opencode'); user-config
 * providers (e.g. 'newapi') register a few seconds later and the host emits
 * provider.updated / model.updated. The plugin must refresh its
 * connectivity snapshot on those events (and on gate misses) instead of
 * trusting the init-time snapshot forever.
 *
 * Runs the real plugin (src/index.js), the real host adapter /
 * normalizeHostEvent path, and the real opencode-provider module state.
 * Only peripheral services are mocked. Spawned by
 * tests/host/v2-provider-refresh.test.ts with HOME/XDG redirected to an
 * isolated sandbox; scenario via argv[2].
 */
import { mock } from "bun:test";

const scenario = process.argv[2] ?? "bootstrap";
const moduleUrl = (path) => new URL("../../src/" + path + ".js", import.meta.url).href;

// Directory fixture state, per scenario:
// - bootstrap/burst/dispose/miss: call #1 sees only the broker, later calls
//   also include newapi (registered ~2s after setup, like the real host).
// - capture-error: newapi never appears (miss refresh must still fail).
// - refresh-error: newapi is present from call #1, but every refresh
//   (call >= 2) throws — the previous set must be retained.
const newapiFromCall =
  scenario === "refresh-error" ? 1 : scenario === "capture-error" ? Infinity : 2;
const failFromCall = scenario === "refresh-error" ? 2 : 0;
const listDelayMs = scenario === "burst" ? 25 : 0;

let listCalls = 0;
const logs = [];
const blocked = scenario.startsWith("handoff");
const starts = [];
let releaseStorage;
if (blocked) {
  const watchdog = setTimeout(() => {
    throw new Error("Setup or disposal blocked on handoff");
  }, 5000);
  const pending = new Promise((resolve) => {
    releaseStorage = () => {
      clearTimeout(watchdog);
      resolve();
    };
  });
  mock.module(moduleUrl("storage/turso/storage-handoff"), () => ({
    waitForExclusiveStorageAccess: ({ signal } = {}) => {
      signal?.addEventListener("abort", releaseStorage, { once: true });
      return pending;
    },
  }));
  mock.module(moduleUrl("storage/turso/ready"), () => ({
    ensureTursoReady: async () => starts.push("ready"),
  }));
  mock.module(moduleUrl("storage/markdown/backend"), () => ({
    startMarkdownBackend: async () => starts.push("markdown"),
    stopMarkdownBackend() {},
  }));
  mock.module(moduleUrl("skills/skills-manager"), () => ({
    skillsManager: {
      list: async () => {
        starts.push("skills");
        return [];
      },
    },
    onSkillsChanged: () => () => {},
  }));
}
const toasts = [];
let failedAttempts = 0;
let released = false;
let claimed = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listProviders() {
  listCalls += 1;
  if (failFromCall && listCalls >= failFromCall) {
    throw new Error("provider directory unavailable");
  }
  if (listDelayMs) await sleep(listDelayMs);
  const data = [
    { id: "opencode", activation: "enabled", name: "OpenCode", package: "opencode-pkg" },
  ];
  if (listCalls >= newapiFromCall) {
    data.push({ id: "newapi", activation: "enabled", name: "NewAPI", package: "newapi-pkg" });
  }
  return { location: { directory: "/workspace/project" }, data };
}

async function poll(predicate, ms = 4000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
}

mock.module(moduleUrl("config"), () => ({
  CONFIG: {
    autoCaptureEnabled: false,
    autoCaptureProviderStatus: { ready: true, mode: "opencode", issues: [] },
    autoCaptureMaxRetries: 1,
    autoCaptureLanguage: "en",
    opencodeProvider: "newapi",
    opencodeModel: "test-model",
    showAutoCaptureToasts: false,
    showErrorToasts: true,
    chatMessage: { enabled: false },
    compaction: { enabled: false },
    webServerEnabled: blocked,
    webServerHost: "127.0.0.1",
    webServerPort: 0,
    memoryBackend: blocked ? "markdown" : "database",
    autoUpdate: { enabled: false },
    storagePath: process.env.HOME,
  },
  initConfig() {},
  isConfigured: () => true,
}));

mock.module(moduleUrl("memory/client"), () => ({
  memoryClient: {
    ensureStorageReady: async () => starts.push("warmup"),
    warmup: async () => starts.push("tool"),
    close: async () => {},
    listMemories: async () => ({ success: true, memories: [] }),
    addMemory: async () => ({ success: true, id: "mem-unexpected" }),
  },
}));

mock.module(moduleUrl("memory/tags"), () => ({
  getTags: () => ({
    project: { tag: "fixture-project", projectPath: "/workspace/project" },
    user: { userEmail: "fixture-user" },
  }),
}));

mock.module(moduleUrl("memory/context"), () => ({
  formatContextForPrompt: async () => "",
}));

const promptRows = [
  {
    id: "prompt-1",
    sessionId: "session-1",
    messageId: "msg-1",
    projectPath: "/workspace/project",
    content: "Implement the provider gate fix",
    createdAt: 1,
    captured: false,
    capture_attempts: 0,
  },
];

mock.module(moduleUrl("profile/user-prompt/user-prompt-manager"), () => ({
  userPromptManager: {
    getCaptureEvidence: async () => null,
    getPendingCaptureSessions: async () => [],
    markCaptureEvidenceReady: async () => {},
    savePrompt: async () => {},
    setPromptModel: async () => {},
    getUncapturedPromptsForSession: async () => (claimed ? [] : promptRows),
    claimPrompt: async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    },
    recordFailedAttempt: async () => {
      failedAttempts += 1;
    },
    releaseClaim: async () => {
      released = true;
      claimed = false;
      return true;
    },
    linkMemoryToPrompt: async () => {},
    markAsCaptured: async () => {},
    deletePrompt: async () => {},
  },
}));

mock.module(moduleUrl("shared/logger"), () => ({
  log: (...args) =>
    logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")),
  safeLog: (...args) =>
    logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")),
  serializeError: (error) => ({ error: error instanceof Error ? error.message : String(error) }),
}));

mock.module(moduleUrl("server/web-server"), () => ({
  WebServer: class {
    async start() {
      starts.push("web");
    }
    getUrl() {
      return "";
    }
    reconfigure() {}
    setOnTakeoverCallback() {}
    setOnPortsExhaustedCallback() {}
    isServerOwner() {
      return false;
    }
    async stop() {}
  },
}));

mock.module(moduleUrl("shared/auto-update"), () => ({ startAutoUpdate() {} }));

const { startMemoryRuntime } = await import(moduleUrl("index"));
const { registerMemoryPlugin } = await import(moduleUrl("host/adapter"));
const { createMemHostClient } = await import(moduleUrl("host/mem-host-client"));
const opencodeProvider = await import(moduleUrl("ai/opencode-provider"));

const fakeCtx = {
  location: { directory: "/workspace/project", project: { directory: "/workspace/project" } },
  provider: { list: listProviders },
  model: {
    list: async () => {
      throw new Error("model.list must not be called for provider connectivity");
    },
  },
};
const client = createMemHostClient(
  fakeCtx,
  blocked ? { events: { emit: async () => {} } } : undefined
);
const generation = await import(moduleUrl("storage/turso/plugin-generation"));
if (scenario === "handoff-generation") await generation.beginPluginGeneration();
const runtime = await startMemoryRuntime({ directory: "/workspace/project", client });

/** Real adapter wiring; events stay gated until init has settled. */
function makeAdapter(events) {
  let releaseGate;
  const gate = new Promise((resolve) => (releaseGate = resolve));
  let resolveDrained;
  const drained = new Promise((resolve) => (resolveDrained = resolve));
  const ctx = {
    location: {
      directory: "/workspace/project",
      project: { id: "project", directory: "/workspace/project", canonical: "project" },
    },
    tool: { transform: async () => {} },
    session: { hook: async () => {} },
    event: {
      async *subscribe({ signal }) {
        await gate;
        for (const event of events) yield event;
        resolveDrained();
        await new Promise((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true })
        );
      },
    },
  };
  return { ctx, releaseGate, drained };
}

const output = {};

if (blocked) {
  const adapter = makeAdapter([
    { type: "provider.updated", location: { directory: "/workspace/project" }, data: {} },
  ]);
  adapter.ctx.skill = { transform: async () => {} };
  const cleanup = await registerMemoryPlugin(adapter.ctx, runtime);
  await poll(() => opencodeProvider.isProviderConnected("opencode"));
  adapter.releaseGate();
  await adapter.drained;
  output.refreshed = await poll(() => opencodeProvider.isProviderConnected("newapi"));
  const tool = ["handoff", "handoff-generation"].includes(scenario)
    ? runtime.executeMemoryTool({ mode: "list" }, {})
    : undefined;
  await new Promise((resolve) => setImmediate(resolve));
  output.before = [...starts];
  if (scenario === "handoff-dispose") await cleanup();
  if (scenario === "handoff-generation") {
    const refs = await import(moduleUrl("storage/turso/plugin-refs"));
    output.waiting = refs.pluginTursoRefCount() === 0;
    generation.endPluginGeneration();
  }
  releaseStorage();
  await tool;
  if (tool) {
    await poll(() => starts.includes("skills") && starts.includes("web"));
    await cleanup();
  }
  await new Promise((resolve) => setImmediate(resolve));
  output.after = starts;
} else if (scenario === "bootstrap") {
  const adapter = makeAdapter([
    { type: "provider.updated", location: { directory: "/workspace/project" }, data: {} },
  ]);
  const cleanup = await registerMemoryPlugin(adapter.ctx, runtime);
  const initSettled = await poll(() => opencodeProvider.isProviderConnected("opencode"));
  output.initSettled = initSettled;
  output.initListCalls = listCalls;
  output.afterInitOnlyOpencode =
    initSettled && !opencodeProvider.isProviderConnected("newapi") && listCalls === 1;
  adapter.releaseGate();
  await adapter.drained;
  output.afterEventNewapi = await poll(() => opencodeProvider.isProviderConnected("newapi"));
  output.eventListCalls = listCalls;
  await cleanup();
  await runtime.dispose();
} else if (scenario === "miss") {
  const initSettled = await poll(() => opencodeProvider.isProviderConnected("opencode"));
  output.initSettled = initSettled;
  output.callsAfterInit = listCalls;
  output.missNewapi = (await opencodeProvider.ensureProviderConnected("newapi")) === true;
  output.callsAfterMiss = listCalls;
  output.missGhost = (await opencodeProvider.ensureProviderConnected("ghost")) === false;
  output.finalCalls = listCalls;
  await runtime.dispose();
} else if (scenario === "capture-error") {
  const initSettled = await poll(() => opencodeProvider.isProviderConnected("opencode"));
  const { performAutoCapture } = await import(moduleUrl("capture/auto-capture"));
  await performAutoCapture(
    {
      client: {
        session: {
          messages: async () => ({
            data: [
              {
                info: { id: "msg-1", role: "user" },
                parts: [{ type: "text", text: "Implement the provider gate fix" }],
              },
              {
                info: { id: "asst-1", role: "assistant" },
                parts: [{ type: "text", text: "Implemented it" }],
              },
            ],
          }),
        },
        tui: {
          showToast: async (toast) => {
            toasts.push(toast);
            return {};
          },
        },
      },
    },
    "session-1",
    "/workspace/project"
  );
  output.initSettled = initSettled;
  output.toastMessage = toasts[0]?.body?.message ?? null;
  output.failedAttempts = failedAttempts;
  output.released = released;
  output.refreshCalls = listCalls - 1;
  await runtime.dispose();
} else if (scenario === "refresh-error") {
  const adapter = makeAdapter([
    { type: "provider.updated", location: { directory: "/workspace/project" }, data: {} },
  ]);
  const cleanup = await registerMemoryPlugin(adapter.ctx, runtime);
  output.initSettled = await poll(
    () =>
      opencodeProvider.isProviderConnected("opencode") &&
      opencodeProvider.isProviderConnected("newapi")
  );
  adapter.releaseGate();
  await adapter.drained;
  output.refreshAttempted = await poll(() => listCalls >= 2);
  await sleep(50);
  output.newapiStillConnected = opencodeProvider.isProviderConnected("newapi");
  output.errorLogged = logs.some((l) => l.includes("Failed to refresh opencode provider state"));
  output.listCalls = listCalls;
  await cleanup();
  await runtime.dispose();
} else if (scenario === "burst") {
  const events = [];
  for (let i = 0; i < 12; i++) {
    // Location-bearing (and one payload-envelope) events so the V2 adapter's
    // eventBelongsToLocation filter forwards the whole burst into handleEvent.
    events.push(
      i % 2
        ? {
            type: "model.updated",
            location: { directory: "/workspace/project" },
            data: {},
          }
        : {
            type: "provider.updated",
            location: { directory: "/workspace/project" },
            data: {},
          }
    );
  }
  events[11] = {
    payload: {
      type: "provider.updated",
      location: { directory: "/workspace/project" },
      data: {},
    },
  };
  const adapter = makeAdapter(events);
  const cleanup = await registerMemoryPlugin(adapter.ctx, runtime);
  output.initSettled = await poll(
    () => opencodeProvider.isProviderConnected("opencode") && listCalls === 1
  );
  adapter.releaseGate();
  await adapter.drained;
  output.refreshed = await poll(() => opencodeProvider.isProviderConnected("newapi"));
  await sleep(120);
  output.listCalls = listCalls;
  await cleanup();
  await runtime.dispose();
} else if (scenario === "dispose") {
  const adapter = makeAdapter([]);
  const cleanup = await registerMemoryPlugin(adapter.ctx, runtime);
  output.initSettled = await poll(() => opencodeProvider.isProviderConnected("opencode"));
  output.callsBeforeDispose = listCalls;
  // Unblock the (empty) event stream so the adapter watcher can finish.
  adapter.releaseGate();
  await adapter.drained;
  await cleanup();
  await runtime.handleEvent({ event: { type: "provider.updated", properties: {} } });
  await sleep(120);
  output.callsAfterDisposeEvent = listCalls;
  output.ghostFalseAfterDispose =
    (await opencodeProvider.ensureProviderConnected("ghost")) === false;
  output.opencodeStillConnected = opencodeProvider.isProviderConnected("opencode");
  await runtime.dispose();
} else {
  console.error("unknown scenario: " + scenario);
  process.exit(64);
}

console.log(JSON.stringify(output));
