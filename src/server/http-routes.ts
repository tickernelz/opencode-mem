import { extname } from "node:path";
import { corsPreflightResponse, disallowedCorsResponse, isAllowedBrowserOrigin } from "./cors.js";
import { authorizeApiRequest } from "./web-api-auth.js";
import { isAuthorizedApiRequest } from "./auth-token.js";
import {
  handleListTags,
  handleSetTagLabel,
  handleListMemories,
  handleAddMemory,
  handleDeleteMemory,
  handleListTrash,
  handleRestoreMemory,
  handleBulkDelete,
  handleUpdateMemory,
  handleSearch,
  handleStats,
  handlePinMemory,
  handleUnpinMemory,
  handleRunCleanup,
  handleRunDeduplication,
  handleDreamingStatus,
  handleRunDreaming,
  handleDetectMigration,
  handleRunMigration,
  handleGetModelProvider,
  handleSetModelProvider,
  handleDeletePrompt,
  handleBulkDeletePrompts,
  handleGetUserProfile,
  handleGetProfileChangelog,
  handleGetProfileSnapshot,
  handleRefreshProfile,
  handleAICleanup,
  handleApplyCleanup,
  handleUpdateProfileItem,
  handleListSkills,
  handleGetSkill,
  handleCreateSkill,
  handleUpdateSkill,
  handleDeleteSkill,
  handleSkillsCatalogIndex,
  handleSkillsCatalogFile,
  handleMarkdownStatus,
  handleMarkdownReindex,
  handleGetMemory,
} from "./api-handlers.js";
import { type WebServerConfig } from "./web-server.js";
import { serveStaticFile, contentTypeFor } from "./http-static.js";

export async function routeRequest(
  req: Request,
  config: WebServerConfig,
  disableIdleTimeout?: () => void
): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;
  const origin = req.headers.get("Origin");
  const auth = config.auth;
  const corsOptions = { httpAuthEnabled: auth?.isEnabled() ?? false };

  if (!isAllowedBrowserOrigin(origin, corsOptions)) {
    return disallowedCorsResponse();
  }

  if (method === "OPTIONS") {
    return corsPreflightResponse(req, corsOptions);
  }

  if (auth?.isEnabled()) {
    const authCheck = auth.check(req, path);
    if (!authCheck.ok && authCheck.response) return authCheck.response;
  }

  if (path.startsWith("/api/") && path !== "/api/v2/health" && !isAuthorizedApiRequest(req)) {
    const configuredTokenFailure = config.apiToken
      ? authorizeApiRequest(req, config.apiToken)
      : null;
    if (!config.apiToken || configuredTokenFailure) {
      return configuredTokenFailure ?? jsonResponse({ success: false, error: "Unauthorized" }, 401);
    }
  }

  try {
    if (path === "/api/v2/health" && method === "GET") {
      return jsonResponse({
        success: true,
        status: "ok",
        authEnabled: auth?.isEnabled() ?? false,
      });
    }

    if (path === "/" || path === "/index.html") {
      return serveStaticFile("index.html", "text/html");
    }

    if (path === "/favicon.ico") {
      return serveStaticFile("favicon.ico", "image/x-icon");
    }

    // Vite production assets (hashed JS/CSS/fonts) and other static files.
    if (method === "GET" && !path.startsWith("/api/")) {
      const relative = path.replace(/^\/+/, "");
      if (relative && !relative.includes("..")) {
        const staticResponse = serveStaticFile(relative, contentTypeFor(relative));
        if (staticResponse.status !== 404) {
          return staticResponse;
        }
      }
    }

    if (path === "/api/v2/tags" && method === "GET") {
      const result = await handleListTags(config.projectDirectory);
      return jsonResponse(result);
    }

    if (path === "/api/v2/tags" && method === "PUT") {
      const body = (await req.json()) as any;
      const result = await handleSetTagLabel(
        String(body?.containerTag || ""),
        String(body?.displayName || "")
      );
      return jsonResponse(result);
    }

    if (path === "/api/v2/memories" && method === "GET") {
      const tags = url.searchParams.getAll("tag").filter(Boolean);
      const tag = tags.length === 0 ? undefined : tags.length === 1 ? tags[0] : tags;
      const page = parseInt(url.searchParams.get("page") || "1");
      const pageSize = parseInt(url.searchParams.get("pageSize") || "20");
      const includePrompts = url.searchParams.get("includePrompts") !== "false";
      const result = await handleListMemories(tag, page, pageSize, includePrompts);
      return jsonResponse(result);
    }

    if (path === "/api/v2/memories" && method === "POST") {
      const body = (await req.json()) as any;
      const result = await handleAddMemory(body);
      return jsonResponse(result);
    }

    if (path === "/api/v2/memories/trash" && method === "GET") {
      const limit = parseInt(url.searchParams.get("limit") || "200");
      const result = await handleListTrash(limit);
      return jsonResponse(result);
    }

    if (path.startsWith("/api/v2/memories/") && path.endsWith("/restore") && method === "POST") {
      const parts = path.split("/");
      const id = parts[4];
      if (!id || id === "trash") {
        return jsonResponse({ success: false, error: "Invalid ID" });
      }
      const result = await handleRestoreMemory(id);
      return jsonResponse(result);
    }

    if (path.startsWith("/api/v2/memories/") && method === "DELETE") {
      const parts = path.split("/");
      const id = parts[4];
      if (!id || id === "bulk-delete" || id === "trash") {
        return jsonResponse({ success: false, error: "Invalid ID" });
      }
      const cascade = url.searchParams.get("cascade") === "true";
      const result = await handleDeleteMemory(id, cascade);
      return jsonResponse(result);
    }

    if (path.startsWith("/api/v2/memories/") && method === "GET") {
      const id = path.split("/").pop();
      if (!id || id === "bulk-delete" || id === "trash") {
        return jsonResponse({ success: false, error: "Invalid ID" });
      }
      const result = await handleGetMemory(id);
      return jsonResponse(result);
    }

    if (path.startsWith("/api/v2/memories/") && method === "PUT") {
      const id = path.split("/").pop();
      if (!id) {
        return jsonResponse({ success: false, error: "Invalid ID" });
      }
      const body = (await req.json()) as any;
      const result = await handleUpdateMemory(id, body);
      return jsonResponse(result);
    }

    if (path === "/api/v2/memories/bulk-delete" && method === "POST") {
      const body = (await req.json()) as any;
      const cascade = body.cascade !== false;
      const result = await handleBulkDelete(body.ids || [], cascade);
      return jsonResponse(result);
    }

    if (path === "/api/v2/search" && method === "GET") {
      const query = url.searchParams.get("q");
      const tags = url.searchParams.getAll("tag").filter(Boolean);
      const tag = tags.length === 0 ? undefined : tags.length === 1 ? tags[0] : tags;
      const page = parseInt(url.searchParams.get("page") || "1");
      const pageSize = parseInt(url.searchParams.get("pageSize") || "20");

      if (!query) {
        return jsonResponse({ success: false, error: "query parameter required" });
      }

      const result = await handleSearch(query, tag, page, pageSize);
      return jsonResponse(result);
    }

    if (path === "/api/v2/markdown/status" && method === "GET") {
      const result = await handleMarkdownStatus();
      return jsonResponse(result);
    }

    if (path === "/api/v2/markdown/reindex" && method === "POST") {
      const result = await handleMarkdownReindex();
      return jsonResponse(result);
    }

    if (path === "/api/v2/stats" && method === "GET") {
      const probe = url.searchParams.get("probe") === "1";
      const result = await handleStats({
        probe,
        summaryOnly: url.searchParams.get("summaryOnly") === "true",
      });
      return jsonResponse(result);
    }

    if (path.match(/^\/api\/v2\/memories\/[^/]+\/pin$/) && method === "POST") {
      const id = path.split("/")[4];
      if (!id) {
        return jsonResponse({ success: false, error: "Invalid ID" });
      }
      const result = await handlePinMemory(id);
      return jsonResponse(result);
    }

    if (path.match(/^\/api\/v2\/memories\/[^/]+\/unpin$/) && method === "POST") {
      const id = path.split("/")[4];
      if (!id) {
        return jsonResponse({ success: false, error: "Invalid ID" });
      }
      const result = await handleUnpinMemory(id);
      return jsonResponse(result);
    }

    if (path === "/api/v2/cleanup" && method === "POST") {
      disableIdleTimeout?.();
      const result = await handleRunCleanup();
      return jsonResponse(result);
    }

    if (path === "/api/v2/deduplicate" && method === "POST") {
      disableIdleTimeout?.();
      const result = await handleRunDeduplication();
      return jsonResponse(result);
    }

    if (path === "/api/v2/dreaming/status" && method === "GET") {
      const result = await handleDreamingStatus();
      return jsonResponse(result);
    }

    if (path === "/api/v2/dreaming/run" && method === "POST") {
      disableIdleTimeout?.();
      const result = await handleRunDreaming();
      if (!result.success && result.error === "already_running") {
        return jsonResponse(result, 409);
      }
      return jsonResponse(result);
    }

    if (path === "/api/v2/migration/detect" && method === "GET") {
      const result = await handleDetectMigration();
      return jsonResponse(result);
    }

    if (path === "/api/v2/config/model-provider" && method === "GET") {
      const result = await handleGetModelProvider(config.loadProviderDirectory);
      return jsonResponse(result);
    }

    if (path === "/api/v2/config/model-provider" && method === "PUT") {
      const body = (await req.json()) as any;
      const result = await handleSetModelProvider(
        body,
        config.projectDirectory,
        config.reloadConfig
      );
      return jsonResponse(result, result.success ? 200 : 400);
    }

    if (path === "/api/v2/migration/run" && method === "POST") {
      const body = (await req.json()) as any;
      const strategy = body.strategy || "fresh-start";
      if (strategy !== "fresh-start" && strategy !== "re-embed") {
        return jsonResponse({ success: false, error: "Invalid strategy" });
      }
      const result = await handleRunMigration(strategy, {
        force: body.force === true,
      });
      return jsonResponse(result);
    }

    if (path.startsWith("/api/v2/prompts/") && method === "DELETE") {
      const parts = path.split("/");
      const id = parts[4];
      if (!id || id === "bulk-delete") {
        return jsonResponse({ success: false, error: "Invalid ID" });
      }
      const cascade = url.searchParams.get("cascade") === "true";
      const result = await handleDeletePrompt(id, cascade);
      return jsonResponse(result);
    }

    if (path === "/api/v2/prompts/bulk-delete" && method === "POST") {
      const body = (await req.json()) as any;
      const cascade = body.cascade !== false;
      const result = await handleBulkDeletePrompts(body.ids || [], cascade);
      return jsonResponse(result);
    }

    if (path === "/api/v2/user-profile" && method === "GET") {
      const userId = url.searchParams.get("userId") || undefined;
      const result = await handleGetUserProfile(userId);
      return jsonResponse(result);
    }

    if (path === "/api/v2/user-profile/changelog" && method === "GET") {
      const profileId = url.searchParams.get("profileId");
      const limit = parseInt(url.searchParams.get("limit") || "5");
      if (!profileId) {
        return jsonResponse({ success: false, error: "profileId parameter required" });
      }
      const result = await handleGetProfileChangelog(profileId, limit);
      return jsonResponse(result);
    }

    if (path === "/api/v2/user-profile/snapshot" && method === "GET") {
      const changelogId = url.searchParams.get("chlogId");
      if (!changelogId) {
        return jsonResponse({ success: false, error: "changelogId parameter required" });
      }
      const result = await handleGetProfileSnapshot(changelogId);
      return jsonResponse(result);
    }

    if (path === "/api/v2/user-profile/refresh" && method === "POST") {
      const body = (await req.json().catch(() => ({}))) as any;
      const userId = body.userId || undefined;
      const result = await handleRefreshProfile(userId);
      return jsonResponse(result);
    }

    if (path === "/api/v2/user-profile/ai-cleanup" && method === "POST") {
      const body = (await req.json().catch(() => ({}))) as any;
      const userId = body.userId || undefined;
      const includeIds = Array.isArray(body.includeIds) ? (body.includeIds as string[]) : undefined;
      const profileVersion =
        typeof body.profileVersion === "number" ? body.profileVersion : undefined;
      const result = await handleAICleanup(
        userId,
        includeIds,
        profileVersion,
        config.projectDirectory
      );
      return jsonResponse(result);
    }

    if (path === "/api/v2/user-profile/ai-cleanup/apply" && method === "POST") {
      const body = (await req.json().catch(() => ({}))) as any;
      const userId = body.userId || undefined;
      const result = await handleApplyCleanup(userId, body);
      return jsonResponse(result);
    }

    if (path === "/api/v2/user-profile/item" && method === "PATCH") {
      const body = (await req.json().catch(() => ({}))) as any;
      const result = await handleUpdateProfileItem(body);
      return jsonResponse(result);
    }

    if (path === "/api/v2/skill-drafts" || path.startsWith("/api/v2/skill-drafts/")) {
      const { reviewRequest } = await import("../skills/skill-review.js");
      const result = await reviewRequest(req, path);
      return jsonResponse(result, result.success ? 200 : 400);
    }

    if (path === "/api/v2/skills" && method === "GET") {
      const containerTag = url.searchParams.get("tag") || undefined;
      const enabledOnly = url.searchParams.get("enabledOnly") === "true";
      const result = await handleListSkills({ containerTag, enabledOnly });
      return jsonResponse(result);
    }

    if (path === "/api/v2/skills" && method === "POST") {
      const body = (await req.json().catch(() => ({}))) as any;
      const result = await handleCreateSkill(body);
      return jsonResponse(result, result.success ? 200 : 400);
    }

    if (path.startsWith("/api/v2/skills/") && method === "GET") {
      const id = decodeURIComponent(path.slice("/api/v2/skills/".length));
      if (!id || id.includes("/")) {
        return jsonResponse({ success: false, error: "Invalid skill id" }, 400);
      }
      const result = await handleGetSkill(id);
      return jsonResponse(result, result.success ? 200 : 404);
    }

    if (path.startsWith("/api/v2/skills/") && method === "PUT") {
      const id = decodeURIComponent(path.slice("/api/v2/skills/".length));
      if (!id || id.includes("/")) {
        return jsonResponse({ success: false, error: "Invalid skill id" }, 400);
      }
      const body = (await req.json().catch(() => ({}))) as any;
      const result = await handleUpdateSkill(id, body);
      return jsonResponse(result, result.success ? 200 : 400);
    }

    if (path.startsWith("/api/v2/skills/") && method === "DELETE") {
      const id = decodeURIComponent(path.slice("/api/v2/skills/".length));
      if (!id || id.includes("/")) {
        return jsonResponse({ success: false, error: "Invalid skill id" }, 400);
      }
      const result = await handleDeleteSkill(id);
      return jsonResponse(result, result.success ? 200 : 404);
    }

    // OpenCode HTTP skill catalog (public path; prefer loopback / network auth).
    if (path === "/skills/index.json" && method === "GET") {
      const result = await handleSkillsCatalogIndex();
      if (!result.success || !result.data) {
        return jsonResponse(result, 500);
      }
      return new Response(JSON.stringify(result.data), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    // OpenCode catalog layout: /skills/{id}/{id}.md
    if (path.startsWith("/skills/") && path.endsWith(".md") && method === "GET") {
      const rest = path.slice("/skills/".length);
      const parts = rest.split("/").filter(Boolean);
      if (parts.length !== 2) {
        return new Response("Not Found", { status: 404 });
      }
      const id = decodeURIComponent(parts[0]!);
      const filename = decodeURIComponent(parts[1]!);
      if (!id || filename !== `${id}.md`) {
        return new Response("Not Found", { status: 404 });
      }
      const result = await handleSkillsCatalogFile(id);
      if (!result.success || !result.data?.markdown) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(result.data.markdown, {
        status: 200,
        headers: { "Content-Type": "text/markdown; charset=utf-8" },
      });
    }

    // SPA fallback for client routes (e.g. /profile) — serve the app shell.
    if (method === "GET" && !path.startsWith("/api/") && !extname(path)) {
      return serveStaticFile("index.html", "text/html");
    }

    // API clients always expect a JSON envelope; plain "Not Found" breaks
    // response.json() in the web UI (Unexpected token 'N').
    if (path.startsWith("/api/")) {
      return jsonResponse({ success: false, error: "Not Found" }, 404);
    }
    return new Response("Not Found", { status: 404 });
  } catch (error) {
    return jsonResponse(
      {
        success: false,
        error: String(error),
      },
      500
    );
  }
}

function jsonResponse(data: any, status: number = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}
