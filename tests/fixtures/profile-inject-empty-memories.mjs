import { mock } from "bun:test";

const moduleUrl = (path) => new URL("../../src/" + path + ".js", import.meta.url).href;
const config = {
  injectProfile: true,
  chatMessage: {
    enabled: true,
    maxMemories: 0,
    excludeCurrentSession: false,
    filterInjectedPrompts: true,
    captureChildSessions: false,
    recall: "relevant",
    recallScope: "default",
  },
  memory: { defaultScope: "project" },
  similarityThreshold: 0.6,
  compaction: { enabled: false },
  autoCaptureEnabled: false,
  webServerEnabled: false,
  autoUpdate: { enabled: false },
  storagePath: process.argv[2],
  opencodeModel: "inherit",
};
const formatCalls = [];
let listLimit = null;

mock.module(moduleUrl("config"), () => ({
  CONFIG: config,
  initConfig() {},
  isConfigured: () => true,
}));
mock.module(moduleUrl("memory/client"), () => ({
  memoryClient: {
    warmup: async () => {},
    close: async () => {},
    listMemories: async (_tag, limit) => {
      listLimit = limit;
      return { success: true, memories: [] };
    },
  },
}));
mock.module(moduleUrl("memory/tags"), () => ({
  getTags: () => ({
    project: { tag: "fixture-project" },
    user: { userEmail: "fixture-user@example.com" },
  }),
}));
// Record that loadMemoryContext still formats when project memories are empty.
mock.module(moduleUrl("memory/context"), () => ({
  formatContextForPrompt: async (userId, projectMemories) => {
    formatCalls.push({
      userId,
      resultCount: projectMemories?.results?.length ?? 0,
    });
    return (
      "<memory_context>\n" +
      `<user_profile>\nprefs for ${userId}\n</user_profile>\n` +
      "</memory_context>"
    );
  },
}));
mock.module(moduleUrl("profile/user-prompt/user-prompt-manager"), () => ({
  userPromptManager: {
    savePrompt: async () => {},
    setPromptModel: async () => {},
    getLatestPromptTextForSession: async () => null,
  },
}));
mock.module(moduleUrl("shared/logger"), () => ({
  log() {},
  safeLog() {},
  serializeError: (error) => ({ error: error instanceof Error ? error.message : String(error) }),
}));
mock.module(moduleUrl("server/web-server"), () => ({
  startWebServer: async () => null,
  WebServer: class {},
}));
mock.module(moduleUrl("shared/auto-update"), () => ({ startAutoUpdate() {} }));

const { startMemoryRuntime } = await import(moduleUrl("index"));

const client = {
  provider: { list: async () => ({ data: { connected: [] } }) },
  session: {
    get: async ({ path }) => ({ data: { id: path.id, title: "regular task" } }),
    messages: async () => ({ data: [] }),
  },
};

const runtime = await startMemoryRuntime({ directory: "/fixture-project", client });

const loaded = await runtime.memoryContext.load("ses-profile");

const parts = [{ type: "text", text: "hello" }];
const captured = await runtime.memoryContext.capturePrompt(
  { sessionID: "ses-profile-captured" },
  { message: { id: "msg-1" }, parts }
);
const capturedLoad = await runtime.memoryContext.load("ses-profile-captured");

await runtime.dispose();

console.log(
  JSON.stringify({
    listLimit,
    formatCalls,
    loaded,
    captured,
    capturedLoad,
    parts,
  })
);
