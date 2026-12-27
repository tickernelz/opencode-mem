import { z } from "zod";
import { sanitizeMemoryContent } from "../memory/privacy.js";
import type { TursoTx } from "../storage/turso/turso-db.js";
import { skillsManager } from "./skills-manager.js";
import { isValidSkillId } from "./types.js";

const fields = z.object({
  description: z.string().trim().min(1).max(1024),
  content: z.string().trim().min(1).max(16000),
});
type Fields = z.infer<typeof fields>;
type Source = "agent" | "dreaming" | "user";
const columns = `SELECT r.*, (SELECT MAX(p.revision) FROM skill_revisions p WHERE p.id=r.id AND p.published=1) AS live FROM skill_revisions r`;
const latest = `WHERE r.revision=(SELECT MAX(s.revision) FROM skill_revisions s WHERE s.id=r.id)`;
function draft(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    description: String(row.description),
    content: String(row.content),
    revision: Number(row.revision),
    deleted: !!Number(row.deleted),
    source: String(row.source),
    publishedRevision: row.live == null ? null : Number(row.live),
  };
}
export async function drafts(id?: string) {
  const db = await skillsManager.getDb();
  const rows = id
    ? await db.all(`${columns} WHERE r.id=? ORDER BY revision DESC`, [id])
    : await db.all(`${columns} ${latest} ORDER BY id`);
  return rows.map(draft);
}

async function publish(tx: TursoTx, current: ReturnType<typeof draft>) {
  const { id, revision, description, content, deleted } = current;
  const live = await tx.get("SELECT * FROM skills WHERE id=?", [id]);
  const previous = await tx.get(
    "SELECT * FROM skill_revisions WHERE id=? AND published=1 ORDER BY revision DESC LIMIT 1",
    [id]
  );
  // A restore or sync may have replaced the live row independently of draft history.
  if (
    live &&
    (!previous ||
      Number(previous.deleted) ||
      live.name !== id ||
      live.content !== previous.content ||
      live.description !== previous.description ||
      live.container_tag != null)
  )
    throw new Error("Live skill conflicts with this draft");
  const now = Date.now();
  if (deleted) {
    if (live) await tx.run("DELETE FROM skills WHERE id=?", [id]);
  } else if (live) {
    await tx.run(
      "UPDATE skills SET description=?,content=?,updated_at=?,enabled=1,autoinvoke=0 WHERE id=?",
      [description, content, now, id]
    );
  } else {
    await tx.run(
      "INSERT INTO skills(id,name,description,content,created_at,updated_at,enabled,autoinvoke) VALUES(?,?,?,?,?,?,1,0)",
      [id, id, description, content, now, now]
    );
  }
  await tx.run("UPDATE skill_revisions SET published=1 WHERE id=? AND revision=?", [id, revision]);
}

type Action = "create" | "edit" | "delete" | "restore" | "publish";
export async function changeDraft(
  id: string,
  source: Source,
  action: Action,
  revision: number,
  input?: Partial<Fields>
) {
  if (!isValidSkillId(id) || !id.startsWith("agent-")) throw new Error("Invalid managed skill id");
  if (source !== "user" && (action === "publish" || action === "restore"))
    throw new Error("Review required");
  const db = await skillsManager.getDb();
  const result = await db.transaction("write", async (tx) => {
    const row = await tx.get(`${columns} WHERE r.id=? ORDER BY revision DESC LIMIT 1`, [id]);
    const current = row ? draft(row) : null;
    if (!current && (await tx.get("SELECT id FROM skills WHERE id=?", [id])))
      throw new Error("Skill is not agent-managed");
    if (action === "create" && current) throw new Error("Draft already exists; update it instead");
    if (action !== "create" && !current) throw new Error("Draft not found");
    if (action !== "restore" && revision !== (current?.revision ?? 0))
      throw new Error("Revision changed; refresh and review again");
    if (action === "publish" && current) {
      await publish(tx, current);
      return revision;
    }
    const restored =
      action === "restore"
        ? await tx.get("SELECT * FROM skill_revisions WHERE id=? AND revision=?", [id, revision])
        : null;
    if (action === "restore" && !restored) throw new Error("Revision not found");
    const deleted = action === "delete" || !!Number(restored?.deleted);
    const parsed = fields.safeParse(restored ?? (deleted ? current : input));
    if (!parsed.success) throw new Error("Description (1–1024) and content (1–16000) required");
    const { description, content } = parsed.data;
    if (
      [id, description, content].some(
        (s) => sanitizeMemoryContent(s) !== s || /\[REDACTED/i.test(s)
      )
    )
      throw new Error("Remove private data and credentials");
    if (
      current &&
      current.deleted === deleted &&
      current.description === description &&
      current.content === content
    )
      return current.revision;
    if (
      !deleted &&
      (await tx.get(
        `SELECT r.id FROM skill_revisions r ${latest} AND r.deleted=0 AND r.id<>? AND lower(trim(r.content))=lower(?)`,
        [id, content]
      ))
    )
      throw new Error("Duplicate skill content; update existing draft");
    const next = (current?.revision ?? 0) + 1;
    await tx.run(
      "INSERT INTO skill_revisions(id,revision,source,description,content,deleted) VALUES(?,?,?,?,?,?)",
      [id, next, source, description, content, deleted ? 1 : 0]
    );
    return next;
  });
  if (action === "publish") await skillsManager.refreshPublished(id);
  return result;
}

const review = z.object({
  action: z.enum(["publish", "restore", "edit", "delete"]),
  revision: z.number().int().positive(),
  description: z.string().optional(),
  content: z.string().optional(),
});
export async function reviewRequest(req: Request, path: string) {
  try {
    const match = /^\/api\/v2\/skill-drafts(?:\/(agent-[a-z0-9-]+)(\/history)?)?$/.exec(path);
    if (match) {
      const [, id, history] = match;
      if (req.method === "GET" && (!id || history))
        return { success: true, data: { items: await drafts(id) } };
      if (req.method === "POST" && id && !history) {
        const body = review.safeParse(await req.json());
        if (body.success) {
          const { action, revision } = body.data;
          return {
            success: true,
            data: { revision: await changeDraft(id, "user", action, revision, body.data) },
          };
        }
      }
    }
    return { success: false, error: "Invalid skill review request" };
  } catch (error) {
    return { success: false, error: String(error) };
  }
}
