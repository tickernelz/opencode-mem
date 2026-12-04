# Migrating to opencode-mem 3.0

Breaking changes for the 3.0 cut. Read this before upgrading from 2.x.

## Prerequisites

1. OpenCode **v2** is required (`@opencode/plugin`). The V1 plugin API is gone.
2. Run the **latest 2.x** release once against your existing `storagePath` so legacy libSQL/DiskANN shards finish converting. **3.0 fails fast** on legacy stores.
3. Prefer installing **`opencode-mem@3`** (or a `3.x` range) after that — do not rely on `autoUpdate` to cross majors.

## Auto-update and majors

`autoUpdate` (default `true`) only pulls **same-major** releases (`2.x→2.y`, `3.x→3.y`). When a new major is on npm, the plugin logs/toasts that it is available but **does not** clear the install. Upgrade deliberately:

1. Run latest `2.x` once (legacy store conversion).
2. Clean OpenCode's cached package if needed, e.g. remove `~/.cache/opencode/**/opencode-mem@*` wrappers after switching the plugin spec.
3. Point the host at `opencode-mem@3` / `@3` / a pinned `3.x` version and restart.

## Config removals / renames

| Before (2.x)                                                                  | After (3.0)                                                                                                          |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `chatMessage.injectOn`                                                        | Removed — context refreshes on every authored turn                                                                   |
| `chatMessage.recall: "recent"`                                                | Use `"relevant"` or `"both"` (warns, then falls back to `"relevant"`)                                                |
| `maxProfileItems`, `userProfileDisplayPreferences` / `Patterns` / `Workflows` | Removed (ignored with a warning)                                                                                     |
| `memoryProvider: "uberllm"`                                                   | `"martllm"` (or a `memoryProviders` entry)                                                                           |
| `memoryProvider: "google-gemini"`                                             | Removed — use a protocol / preset / `memoryProviders` entry                                                          |
| Embedding key via bare `OPENAI_API_KEY`                                       | Set `embeddingApiKey` explicitly (`env://…` / literal / `file://…`)                                                  |
| `embeddingIdleTimeoutMs` default `0`                                          | Default `600000` (10 minutes)                                                                                        |
| `embeddingUseTaskPrefixes` default `false`                                    | Default `true` (Nomic). Re-embed after upgrade if you relied on unprefixed vectors; set `false` to keep old behavior |

`databaseEncryptionEnabled` remains **opt-in** (`false` by default). If you enable encryption on an already-modern Turso store, 3.0 preserves `session_id`, soft-deleted trash (`deleted_at`), and the schema `user_version` watermark. Interrupted encrypt swaps are recovered from a `.encrypt-swap.json` journal on the next startup (same idea as re-embed).

Shard **open** failures (locks, wrong encryption key, corrupt files) are reported as open errors — they are **not** treated as “legacy store; run 2.x”. Only pending 2.x migration sidecars / non-Turso vector shapes trigger the 2.x prerequisite message.

## Package exports

| Export     | 3.0                                      |
| ---------- | ---------------------------------------- |
| `.`        | Native plugin entry (only plugin export) |
| `./v2`     | **Removed** — use `opencode-mem` / `.`   |
| `./server` | Already removed                          |
| `./tags`   | Unchanged → `dist/memory/tags.js`        |
| `./tui`    | Unchanged                                |

## Web API

All REST routes are under **`/api/v2/*`**. Unversioned `/api/*` paths are not served.

Examples:

- `GET /api/v2/health`
- `GET /api/v2/memories`
- `GET /api/v2/stats`
- `POST /api/v2/dreaming/run`
- `GET/POST /api/v2/skills`

Static UI, SPA routes, and OpenCode skill catalog paths (`/skills/…`) stay unversioned.

## Host events

Internal handlers use native OpenCode v2 names only:

- Auto-capture / profile learning: `session.execution.succeeded` / `failed` / `interrupted`
- Compaction memory inject: `session.compaction.ended`
- Capture evidence: `session.inbox.delivered`, `session.step.started`, `session.text.ended`, `session.tool.*` (no V1 `message.updated` / `message.part.updated`)

Structured output for capture / profile learning uses the host `session.generate` / `generate.text` path (no separate host agent registration required).

## Providers

Built-in vendor presets remain selectable via `memoryProvider`, but new vendors should be added through **`memoryProviders`** (user registry) instead of first-class code. Prefer protocol ids (`openai-chat`, `openai-responses`, `anthropic`, `minimax`) plus registry entries for custom endpoints.

## After upgrade checklist

- [ ] Latest 2.x ran successfully against this `storagePath`
- [ ] OpenCode plugins list uses `opencode-mem@3` (or a `3.x` range — not only `@latest` while still on 2.x auto-update)
- [ ] Remove `injectOn`, profile display keys, `uberllm` / `google-gemini`
- [ ] Point any external HTTP clients at `/api/v2/…`
- [ ] If recall quality drops after Nomic prefixes: run Web UI re-embed, or set `embeddingUseTaskPrefixes: false`
- [ ] Clear stale OpenCode package cache wrappers if the host still loads an old major
