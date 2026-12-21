import { createHash } from "node:crypto";

// Different transports (including credentialed HTTPS and scp syntax) often
// refer to the same origin. Never put the URL or checkout path in an archive.
export function portableProjectId(remote?: string): string | undefined {
  let origin: string | undefined;
  if (remote) {
    const scp = /^(?:[^@/]+@)?([^:/\\]+):(.+)$/.exec(remote);
    try {
      const url = new URL(
        !remote.includes("://") && scp && scp[1]!.length > 1 ? `ssh://${scp[1]}/${scp[2]}` : remote
      );
      if (url.hostname && url.protocol !== "file:") {
        const path = url.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
        if (path) origin = `${url.hostname.toLowerCase()}${url.port ? `:${url.port}` : ""}/${path}`;
      }
    } catch {
      /* Local filesystem remotes have no portable host. */
    }
  }
  if (!origin) return undefined;
  return createHash("sha256").update(`remote:${origin}`).digest("hex").slice(0, 16);
}
