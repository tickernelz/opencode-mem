import { existsSync, readFileSync } from "node:fs";
import { join, dirname, extname, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { getOrCreateAuthToken } from "./auth-token.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export function contentTypeFor(filename: string): string {
  switch (extname(filename).toLowerCase()) {
    case ".html":
      return "text/html";
    case ".js":
    case ".mjs":
      return "application/javascript";
    case ".css":
      return "text/css";
    case ".ico":
      return "image/x-icon";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".woff":
      return "font/woff";
    case ".woff2":
      return "font/woff2";
    case ".ttf":
      return "font/ttf";
    case ".json":
      return "application/json";
    case ".map":
      return "application/json";
    default:
      return "application/octet-stream";
  }
}

export function serveStaticFile(filename: string, contentType: string): Response {
  try {
    const webDir = [join(__dirname, "..", "web"), join(__dirname, "..", "..", "dist", "web")].find(
      (candidate) => existsSync(candidate)
    );
    if (!webDir) {
      return new Response("File not found", { status: 404 });
    }

    const filePath = normalize(join(webDir, filename));
    const normalizedWebDir = normalize(webDir);
    if (filePath !== normalizedWebDir && !filePath.startsWith(`${normalizedWebDir}${sep}`)) {
      return new Response("File not found", { status: 404 });
    }
    if (!existsSync(filePath)) {
      return new Response("File not found", { status: 404 });
    }

    const cacheControl =
      filename.startsWith("assets/") || contentType.startsWith("font/")
        ? "public, max-age=31536000, immutable"
        : contentType.startsWith("image/")
          ? "public, max-age=86400"
          : "no-cache";

    if (
      contentType.startsWith("image/") ||
      contentType.startsWith("font/") ||
      contentType === "application/octet-stream"
    ) {
      const content = readFileSync(filePath);
      return new Response(content, {
        headers: {
          "Content-Type": contentType,
          "Cache-Control": cacheControl,
        },
      });
    }

    let content = readFileSync(filePath, "utf-8");

    if (filename === "index.html" || filename.endsWith("/index.html")) {
      const token = getOrCreateAuthToken();
      content = content.replace(
        "</head>",
        `<script>window.__OPENCODE_MEM_TOKEN__=${JSON.stringify(token)};</script></head>`
      );
    }

    return new Response(content, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": cacheControl,
      },
    });
  } catch {
    return new Response("File not found", { status: 404 });
  }
}
