import { randomUUID } from "node:crypto";
import { oid, readSnapshot, snapshot } from "./git-format.js";
import { NativeGit } from "./git-native.js";
import type { Entry } from "./types.js";

export class GitStore {
  private readonly git: NativeGit;
  private readonly ref: string;
  private readonly snapshots = new Map<string, ReturnType<typeof readSnapshot>>();

  constructor(
    dir: string,
    private readonly remote: string,
    branch: string,
    sshKeyPath?: string
  ) {
    if (
      !branch
        .split("/")
        .every(
          (part) =>
            /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part) &&
            !part.includes("..") &&
            !part.endsWith(".") &&
            !part.endsWith(".lock")
        )
    )
      throw new Error("Invalid Git branch");
    this.ref = `refs/heads/${branch}`;
    this.git = new NativeGit(dir, remote, sshKeyPath);
  }

  private load(sha: string) {
    const cached = this.snapshots.get(sha);
    if (cached) return cached;
    const pending = readSnapshot(this.git, sha).catch((error) => {
      if (this.snapshots.get(sha) === pending) this.snapshots.delete(sha);
      throw error;
    });
    // Keep the sync base, remote tip and outgoing snapshot, including in-flight reads.
    if (this.snapshots.size >= 3) this.snapshots.delete(this.snapshots.keys().next().value!);
    this.snapshots.set(sha, pending);
    return pending;
  }

  private async tip(allowMissing = false): Promise<string | null> {
    const { stdout } = await this.git.run(["ls-remote", "--refs", "--", this.remote]);
    if (!stdout) return null;
    for (const line of stdout.trimEnd().split("\n")) {
      const [id, ref] = line.split("\t");
      if (ref === this.ref) return oid(id!);
    }
    if (allowMissing) return null;
    throw new Error("Nonempty Git remote lacks the dedicated sync branch");
  }

  async fetch(): Promise<string | null> {
    await this.git.prepare(true);
    const sha = await this.tip();
    if (!sha) return null;
    await this.obtain(sha);
    return sha;
  }

  private async obtain(sha: string) {
    const ref = "refs/opencode-mem/tip";
    const old = (
      await this.git.run(["rev-parse", "--verify", "--quiet", ref], "", true)
    ).stdout.trim();
    if (old !== sha && (await this.git.run(["cat-file", "-e", sha], "", true)).code !== 0) {
      await this.git.run([
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--no-recurse-submodules",
        "--",
        this.remote,
        sha,
      ]);
    }
    await this.load(sha);
    if (old === sha) return;
    // A rewritten tip may still be the persisted base for offline recovery.
    if (old && !(await this.isAncestor(old, sha))) {
      await this.git.run(["update-ref", `refs/opencode-mem/fetched/${old}`, old]);
    }
    const update = await this.git.run(["update-ref", ref, sha, old], "", true);
    if (update.code !== 0) {
      // A concurrent fetch moved the shared ref. Pin our result independently.
      await this.git.run(["update-ref", `refs/opencode-mem/fetched/${sha}`, sha]);
    }
  }

  async read(sha: string): Promise<Entry[]> {
    await this.git.prepare();
    return structuredClone((await this.load(sha)).entries);
  }

  async deleted(sha: string): Promise<string[]> {
    await this.git.prepare();
    return [...(await this.load(sha)).deleted];
  }

  async commit(entries: Entry[], parent: string | null, message: string): Promise<string> {
    await this.git.prepare();
    const previous = parent === null ? null : await this.load(parent);
    // Independent roots keep concurrent/offline snapshots reachable even if a
    // later fetch advances the remote before the caller persists its base.
    const ref = `refs/opencode-mem/local/${randomUUID()}`;
    const input = snapshot(entries, parent, message, ref, previous);
    const { stdout } = await this.git.run(["fast-import", "--quiet", "--done"], input);
    return oid(stdout.trim());
  }

  async isAncestor(base: string, tip: string): Promise<boolean> {
    const args = ["merge-base", "--is-ancestor", oid(base), oid(tip)];
    await this.git.prepare();
    const { code } = await this.git.run(args, "", true);
    if (code === 0) return true;
    if (code === 1) return false;
    throw new Error("Git could not determine commit ancestry");
  }

  async push(sha: string): Promise<boolean> {
    await this.git.prepare(true);
    const { parents } = await this.load(sha);
    const expected = parents[0] ?? null;
    const current = await this.tip(expected !== null);
    if (current === sha) return true;
    if (parents.length > 1) throw new Error("Cannot publish a merge snapshot");
    if (current !== expected) {
      if (current) await this.obtain(current);
      return false;
    }
    // A lease can override Git's fast-forward check. Bind it only to the
    // commit's sole parent (necessarily a fast-forward), or absence for a root.
    const lease = `--force-with-lease=${this.ref}:${expected ?? ""}`;
    const { code, stdout } = await this.git.run(
      ["push", "--porcelain", "--no-verify", lease, "--", this.remote, `${sha}:${this.ref}`],
      "",
      true
    );
    if (code === 0) return true;
    if (/^!\t[^\t]+\t\[rejected\] \((?:non-fast-forward|fetch first|stale info)\)$/m.test(stdout))
      return false;
    // A racing receive-pack may reject the ref lock after advertising the old tip.
    if ((await this.tip(true)) !== current) return false;
    throw new Error("Git push failed");
  }

  async history(sha: string): Promise<Array<{ id: string; time: number; message: string }>> {
    await this.git.prepare();
    await this.load(sha);
    const { stdout } = await this.git.run([
      "log",
      "--no-show-signature",
      "-z",
      "--format=%H%x00%ct%x00%B",
      sha,
      "--",
    ]);
    const fields = stdout.split("\0");
    const history = [];
    for (let i = 0; i < fields.length - 1; i += 3) {
      history.push({
        id: oid(fields[i]!),
        time: Number(fields[i + 1]) * 1000,
        message: fields[i + 2]!,
      });
    }
    return history;
  }

  async test(): Promise<void> {
    await this.fetch();
  }
}
