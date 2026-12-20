import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";

type MemoryItem = {
  id: string;
  type: "memory" | "prompt";
  content: string;
  tags?: string[];
  displayName?: string;
  projectName?: string;
  isPinned?: boolean;
  createdAt?: string;
  updatedAt?: string;
  linkedMemoryId?: string;
  linkedPromptId?: string;
  memoryType?: string;
  [key: string]: unknown;
};

type MemoriesFile = { items: MemoryItem[] };

type SkillItem = {
  id: string;
  name: string;
  description: string;
  content: string;
  autoinvoke: boolean;
  enabled: boolean;
  containerTag: string | null;
  createdAt: string;
  updatedAt: string;
};

type SkillsFile = { items: SkillItem[] };

type MarkdownVaultFile = {
  id: string;
  relPath: string;
  title?: string;
  mtimeMs: number;
  source?: string;
  containerTag?: string;
};

type MarkdownStatus = {
  enabled: boolean;
  path: string | null;
  fileCount: number;
  lastReconcileAt: number | null;
  watcherActive: boolean;
  files: MarkdownVaultFile[];
};

type ModelProviderCatalog = {
  available: boolean;
  configured: boolean;
  externalConfigured?: boolean;
  providerID: string | null;
  modelID: string | null;
  providers: Array<{
    id: string;
    name: string;
    connected: boolean;
    models: Array<{ id: string; name: string }>;
  }>;
};

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function stubOk(message = "Simulated success") {
  return { success: true, data: { message } };
}

function memoryTime(value: unknown): number {
  if (typeof value === "string" || typeof value === "number") {
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : 0;
  }
  return 0;
}

function sortMemories(items: MemoryItem[]) {
  return [...items].sort((a, b) => {
    const pinA = a.type === "memory" && a.isPinned ? 1 : 0;
    const pinB = b.type === "memory" && b.isPinned ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    return memoryTime(b.createdAt) - memoryTime(a.createdAt);
  });
}

function paginate(items: MemoryItem[], page: number, pageSize: number) {
  const sorted = sortMemories(items);
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const start = (safePage - 1) * pageSize;
  return {
    items: sorted.slice(start, start + pageSize),
    total,
    page: safePage,
    pageSize,
    totalPages,
  };
}

function filterItems(items: MemoryItem[], opts: { tags?: string[]; q?: string }) {
  let next = items;
  if (opts.tags?.length) {
    const needles = opts.tags.map((tag) => tag.toLowerCase());
    next = next.filter((item) =>
      needles.some(
        (tag) =>
          item.displayName?.toLowerCase() === tag ||
          item.projectName?.toLowerCase() === tag ||
          item.tags?.some((t) => t.toLowerCase() === tag)
      )
    );
  }
  if (opts.q) {
    const needle = opts.q.toLowerCase();
    next = next.filter(
      (item) =>
        item.content.toLowerCase().includes(needle) ||
        item.tags?.some((t) => t.toLowerCase().includes(needle)) ||
        item.displayName?.toLowerCase().includes(needle)
    );
  }
  return next;
}

/** Serves `/api/v2/*` from `web/sim` fixtures when OPENCODE_MEM_SIM=1. */
export function opencodeMemSimPlugin(simRoot: string): Plugin {
  return {
    name: "opencode-mem-sim",
    configureServer(server) {
      // Mutable session copy so pin/edit/delete survive reloads during the Vite process.
      let memories: MemoryItem[] = readJson<MemoriesFile>(
        path.join(simRoot, "memories.json")
      ).items.map((item) => ({ ...item }));
      const trash = new Map<string, MemoryItem & { deletedAt: number }>();
      let skills: SkillItem[] = readJson<SkillsFile>(path.join(simRoot, "skills.json")).items.map(
        (item) => ({ ...item })
      );
      const markdownFixture = readJson<MarkdownStatus>(path.join(simRoot, "markdown-status.json"));
      const markdownStatus: MarkdownStatus = {
        ...markdownFixture,
        files: markdownFixture.files.map((file) => ({ ...file })),
      };
      const modelProvider = readJson<{ data: ModelProviderCatalog }>(
        path.join(simRoot, "config-model-provider.json")
      ).data;

      function findMemory(id: string) {
        return memories.find((item) => item.id === id);
      }

      function findSkill(id: string) {
        return skills.find((item) => item.id === id);
      }

      function syncMarkdownFileCount() {
        markdownStatus.fileCount = markdownStatus.files.length;
        markdownStatus.lastReconcileAt = Date.now();
      }

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url || "/";
        if (!rawUrl.startsWith("/api")) {
          next();
          return;
        }

        const url = new URL(rawUrl, "http://localhost");
        const pathname = url.pathname;
        const method = (req.method || "GET").toUpperCase();

        try {
          if (pathname === "/api/v2/health" && method === "GET") {
            sendJson(res, 200, readJson(path.join(simRoot, "health.json")));
            return;
          }

          if (pathname === "/api/v2/tags" && method === "GET") {
            sendJson(res, 200, readJson(path.join(simRoot, "tags.json")));
            return;
          }

          if (pathname === "/api/v2/stats" && method === "GET") {
            sendJson(res, 200, readJson(path.join(simRoot, "stats.json")));
            return;
          }

          if (pathname === "/api/v2/migration/detect" && method === "GET") {
            sendJson(res, 200, readJson(path.join(simRoot, "migration-detect.json")));
            return;
          }

          if (pathname === "/api/v2/config/model-provider" && method === "GET") {
            sendJson(res, 200, { success: true, data: modelProvider });
            return;
          }

          if (pathname === "/api/v2/config/model-provider" && method === "PUT") {
            void readBody(req).then((raw) => {
              try {
                const parsed = raw
                  ? (JSON.parse(raw) as { providerID?: string; modelID?: string })
                  : {};
                const providerID = String(parsed.providerID || "").trim();
                const modelID = String(parsed.modelID || "").trim();
                if (!providerID || !modelID) {
                  sendJson(res, 400, {
                    success: false,
                    error: "providerID and modelID are required",
                  });
                  return;
                }
                modelProvider.providerID = providerID;
                modelProvider.modelID = modelID;
                modelProvider.configured = modelID !== "inherit";
                sendJson(res, 200, {
                  success: true,
                  data: { writtenTo: "sim", providerID, modelID, requiresReload: false },
                });
              } catch (error) {
                sendJson(res, 400, {
                  success: false,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            });
            return;
          }

          if (pathname === "/api/v2/user-profile" && method === "GET") {
            sendJson(res, 200, readJson(path.join(simRoot, "user-profile.json")));
            return;
          }

          if (pathname === "/api/v2/user-profile/changelog" && method === "GET") {
            sendJson(res, 200, readJson(path.join(simRoot, "changelog.json")));
            return;
          }

          if (
            (pathname === "/api/v2/memories" || pathname === "/api/v2/search") &&
            method === "GET"
          ) {
            const page = Number(url.searchParams.get("page") || "1");
            const pageSize = Number(url.searchParams.get("pageSize") || "20");
            const tags = url.searchParams.getAll("tag").filter(Boolean);
            const q =
              pathname === "/api/v2/search" ? url.searchParams.get("q") || undefined : undefined;
            const filtered = filterItems(memories, { tags, q });
            sendJson(res, 200, { success: true, data: paginate(filtered, page, pageSize) });
            return;
          }

          const pinMatch = pathname.match(/^\/api\/v2\/memories\/([^/]+)\/(pin|unpin)$/);
          if (pinMatch && method === "POST") {
            const [, id, action] = pinMatch;
            const item = findMemory(decodeURIComponent(id));
            if (!item || item.type !== "memory") {
              sendJson(res, 404, { success: false, error: "Memory not found" });
              return;
            }
            item.isPinned = action === "pin";
            sendJson(res, 200, stubOk(action === "pin" ? "Pinned" : "Unpinned"));
            return;
          }

          if (pathname === "/api/v2/markdown/status" && method === "GET") {
            sendJson(res, 200, { success: true, data: markdownStatus });
            return;
          }

          if (pathname === "/api/v2/markdown/reindex" && method === "POST") {
            syncMarkdownFileCount();
            sendJson(res, 200, {
              success: true,
              data: {
                scanned: markdownStatus.fileCount,
                upserted: 0,
                unchanged: markdownStatus.fileCount,
                deleted: 0,
                errors: [],
                finishedAt: markdownStatus.lastReconcileAt,
              },
            });
            return;
          }

          if (pathname === "/api/v2/memories/trash" && method === "GET") {
            sendJson(res, 200, { success: true, data: [...trash.values()].reverse() });
            return;
          }
          const restoreMatch = pathname.match(/^\/api\/v2\/memories\/([^/]+)\/restore$/);
          if (restoreMatch && method === "POST") {
            const id = decodeURIComponent(restoreMatch[1]);
            const item = trash.get(id);
            if (!item) {
              sendJson(res, 404, { success: false, error: "Memory not found in trash" });
              return;
            }
            trash.delete(id);
            memories.push({ ...item, deletedAt: undefined });
            sendJson(res, 200, { success: true, data: { restored: true } });
            return;
          }

          const memoryIdMatch = pathname.match(/^\/api\/v2\/memories\/([^/]+)$/);
          if (memoryIdMatch && method === "GET") {
            const id = decodeURIComponent(memoryIdMatch[1]);
            const item = findMemory(id);
            if (!item || item.type !== "memory") {
              sendJson(res, 404, { success: false, error: "Memory not found" });
              return;
            }
            sendJson(res, 200, {
              success: true,
              data: {
                id: item.id,
                content: item.content,
                type: item.memoryType,
                tags: item.tags || [],
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
                displayName: item.displayName,
                metadata: item.metadata,
                isPinned: item.isPinned,
              },
            });
            return;
          }

          if (memoryIdMatch && method === "PUT") {
            const id = decodeURIComponent(memoryIdMatch[1]);
            const item = findMemory(id);
            if (!item) {
              sendJson(res, 404, { success: false, error: "Memory not found" });
              return;
            }
            let body = "";
            req.on("data", (chunk) => {
              body += chunk;
            });
            req.on("end", () => {
              try {
                const parsed = body
                  ? (JSON.parse(body) as { content?: string; tags?: string[]; type?: string })
                  : {};
                if (typeof parsed.content === "string") {
                  item.content = parsed.content;
                }
                if (Array.isArray(parsed.tags)) {
                  item.tags = parsed.tags.map((tag) => String(tag).trim()).filter(Boolean);
                }
                if (typeof parsed.type === "string") {
                  item.memoryType = parsed.type || undefined;
                }
                item.updatedAt = new Date().toISOString();
                // Keep vault file list titles in sync for plugin-owned sims.
                const vaultFile = markdownStatus.files.find((file) => file.id === id);
                if (vaultFile && typeof parsed.content === "string") {
                  vaultFile.mtimeMs = Date.now();
                }
                sendJson(res, 200, stubOk("Updated"));
              } catch (error) {
                sendJson(res, 400, {
                  success: false,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            });
            return;
          }

          if (memoryIdMatch && method === "DELETE") {
            const id = decodeURIComponent(memoryIdMatch[1]);
            const item = findMemory(id);
            if (item?.type === "memory") trash.set(id, { ...item, deletedAt: Date.now() });
            const before = memories.length;
            memories = memories.filter(
              (item) => item.id !== id && item.linkedMemoryId !== id && item.linkedPromptId !== id
            );
            if (memories.length === before) {
              sendJson(res, 404, { success: false, error: "Memory not found" });
              return;
            }
            // Soft deletes retain the underlying Markdown file until purge.
            sendJson(res, 200, stubOk("Deleted"));
            return;
          }

          const promptIdMatch = pathname.match(/^\/api\/v2\/prompts\/([^/]+)$/);
          if (promptIdMatch && method === "DELETE") {
            const id = decodeURIComponent(promptIdMatch[1]);
            const before = memories.length;
            memories = memories.filter(
              (item) => item.id !== id && item.linkedPromptId !== id && item.linkedMemoryId !== id
            );
            if (memories.length === before) {
              sendJson(res, 404, { success: false, error: "Prompt not found" });
              return;
            }
            sendJson(res, 200, stubOk("Deleted"));
            return;
          }

          if (pathname === "/api/v2/user-profile/ai-cleanup" && method === "POST") {
            sendJson(res, 200, readJson(path.join(simRoot, "ai-cleanup.json")));
            return;
          }

          if (pathname === "/api/v2/skills" && method === "GET") {
            const enabledOnly = url.searchParams.get("enabledOnly") === "true";
            const items = enabledOnly ? skills.filter((skill) => skill.enabled) : skills;
            sendJson(res, 200, { success: true, data: { items } });
            return;
          }

          if (pathname === "/api/v2/skills" && method === "POST") {
            void readBody(req).then((raw) => {
              try {
                const parsed = raw ? (JSON.parse(raw) as Partial<SkillItem> & { id?: string }) : {};
                const id = String(parsed.id || "").trim();
                const name = String(parsed.name || "").trim();
                const content = String(parsed.content || "");
                if (!id || !name || !content.trim()) {
                  sendJson(res, 400, {
                    success: false,
                    error: "id, name, and content are required",
                  });
                  return;
                }
                if (findSkill(id)) {
                  sendJson(res, 400, { success: false, error: `Skill already exists: ${id}` });
                  return;
                }
                const now = new Date().toISOString();
                const skill: SkillItem = {
                  id,
                  name,
                  description: String(parsed.description || "").trim(),
                  content,
                  autoinvoke: parsed.autoinvoke !== false,
                  enabled: parsed.enabled !== false,
                  containerTag:
                    parsed.containerTag === undefined ? null : (parsed.containerTag ?? null),
                  createdAt: now,
                  updatedAt: now,
                };
                skills = [skill, ...skills];
                sendJson(res, 200, { success: true, data: skill });
              } catch (error) {
                sendJson(res, 400, {
                  success: false,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            });
            return;
          }

          const skillIdMatch = pathname.match(/^\/api\/v2\/skills\/([^/]+)$/);
          if (skillIdMatch && method === "GET") {
            const skill = findSkill(decodeURIComponent(skillIdMatch[1]));
            if (!skill) {
              sendJson(res, 404, { success: false, error: "Skill not found" });
              return;
            }
            sendJson(res, 200, { success: true, data: skill });
            return;
          }

          if (skillIdMatch && method === "PUT") {
            const id = decodeURIComponent(skillIdMatch[1]);
            const skill = findSkill(id);
            if (!skill) {
              sendJson(res, 404, { success: false, error: "Skill not found" });
              return;
            }
            void readBody(req).then((raw) => {
              try {
                const parsed = raw ? (JSON.parse(raw) as Partial<SkillItem>) : {};
                if (typeof parsed.name === "string") skill.name = parsed.name.trim();
                if (typeof parsed.description === "string") {
                  skill.description = parsed.description.trim();
                }
                if (typeof parsed.content === "string") skill.content = parsed.content;
                if (typeof parsed.autoinvoke === "boolean") skill.autoinvoke = parsed.autoinvoke;
                if (typeof parsed.enabled === "boolean") skill.enabled = parsed.enabled;
                if (parsed.containerTag !== undefined) {
                  skill.containerTag = parsed.containerTag;
                }
                skill.updatedAt = new Date().toISOString();
                sendJson(res, 200, { success: true, data: skill });
              } catch (error) {
                sendJson(res, 400, {
                  success: false,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            });
            return;
          }

          if (skillIdMatch && method === "DELETE") {
            const id = decodeURIComponent(skillIdMatch[1]);
            const before = skills.length;
            skills = skills.filter((skill) => skill.id !== id);
            if (skills.length === before) {
              sendJson(res, 404, { success: false, error: "Skill not found" });
              return;
            }
            sendJson(res, 200, { success: true, data: { deleted: true } });
            return;
          }

          // Other mutations: acknowledge without persistence.
          if (method !== "GET" && method !== "HEAD") {
            sendJson(res, 200, stubOk());
            return;
          }

          sendJson(res, 404, { success: false, error: `Sim route not found: ${pathname}` });
        } catch (error) {
          sendJson(res, 500, {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
  };
}
