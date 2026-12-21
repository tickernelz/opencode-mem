import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { TursoDb } from "../src/storage/turso/turso-db.js";
import type { SearchResult, ShardInfo } from "../src/storage/turso/types.js";

// bun run bench:recall [--size N] adds N synthetic rows after the original comparison.
const worker = process.argv[2] === "--worker";
const args = process.argv.slice(worker ? 4 : 2);
const size = args.length ? Number(args[1]) : 0;
if (
  args.length &&
  (args.length !== 2 ||
    args[0] !== "--size" ||
    !/^[1-9]\d*$/.test(args[1]!) ||
    !Number.isSafeInteger(size))
) {
  console.error("Usage: bun run bench:recall [--size <positive integer>]");
  process.exit(2);
}

// Bun can cache homedir before the script starts. Set HOME before launching it.
if (!worker) {
  const dir = mkdtempSync(join(tmpdir(), "mem-recall-bench-"));
  try {
    const child = Bun.spawnSync([process.execPath, import.meta.path, "--worker", dir, ...args], {
      env: {
        ...process.env,
        HOME: dir,
        USERPROFILE: dir,
        OPENCODE_MEM_LOG_FILE: join(dir, "bench.log"),
      },
      stdout: "inherit",
      stderr: "inherit",
    });
    process.exitCode = child.exitCode;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(process.exitCode ?? 0);
}
const home = process.argv[3];
if (
  !home ||
  homedir() !== home ||
  process.env.HOME !== home ||
  process.env.USERPROFILE !== home ||
  dirname(home) !== resolve(tmpdir()) ||
  !basename(home).startsWith("mem-recall-bench-")
) {
  throw new Error("Benchmark home is not isolated");
}
const { CONFIG } = await import("../src/config.js");
if (CONFIG.storagePath !== join(home, ".opencode-mem", "data")) {
  throw new Error("Benchmark storage is not isolated");
}
CONFIG.storagePath = mkdtempSync(join(home, "shards-"));
const { tursoConnectionManager: connections } =
  await import("../src/storage/turso/connection-manager.js");
const { tursoShardManager: shards } = await import("../src/storage/turso/shard-manager.js");
const { tursoVectorSearch: search } = await import("../src/storage/turso/vector-search.js");
const { applyProjectBoost, filterRecallResults, selectRecallHits } =
  await import("../src/memory/memory-recall.js");
const { formatContextForPrompt } = await import("../src/memory/context.js");
const { buildRecallQuery } = await import("../src/memory/recall-query.js");
const now = Date.UTC(2026, 11, 1);
const day = 86400000;
const filters = { excludeSessionId: "current", createdAfter: now - 180 * day };
const project = "opencode_project_1234567890abcdef";
const topics = [
  { query: "Wie testen wir vor dem PR?", facts: ["runner", "lint", "types"] },
  { query: "loadUserCache", facts: ["file", "key", "ttl"] },
  { query: "Which port does this project use?", facts: ["port", "host", "proxy"] },
  { query: "Datenbank migrieren", facts: ["backup", "migrate", "verify"] },
  { query: "What is our release procedure?", facts: ["tag", "publish", "smoke"] },
  { query: "Wo ist der Changelog?", facts: ["changelog"] },
];
// One orthogonal query direction per topic; similar rows share the same residual direction.
function vector(topic: number, cosine: number, residual: number) {
  const v = new Float32Array(CONFIG.embeddingDimensions);
  v[topic] = cosine;
  v[topics.length + residual] = Math.sqrt(1 - cosine ** 2);
  return v;
}
const rows: [number, string, string, number, number, number?, string?][] = [
  [0, "runner", "Test runner: Bun", 0.96, 1],
  [0, "runner", "Use bun test for the suite", 0.95, 1],
  [0, "runner", "Tests laufen mit Bun", 0.94, 1],
  [0, "lint", "Lint vor dem PR", 0.89, 2],
  [0, "types", "Run the type check", 0.88, 3],
  [1, "file", "src/load-user-cache.ts", 0.59, 4, 0, "untagged"],
  [1, "key", "Key prefix: user", 0.83, 5],
  [1, "ttl", "Cache TTL: five minutes", 0.76, 6, 0, "untagged"],
  [2, "obsolete", "Previous port: 4000", 0.86, 7, 150],
  [2, "port", "Current port: 4747", 0.85, 7],
  [2, "host", "Listen locally", 0.84, 8],
  [2, "proxy", "Reverse proxy: Caddy", 0.83, 9],
  [2, "foreign", "Other project uses 3000", 0.87, 10, 0, "other"],
  [3, "backup", "Backup first. " + "Details. ".repeat(900), 0.92, 11],
  [3, "migrate", "Migrate offline", 0.85, 12],
  [3, "verify", "Verify row count", 0.78, 13],
  [4, "tag", "Tag release", 0.9, 15],
  [4, "publish", "Publish from CI", 0.86, 16],
  [4, "smoke", "Verify the package. " + "Smoke checks. ".repeat(500), 0.76, 17],
  [5, "changelog", "See CHANGELOG.md", 0.94, 18],
  [5, "noise", "Build artifacts", 0.52, 19, 0, "untagged"],
];
for (let i = 0; i < 12; i++)
  rows.push([3, "excluded", "Ineligible", 0.99, 14, i % 2 ? 200 : 0, "filtered"]);
// Keep the same corpus prefix across sizes. Reserve axis 100 for the unresolved follow-up.
const seed = 42;
async function addLoad(db: TursoDb, count: number) {
  let state = seed;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  }
  for (let offset = 0; offset < count; offset += 500) {
    await db.transaction("write", async (tx) => {
      for (let i = offset; i < Math.min(offset + 500, count); i++) {
        const topic = i % topics.length;
        const kind = Math.floor(i / topics.length) % 20;
        const expired = kind === 2;
        const current = kind === 3;
        // Mix unrelated background, plausible near misses, and high-ranking filtered rows.
        const score =
          topic === 3 && (expired || current)
            ? 0.93 + random() * 0.06
            : kind < 8
              ? 0.6 + random() * 0.19
              : random() * 0.55;
        const axis = 101 + Math.floor(random() * (CONFIG.embeddingDimensions - 101));
        const v = vector(topic, score, axis - topics.length);
        const timestamp = now - (expired ? 181 : 0) * day - Math.floor(random() * 180 * day);
        await search.insertVectorInTransaction(tx, {
          id: `load-${i}`,
          content:
            kind < 8
              ? `Investigation ${i}: ${topics[topic]!.query} (unresolved)`
              : `Archived deployment log ${i}`,
          vector: v,
          tagsVector: kind % 4 === 1 ? undefined : v,
          containerTag: kind % 5 === 0 ? "other" : project,
          createdAt: timestamp,
          updatedAt: timestamp,
          sessionId: current ? "current" : `prior-${i % 100}`,
        });
      }
    });
  }
}

const labels = new Map<string, string>();
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
try {
  const shard = await shards.createShard("project", "1234567890abcdef", 0);
  const db = await connections.getConnection(shard.dbPath);
  for (const [i, [topic, label, content, score, residual, age = 0, kind]] of rows.entries()) {
    const id = `fixture-${i}`;
    labels.set(id, label);
    const v = vector(topic, score, residual);
    await search.insertVector(db, {
      id,
      content,
      vector: v,
      tagsVector: kind === "untagged" ? undefined : v,
      containerTag: kind === "other" ? "other" : project,
      createdAt: now - age * day,
      updatedAt: now - age * day,
      sessionId: kind === "filtered" && !age ? "current" : "prior",
    });
  }
  await compare(shard);
  if (size) {
    await addLoad(db, size);
    console.log(`Synthetic load: ${size} added, ${rows.length + size} total rows, seed=${seed}`);
    await compare(shard);
  }
} finally {
  await connections.closeAll();
}

async function compare(shard: ShardInfo) {
  const cases = [...topics, { query: "dann mach das so", facts: topics[3]!.facts }];
  for (const modern of [false, true]) {
    const times: number[] = [];
    const metrics: number[][] = [];
    for (const [i, { query, facts }] of cases.entries()) {
      const text = modern ? await buildRecallQuery(query, async () => [topics[3]!.query]) : query;
      const topic = topics.findIndex((t) => text?.includes(t.query));
      const q = vector(topic < 0 ? 100 : topic, 1, 0);
      let hits: SearchResult[] = [];
      for (let run = 0; run < 11; run++) {
        const start = performance.now();
        const { results } = await search.searchAcrossShards(
          [shard],
          q,
          "",
          9,
          0.6,
          text ?? "",
          modern ? { ...filters, chatRecall: true } : {}
        );
        const eligible = applyProjectBoost(filterRecallResults(results, filters), project);
        hits = modern ? selectRecallHits(eligible, 3, now) : eligible.slice(0, 3);
        if (run) times.push(performance.now() - start);
      }
      const found = hits.map((h) => labels.get(h.id) ?? h.id);
      const distinct = new Set(found);
      const correct = [...distinct].filter((label) => facts.includes(label)).length;
      const rank = found.findIndex((label) => facts.includes(label));
      const context = await formatContextForPrompt(null, {
        results: hits.map((h) => ({ ...h, selection: "semantic" as const })),
      });
      // Compare only memory payloads, excluding markup and the common prompt header.
      const bytes = modern
        ? [...context.matchAll(/<memory [^>]+>\n([\s\S]*?)\n<\/memory>/g)].reduce(
            (n, m) => n + Buffer.byteLength(m[1]!),
            0
          )
        : hits.reduce((n, h) => n + Buffer.byteLength(h.memory), 0);
      metrics.push([
        correct / facts.length,
        correct / 3,
        rank < 0 ? 0 : 1 / (rank + 1),
        found.length ? 1 - distinct.size / found.length : 0,
        bytes,
      ]);
      console.log(modern ? "chat" : "baseline", cases[i]!.query, found.join(", ") || "—");
    }
    times.sort((a, b) => a - b);
    console.log(
      Object.fromEntries(
        ["uniqueRecall@3", "uniquePrecision@3", "MRR@3", "redundancy", "meanPayloadBytes"].map(
          (key, i) => [key, Number(mean(metrics.map((m) => m[i]!)).toFixed(3))]
        )
      ),
      {
        p50ms: times[Math.ceil(times.length * 0.5) - 1]!.toFixed(3),
        p95ms: times[Math.ceil(times.length * 0.95) - 1]!.toFixed(3),
      }
    );
  }
}
