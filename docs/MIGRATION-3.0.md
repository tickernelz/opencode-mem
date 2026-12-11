# Migrating to opencode-mem 3.0

Breaking changes for the 3.0 cut. Read this before upgrading from 2.x.

## Prerequisites

1. OpenCode **v2** is required (`@opencode/plugin`). The V1 plugin API is gone.
2. Prefer **`opencode-mem@3`** (or `opencode-mem@3.0.1+`). From **3.0.1**, startup runs the same libSQL/DiskANN → Turso conversion that 2.x used, so a direct jump from 2.x is supported — there is no “run the latest 2.x once first” step. Pin `opencode-mem@2` / `opencode-mem@latest-2` only if you intentionally stay on the 2.x line.

## Auto-update and majors

Two separate updaters:

- **OpenCode host:** a plugin entry `opencode-mem@latest` (or a semver range) is checked on startup and about every 24 hours, then installed and hot-reloaded — including across majors. That path ignores `autoUpdate` in `opencode-mem.jsonc`. Prefer `opencode-mem@3` so the host stays on 3.x; use an exact pin (for example `opencode-mem@3.0.4`) to disable host auto-install.
- **Plugin `autoUpdate` (default `true`):** only clears OpenCode’s cached install for a newer **same-major** npm release (`3.x→3.y`) and asks for a restart. It does not keep `@latest` on an older major.

Deliberate upgrade:

1. Point the host at `opencode-mem@3` / `@3` (or a pinned 3.x version) and restart.
2. Clean OpenCode's cached package if needed, e.g. remove `~/.cache/opencode/**/opencode-mem@*` wrappers after switching the plugin spec.

## Config removals / renames

| Before (2.x)                                                                  | After (3.0)                                                                                                                                                     |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chatMessage.injectOn`                                                        | Removed — context refreshes on every authored turn                                                                                                              |
| `chatMessage.recall: "recent"`                                                | Use `"relevant"` or `"both"` (warns, then falls back to `"relevant"`)                                                                                           |
| `maxProfileItems`, `userProfileDisplayPreferences` / `Patterns` / `Workflows` | Removed (ignored with a warning)                                                                                                                                |
| `memoryProvider: "uberllm"`                                                   | Removed — use `"openai-chat"` with your endpoint, model, and API key, or a `memoryProviders` entry                                                              |
| `memoryProvider: "google-gemini"`                                             | Removed — use a supported `memoryProvider` mode or a `memoryProviders` entry                                                                                    |
| Embedding key via bare `OPENAI_API_KEY`                                       | Set `embeddingApiKey` explicitly (`env://…` / literal / `file://…`)                                                                                             |
| `embeddingIdleTimeoutMs` default `0`                                          | Default `600000` (10 minutes)                                                                                                                                   |
| `embeddingUseTaskPrefixes` default `false`                                    | Default `true` (Nomic). Web UI detects the prefix/config fingerprint mismatch and offers re-embed; set `false` to keep old unprefixed vectors without migrating |

`databaseEncryptionEnabled` remains **opt-in** (`false` by default). If you enable encryption on an already-modern Turso store, 3.0 preserves `session_id`, soft-deleted trash (`deleted_at`), and the schema `user_version` watermark. Interrupted encrypt swaps are recovered from a `.encrypt-swap.json` journal on the next startup (same idea as re-embed).

Shard **open** failures (locks, wrong encryption key, corrupt files) still surface as startup errors. Pending migration sidecars / non-Turso vector shapes are converted by the restored legacy migrator on first 3.0.1+ boot.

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

- [ ] OpenCode plugins list uses `opencode-mem@3` / `@3` (3.0.1+), not a bare `@latest` unless you want host major jumps
- [ ] First boot after upgrade completed (legacy stores convert automatically)
- [ ] Remove `injectOn`, profile display keys, `uberllm` / `google-gemini`
- [ ] Point any external HTTP clients at `/api/v2/…`
- [ ] If the Web UI shows an embedding-config migration banner (Nomic prefixes / pooling): run re-embed, or set `embeddingUseTaskPrefixes: false` to keep 2.x vectors
- [ ] Clear stale OpenCode package cache wrappers if the host still loads an old major
