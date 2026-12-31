# OpenCode Memory

[![npm version](https://img.shields.io/npm/v/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![npm downloads](https://img.shields.io/npm/dm/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![license](https://img.shields.io/npm/l/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![GitHub stars](https://img.shields.io/github/stars/tickernelz/opencode-mem.svg)](https://github.com/tickernelz/opencode-mem)
[![Website](https://img.shields.io/badge/website-opencode--mem.zhafron.my.id-blue)](https://opencode-mem.zhafron.my.id)
[![Docs](https://img.shields.io/badge/docs-opencode--mem.zhafron.my.id%2Fdocs-blue)](https://opencode-mem.zhafron.my.id/docs/)

![OpenCode Memory Banner](.github/pics/banner.png)

Languages: **🇬🇧** | [🇩🇪](./.github/i18n/README.de.md) | [🇨🇳](./.github/i18n/README.zh.md) | [🇸🇦](./.github/i18n/README.ar.md) | [🇹🇷](./.github/i18n/README.tr.md) | [🇳🇱](./.github/i18n/README.nl.md) | [🇫🇷](./.github/i18n/README.fr.md)

A persistent memory system for AI coding agents that enables long-term context retention across sessions using local vector database technology.

## Core Features

- **Local database:** embedded Turso with native vector search, stored under `storagePath`. No separate vector database.
- **Intelligent prompt-based memory extraction (auto-capture):** when a session goes idle, a background AI request turns the technical work into persistent project memories.
- **Automatic recall:** relevant memories and the user profile are injected into the model's context (`chatMessage`).
- **User profile learning:** a cross-project summary of your preferences, patterns and workflows.
- **Memory hygiene:** smart deduplication, optional update-on-capture, and optional dreaming consolidation with recoverable trash.
- **Multi-provider AI support:** any provider configured in OpenCode (`opencodeProvider` / `opencodeModel`), or a manual API: OpenAI Chat Completions, OpenAI Responses, Anthropic, MiniMax.
- **Embeddings:** 12+ local embedding models on CPU (no GPU needed) or any OpenAI-compatible embeddings API.
- **Full-featured web UI:** unified memory–prompt timeline, user profile, skill library, Markdown vault and health stats, with optional HTTP Basic Auth.
- **Privacy:** `<private>` tags, credential redaction before capture, and optional encryption at rest.
- **Portability:** optional Markdown vault backend, and `memory` tool `export` / `import` / `migrate` for moved or copied projects.
- **[Backup & Sync](docs/backup.md):** export and restore JSON, schedule local snapshots, or use a private Git repository for one-way backup or two-way sync across devices.

## Memory credential redaction

Before auto-capture sends context to its configured summarization provider (including fallback),
the plugin removes recognizable credentials from user text, assistant text, tool inputs,
preserved tool-result evidence and prior-memory context. Pending prompts/evidence are sanitized
before persistence; generated summaries and tags are sanitized again before embedding and new
memory writes. The explicit memory `add` tool uses the same write boundary. This applies to
both Turso and plugin-created Markdown memories, without an extra model call or dependency.

Recognized formats include supported GitHub tokens, OpenAI/Anthropic/OpenRouter/Google API key
shapes, Slack tokens, AWS access key IDs, bearer credentials and PEM private keys, plus
conservative credential assignments. Replacements retain useful surrounding context. Existing
`<private>...</private>` protection remains: nested or unclosed regions fail closed. An unclosed
PEM private-key opener similarly redacts to the end of that text. Auto-capture removes private
regions from joined tool results before shortening them. Credential checks on large tool results
scan only the first and last 2 KiB of the redacted text before the final 2 KiB excerpt. Plugin diagnostic
strings use the same sanitizer; matches are never reported separately.

**Limits:** this is best-effort protection for the plugin's memory copies, not OpenCode's original
conversation, main-model requests or tool traffic. Arbitrary passwords, all-letter bearer values,
custom/encoded tokens,
obfuscated values and credentials split across separate messages may not be recognized. Use
`<private>` for other sensitive text. Hashes, UUIDs and arbitrary long strings are not treated as
secrets. Existing stored memories are not scanned or rewritten. Web/API additions, imports,
user-edited Markdown reconciliation, migrations and profile/dreaming generation have separate
paths and are not covered by this capture/add guarantee. Content and tag edits through the
shared memory client are sanitized when supplied, but untouched historical fields are preserved
(and can still be re-embedded by existing edit behavior).
New capture/add content is already redacted when later searched, displayed or injected; this is
not a read-time scrub of historical data. Keep credentials out of memory input where possible,
and rotate any credential already disclosed.

## Prerequisites

This plugin uses embedded Turso (`@tursodatabase/database`) with `F32_BLOB` vectors and exact cosine search via `vector_distance_cos`. No separate vector database or custom SQLite build is required.

**Recommended runtime:**

- Bun
- Standard OpenCode plugin environment
- Internet access on first use if you use the default local embedding model, because the model is downloaded by `@huggingface/transformers`.
- For source/development installs, run `bun install` before building or testing. The published plugin package installs its runtime dependencies automatically through OpenCode.

**CI-tested platforms:** Ubuntu 24.04 / 26.04, Windows, and macOS 15 / 26 on Apple Silicon (`darwin/arm64`). Older macOS versions are outside the current GitHub-hosted runner set.

**Native database requirements:** `@tursodatabase/database` provides bindings for glibc Linux (x64 and arm64), Apple Silicon macOS, and x64 Windows. Alpine and other musl-based Linux distributions ([#418](https://github.com/tickernelz/opencode-mem/issues/418)) and Intel Macs (`darwin/x64`) lack a compatible binding. Remote embeddings still require this local database.

**Notes:**

- Vector embeddings are stored and searched directly in Turso; inserts store `F32_BLOB` vectors for exact cosine ranking.
- Vector search uses exact cosine distance via `vector_distance_cos` (no DiskANN / approximate index), with optional keyword hybrid ranking when a query string is provided (`@tursodatabase/database` does not ship FTS5).
- Session lookups use an indexed `session_id` column (backfilled from `metadata.sessionID` on schema v2).
- Auto-capture and user profile learning require an AI provider that can return structured/tool-call output. Memory search/add/list still work without auto-capture provider configuration.

### Hardware / resource expectations

opencode-mem does **not** require a GPU. Local embeddings run on CPU via `@huggingface/transformers` and ONNX (there is no MLX backend). Extra VRAM is not needed.

| Workload                                                      | Typical extra resources                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local embeddings** (default `Xenova/nomic-embed-text-v1`)   | About **0.5–2 GB RAM** while the model is loaded, depending on the Hugging Face id you pick. First use downloads the model; disk cache lives under `{storagePath}/.cache` (default `~/.opencode-mem/data/.cache`) and is often **hundreds of MB to ~1–2 GB** per model. |
| **Remote embeddings** (`embeddingApiUrl` + `embeddingApiKey`) | Negligible local ML RAM — only plugin + Turso overhead.                                                                                                                                                                                                                 |
| **Database / plugin**                                         | Turso on disk under `storagePath`. Size grows with how many memories you store, not with GPU memory.                                                                                                                                                                    |

For the supported host platforms, see [Prerequisites](#prerequisites). For the local and remote options, see [Choosing / configuring embeddings](#choosing--configuring-embeddings).

### Upgrading from legacy SQLite shards

**Legacy libSQL/DiskANN indexes are no longer converted automatically.** If your store still uses them, close all OpenCode sessions, back up `storagePath`, and start once with `opencode-mem@3.1.1` pinned to that same storage path. Verify that your memories are accessible before upgrading. Fresh installations and already-converted Turso stores need no extra step. Migration of readable SQLite shards and recovery of interrupted swaps are unchanged.

Full 2.x → 3.0 checklist (config removals, `/api/v2`, exports, Nomic prefixes): [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

Plugin setup and provider registration do not wait for the storage handoff. If an older plugin installation still owns storage after 2 seconds, memory stays unavailable for that location rather than opening the database concurrently. Reload the location after the old installation closes, or restart the service if it never releases storage. If another process holds the database, memory requests, DB-backed skills, and the web UI may wait up to 10 seconds for the handoff before initialization continues.

On macOS and Linux, multiple OpenCode sessions can share the same `storagePath` via Turso’s experimental `multiprocess_wal` (every process must use the same mode — restart all sessions after upgrading). On Windows the engine rejects that flag, so only one OpenCode session can own the memory databases at a time.

`tursoMultiprocessWal: false` opens in single-owner mode instead: other processes then fail with `database is locked` rather than sharing the store. That is the safer choice if non-plugin tools touch the same files, because a _writing_ foreign SQLite process makes Turso’s WAL index stale and its own next write is silently lost. `tursoAutoHeal` (default `true`) moves a store’s `-shm`/`-tshm` index sidecars into `storagePath/recovery/<db>-<timestamp>/` and retries once when an open fails with a stale WAL index, after verifying a copy of the main database. A non-empty `-wal` is never moved, so committed but uncheckpointed transactions survive; only an absent or 0-byte `-wal` is removed. Concurrent sessions serialise healing through `storagePath/recovery/<db>.lock`.

If a shard becomes incompatible (for example after changing `embeddingDimensions`), writes are blocked and the original database is left untouched. Use the Web UI's re-embed migration to build and verify a replacement before it is swapped into place. The previous shard remains available as `<shard>.db.pre-reembed-<pid>-<timestamp>.bak`.

## Schema migrations

Local Turso shards and auxiliary databases (`metadata.db`, `user-prompts.db`, `user-profiles.db`, `ai-sessions.db`) are upgraded with ordered `PRAGMA user_version` migrations in `src/storage/turso/schema-migrations.ts`. Migrations are idempotent: starting the plugin applies only pending versions.

## Getting Started

For OpenCode v2, add the package to the native `plugins` list:

```jsonc
{
  "plugins": ["opencode-mem@3"],
}
```

OpenCode also loads the package's `./tui` companion automatically so
auto-capture / profile / error toasts render in the TUI (server plugins
cannot call `ui.toast` directly). You do not need a second entry in
`plugins`. If you run a CLI-only TUI against a remote OpenCode server,
register `opencode-mem/tui` in that CLI's plugin list (for example
`cli.json`) so the companion can subscribe to toast RPC events.

Use `opencode-mem@3` so OpenCode stays on the 3.x line. Prefer that over
`@latest`: OpenCode itself installs and hot-reloads plugins written as
`name@latest` (and semver ranges) on startup and about every 24 hours, including
across majors (`2.x` → `3.0`). That host path does **not** read
`autoUpdate` in `opencode-mem.jsonc`. Stay on 2.x with `opencode-mem@2` or
`opencode-mem@latest-2`. Pin an exact version (for example `opencode-mem@3.0.4`)
if you want OpenCode to leave the install alone.

Separately, when the plugin is installed under an OpenCode `@latest` / range
wrapper and `autoUpdate: true` in `opencode-mem.jsonc` (default), the plugin
clears that cached install for a newer **same-major** npm release and asks you
to restart. That switch does not hold an `@latest` entry on an older major.
Pinned wrappers like `opencode-mem@3.0.4` are never cleared by the plugin either.
For legacy DiskANN stores, complete the [upgrade step](#upgrading-from-legacy-sqlite-shards) first. See [docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md).

### Automatic memory context on OpenCode v2

By default, the v2 plugin supplies automatic memory context through the model's system context.
These blocks are not added to the authored user prompt or stored in the chat transcript.
Automatic memory context refreshes on each authored user turn so recall stays
aligned with the current prompt (`recall: "relevant"` / `"both"`, issue #460).

After a host or plugin restart, a resumed session rebuilds its context from the
current memory store on its next model request, even if no new user prompt arrives.
The rebuilt context may differ from the original as memories and the profile evolve.
Restoration does not capture a synthetic user prompt or store a second copy of the
memory text in OpenCode plugin storage. Compaction invalidates the cached automatic
context; the existing compaction-memory restoration also continues to run.

For prefix caching, set `chatMessage.cacheStableRecall` to `true`. Each new user
message keeps a fixed recall snapshot across tool calls and restarts. This stores
**plaintext memories and profile context in OpenCode message metadata** and uses
more context tokens. See [configuration](docs/configuration.md) for retention details.

### Using a local checkout

To run the plugin from a local source checkout instead of the npm release, `bun install && bun run build` in the checkout, then point the `plugins` list at the checkout directory:

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-mem"],
}
```

Point at the package root, not at `dist/` or a single file. OpenCode resolves a directory plugin by falling back to `<directory>/index` (OpenCode does not read `package.json` `exports`/`main` for a path spec on current releases), so this repository ships a thin root `index.js` that re-exports the built v2 entrypoint from `dist/plugin.js`, and a root `tui.js` that re-exports `dist/tui.js` for the TUI companion. A path to a file is rejected (`configured plugin path must be a directory`), and a directory without a root `index.js` is skipped silently.

### Optional database encryption at rest

Enable AES-256-GCM encryption for local Turso shards in `~/.config/opencode/opencode-mem.jsonc`:

```jsonc
{
  "databaseEncryptionEnabled": true,
}
```

On first start the plugin creates `~/.config/opencode/opencode-mem-db.key` (32-byte hex key, `chmod 600`) and migrates existing plaintext shards. Override with `"databaseEncryptionKey": "env://OPENCODE_MEM_DB_KEY"` or `"file://~/path/to.key"` if you manage the key yourself. Losing the key means the encrypted databases cannot be opened. `databaseEncryptionCipher` selects the cipher: `aes256gcm` (default), `aes128gcm`, `aegis256`, `aegis256x2`, `aegis128l`, `aegis128x2` or `aegis128x4`.

**Windows:** use `%USERPROFILE%\.config\opencode\opencode.json` (for example `C:\Users\<you>\.config\opencode\opencode.json`). This plugin does **not** read `%APPDATA%` or `%LOCALAPPDATA%` for its OpenCode plugin entry — put the file under `.config\opencode` in your user profile, then restart OpenCode. If the plugin does not appear, confirm that path and restart again.

The plugin downloads automatically on next startup.

## How to use day-to-day

You do **not** need to ask OpenCode to “remember” things for the plugin to work. With the defaults, memory builds up as you work.

### Typical daily flow

1. Enable the plugin (see [Getting Started](#getting-started)) and restart OpenCode.
2. Configure an AI provider for auto-capture — recommended: `opencodeProvider` + `opencodeModel` (or `"opencodeModel": "inherit"`). Details under [Auto-Capture AI Provider](#auto-capture-ai-provider).
3. Work normally in OpenCode. When a session goes idle, auto-capture extracts memorable technical context and stores it.
4. In later sessions, relevant memories are injected into context (see `chatMessage` / compaction settings). Browse or edit them in the web UI at `http://127.0.0.1:4747`. When enabled, the server stays available across project switches, even with no projects loaded, until the host process exits. It does not keep the host running on its own.
5. Use the `memory` tool when you want something stored or retrieved immediately (see [Usage Examples](#usage-examples)).

### Automatic vs manual memory

| Approach                                               | When it runs                                        | What you do                                                                                        |
| ------------------------------------------------------ | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Auto-capture** (`autoCaptureEnabled: true`, default) | After conversation turns when the session goes idle | Nothing — extraction is automatic                                                                  |
| **Manual** `memory` tool / commands                    | On demand                                           | `add`, `search`, `list`, `profile`, `forget`, `list-shards`, `migrate`, `export`, `import`, `help` |

Manual search/add/list still work even if auto-capture has no provider configured. Auto-capture and user profile learning need a provider that can return structured/tool-call output.

### Memory vs AGENTS.md vs Skills

| Store in **memory**                                                  | Store in **AGENTS.md** / static docs                        | Store as **Skills** (web UI / `skills.db`)            |
| -------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------- |
| Project-specific decisions, bug patterns, “we tried X and it failed” | Stable rules and workflows that rarely change               | Reusable procedures the agent loads on demand         |
| User preferences discovered over sessions                            | Always-on coding conventions and process                    | Team-editable skill packs shared via the same storage |
| Facts that should follow you across chats                            | Instructions every agent should see regardless of retrieval | OpenCode-native `skill` tool (V2 plugin bridge)       |

Rule of thumb: lasting always-on project instructions → `AGENTS.md`; growing work context → memory; reusable on-demand procedures → **Skills**.

#### Shared Skills (V2)

- Create/edit skills in the web explorer (**Skills** tab at `/skill-library`).
- Persisted in `skills.db` under the plugin storage path (not as memory vectors).
- On OpenCode **V2**, the plugin registers enabled skills via `ctx.skill.transform` so the agent can load them with the native `skill` tool.
- Optional HTTP catalog for other OpenCode instances: `"skills": ["http://127.0.0.1:4747/skills/"]` (serves `/skills/index.json` and `/skills/<id>/<id>.md` — separate from the UI path).
- REST: `GET/POST /api/v2/skills`, `GET/PUT/DELETE /api/v2/skills/:id`.

**Agent-managed skills (opt-in):** Set `"agentSkills": true` in the global config and restart OpenCode. The `skill_memory` tool can propose reusable procedures, not publish them. Review, edit, publish or restore revisions in **Skills**. With `"dreamSkills": true`, successful Dreaming consolidations can also propose procedures. [Configuration and review workflow](docs/configuration.md#agent-managed-skills).

### Health stats

The web UI's **Stats** tab (at `/stats`) shows memory-system health at a glance: totals per scope, per-shard memory counts with stale/missing-shard warnings and a same-tag duplication proxy, the active user-profile version, and a 14-day activity series (captures, skipped captures, profile/compaction injections, and errors bucketed by message) parsed from the plugin's own structured logs in `~/.opencode-mem/`. It is read-only — `GET /api/v2/stats` — and degrades per section if a database is unavailable, so it keeps reporting during incidents.

### Intelligent prompt-based memory extraction

That phrase in the feature list is **auto-capture**: after a conversation, a background AI request summarizes technical work and saves it as memory. No special prompt from you is required. It uses `opencodeProvider` / `opencodeModel` when set, otherwise the manual `memoryProvider` fallback.

Auto-capture uses bounded textual tool outcomes alongside assistant text. Invocation status is
not proof that a command, test, or task succeeded: summaries must distinguish plans, attempts,
failures, observed results and unverified claims. Useful failure/recovery lessons can be
remembered; routine command failures need not produce memories.

An answer lasts until your next prompt, so work the agent does after a background command or
agent reports back belongs to the same memory. If it happens after the capture, the next idle
summarizes the whole answer again and rewrites that memory.

Tool results are privacy-filtered before truncation, limited to 2 KiB per result and 16 KiB
for the whole tool-evidence block (or less under a small context budget). Up to 32 calls are
retained, preserving early and recent attempts and explicitly marking omissions. File
attachments, arbitrary metadata and full logs are not imported. This adds no new evidence
store; existing deleted-session recovery bounds/expiry remain unchanged. These excerpts
are partial evidence, not a verifier, and model summaries can still be wrong.

Generated capture summaries are limited to 8 KiB UTF-8, with at most eight 64-byte tags.
Oversized responses use the existing fallback/retry path rather than silently chopping away
an outcome caveat; oversized update-on-capture rewrites fall back to adding the bounded draft.
These limits apply before memory embedding/storage, not to all provider response traffic.
External providers retain requests and raw responses in their existing session history
(seven-day default expiry), before capture validation. Tool evidence in requests is bounded,
but this does not bound raw provider responses; retries retain separate copies and cleanup
must run.
This is not a global database-size cap, and deleting rows need not immediately shrink DB/WAL
files. No historical memories or provider-history settings are changed.

**Scheduling the summary.** Auto-capture debounces the session's execution-terminal event: the
summary runs `autoCaptureIdleDelayMs` after the last turn (default `10000`, clamped to
`0..3600000`). Raise it — for example `1200000` (20 minutes) — when the summary model is the same
model you use interactively and background captures keep queueing against it. With
`autoCaptureIdleResetOnPrompt: true` (opt-in) a pending summary is dropped when you send a new
prompt into that session instead of running anyway: the summary is not urgent while you work, and
the next idle period re-arms the delay. Nothing is skipped — the prompts stay pending, and the next
capture (or the startup recovery sweep after a restart) covers them. Deleting a session still
captures immediately, and plugin shutdown clears pending timers.

### User profile

The **User Profile** is a separate, cross-project summary of how you like to work (preferences, habits). It is updated on an interval (`userProfileAnalysisInterval`, default every 10 analyzed prompts), shown in the web UI’s profile view, and readable via `memory({ mode: "profile" })`. You do not populate it by hand for normal use — profile learning fills it when a provider is ready. Output language follows `autoCaptureLanguage` (default `"auto"`, mirroring the language of your prompts), the same setting used for auto-captured memories.

**“No profile found. Keep chatting to build your profile.”** is the expected empty state, not a crash. Profile learning needs:

1. Auto-capture running with a reachable provider (`opencodeProvider` + `opencodeModel`, or a complete manual fallback with `memoryModel` + `memoryApiUrl`).
2. Enough session prompts since the last analysis — at least `userProfileAnalysisInterval` (default **10**).
3. That provider to support structured/tool-call output (same requirement as auto-capture).

If you have chatted for a while and still see the message, check that auto-capture is actually firing in the logs and that the configured provider succeeds (failed profile analysis no longer hides behind a generic empty state when the provider errors).

### Web UI

Web search combines semantic memory matches with keyword and tag matches. Captured prompt search treats `%`, `_`, and backslashes literally. Project filters without a known project path skip prompt results rather than searching all projects.

Open `http://127.0.0.1:4747` to browse the memory–prompt timeline, inspect captures, and manage the user profile. The UI has six views: **Project memories** (`/project-memories`), **User profile** (`/user-profile`), **Skill library** (`/skill-library`), **Markdown vault** (`/markdown-vault`), **Stats** (`/stats`) and **Model** (`/model-settings`). Change the port with `webServerPort`, or set `webServerEnabled: false` to run without the web UI. If you bind the server beyond loopback, see [Web UI HTTP Basic Auth](#web-ui-http-basic-auth).

The timeline shows each memory and prompt once. If several capture prompts refer to one memory, its current prompt is paired with it when available on the page; earlier prompts remain visible as separate entries.

The **Model** view lists OpenCode's connected providers and models, lets you choose `opencodeProvider` / `opencodeModel`, and writes them back to the config file that supplied them (global or project). The running plugin reloads the config in place, so no restart is needed. Background tasks (auto-capture, profile learning) need an explicit model — `opencodeModel: "inherit"` only works with a live session.

### Backup & Sync

Use `memory({ mode: "backup", local: true })` for a JSON snapshot and `memory({ mode: "backup-history" })` to list revisions. Neither Git nor a web server is required for local backups. By default, only project and user memories are included. **Backups are plaintext**, including Git history and local safety snapshots, even with database encryption enabled.

Automatic backups are off by default. Configure [`backup` globally](docs/configuration.md#backup--sync-backup), then preview the first Git sync with `memory({ mode: "sync" })` or explicitly opt into automatic setup. See the [backup and restore guide](docs/backup.md) before enabling two-way sync or using **Replace**: both can delete local data.

## Usage Examples

```typescript
memory({ mode: "add", content: "Project uses microservices architecture" });
memory({ mode: "search", query: "architecture decisions" });
memory({ mode: "search", query: "architecture decisions", scope: "all-projects" });
memory({ mode: "profile" });
memory({ mode: "list", limit: 10 });
memory({ mode: "list-shards" });
memory({ mode: "migrate", fromPath: "/old/path/to/project" });
memory({ mode: "export", outputPath: "./memories.json" });
memory({ mode: "import", inputPath: "./memories.json" });
```

Access the web interface at `http://127.0.0.1:4747` for visual memory browsing and management.

**Network binding security:** Keep `webServerHost` on `127.0.0.1` unless you intentionally expose the UI. Binding to `0.0.0.0` (or any non-loopback host) requires `webServerApiToken`; all `/api/v2/*` requests must then send `Authorization: Bearer <token>` or `X-Opencode-Mem-Token`. Open the UI with `?apiToken=<token>` so the browser stores and sends it.

Dimension migrations generate every new embedding first, import them into a temporary indexed shard, verify the row count, and only then replace the original file. Failed migrations leave the source shard untouched.

## Configuration Essentials

Configure at `~/.config/opencode/opencode-mem.jsonc`:

**Windows:** `%USERPROFILE%\.config\opencode\opencode-mem.jsonc` (same `.config\opencode` directory as above — not AppData). Default storage resolves to `%USERPROFILE%\.opencode-mem\data` (the `~` form expands to your user home on Windows as well).

The plugin creates a short starter file on first startup. For advanced settings, see [`opencode-mem.example.jsonc`](opencode-mem.example.jsonc).

In v3, existing profile matching and retention overrides, `dreaming.relatedThreshold`,
`autoCaptureMaxRetries`, `autoCaptureMaxIterations` and `autoCaptureIterationTimeout`
still work. New configurations can omit these tuning parameters. The plugin does not
rewrite existing files.

Commonly tuned top-level options:

| Option                                                                | Default                         | What it does                                                                                                                        |
| --------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `storagePath`                                                         | `"~/.opencode-mem/data"`        | Where the memory databases live.                                                                                                    |
| `webServerEnabled` / `webServerPort` / `webServerHost`                | `true` / `4747` / `"127.0.0.1"` | Web UI server switch, port and bind address.                                                                                        |
| `autoCaptureEnabled`                                                  | `true`                          | Summarize idle sessions into memories (needs a provider, see [Auto-Capture AI Provider](#auto-capture-ai-provider)).                |
| `autoCaptureIdleDelayMs` / `autoCaptureIdleResetOnPrompt`             | `10000` / `false`               | Idle wait before that summary runs, and whether returning to the session drops a pending run.                                       |
| `similarityThreshold` / `maxMemories`                                 | `0.6` / `10`                    | Minimum similarity score and maximum number of results for memory search.                                                           |
| `injectProfile`                                                       | `true`                          | Inject the user profile (preferences, patterns, workflows) into the AI context.                                                     |
| `deduplicationEnabled` / `deduplicationSimilarityThreshold`           | `true` / `0.9`                  | Allow manual duplicate removal in the Web UI or API. Pinned memories are kept.                                                      |
| `autoCleanupEnabled` / `autoCleanupRetentionDays`                     | `true` / `30`                   | At most once a day, delete prompts older than, and memories not updated within, the retention window. Pinned memories are kept.     |
| `showAutoCaptureToasts` / `showUserProfileToasts` / `showErrorToasts` | `true`                          | Toasts for auto-capture, profile updates and errors.                                                                                |
| `autoUpdate`                                                          | `true`                          | Clear OpenCode's cached install for a newer same-major npm release (does not stop OpenCode from following `@latest` across majors). |

Profile context limits are set by `userProfileInjectPreferences` (default `5`), `userProfileInjectPatterns` (`5`), and `userProfileInjectWorkflows` (`3`). These control how many items are injected into the LLM conversation, not how many are displayed in the web UI.

### [Markdown vault backend (`memoryBackend`)](docs/configuration.md#markdown-vault-backend-memorybackend)

### [Backup & Sync (`backup`)](docs/configuration.md#backup--sync-backup)

### [Chat message capture and injection (`chatMessage`)](docs/configuration.md#chat-message-capture-and-injection-chatmessage)

### [Update-on-capture (optional)](docs/configuration.md#update-on-capture-optional)

### [Agent-managed skills](docs/configuration.md#agent-managed-skills)

### [Dreaming (optional memory consolidation)](docs/configuration.md#dreaming-optional-memory-consolidation)

### [Choosing / configuring embeddings](docs/configuration.md#choosing--configuring-embeddings)

### [Memory Scope](docs/configuration.md#memory-scope)

### [Web UI HTTP Basic Auth](docs/configuration.md#web-ui-http-basic-auth)

### [Sharing One Project Memory Across Nested Repos](docs/projects.md#sharing-one-project-memory-across-nested-repos)

### [Moving or Recovering Project Memories](docs/projects.md#moving-or-recovering-project-memories)

### [Auto-Capture AI Provider](docs/providers.md#auto-capture-ai-provider)

## Public Subpath Exports

The package root (`.`) is the only plugin entrypoint in 3.0 (`./v2` was removed).
In addition, `opencode-mem` exposes one stable subpath that other opencode plugins
can import directly. This avoids having to reverse-engineer container-tag
conventions when writing third-party tools that read or write into the same memory store.

### `opencode-mem/tags`

Canonical container-tag helpers. The same functions opencode-mem itself uses
to scope auto-captured memories.

```ts
import { getProjectTagInfo, getUserTagInfo, getTags } from "opencode-mem/tags";

// Canonical project tag derived from cwd (git remote URL if present, else
// the project root path). Format: `opencode_project_<sha16>`.
const projectTag = getProjectTagInfo(process.cwd()).tag;

// Canonical user tag derived from `git config user.email`.
// Format: `opencode_user_<sha16>`.
const userTag = getUserTagInfo().tag;

// Both at once.
const { user, project } = getTags(process.cwd());
```

Tags produced by these helpers match what auto-capture writes, so third-party
plugins that call `POST /api/v2/memories` will land in the same shards the rest
of the system already understands. Hand-rolled tags whose substring isn't
`_project_` or `_user_` end up in shadow shards that `/api/v2/stats` and
`/api/v2/memories` silently filter out — using these helpers avoids that pitfall.

## Development & Contribution

Build and test locally:

```bash
bun install
bun install --cwd web
bun run build
bun test
bun run check
```

`bun run check` runs `format:check`, `lint` and `typecheck`; `bun run format` rewrites formatting. Lint includes `bun run lint:tailwind`, which checks the Explorer and website for non-canonical Tailwind classes without opening files in an editor.

The [docs](https://opencode-mem.zhafron.my.id/docs/) are generated from this README, the guides under `docs/`, and the translations under `.github/i18n/`; the [landing page](https://opencode-mem.zhafron.my.id) lives in `github-site/src/`. Every README heading must be mapped to a docs page in `github-site/docs-map.json`, otherwise the site build fails. Build the site locally with `cd github-site && bun install && bun run build`.

This project is actively seeking contributions to become the definitive memory plugin for AI coding agents. Whether you are fixing bugs, adding features, improving documentation, or expanding embedding model support, your contributions are critical. The codebase is well-structured and ready for enhancement. Please open issues with the Issue or Feature request templates, and fill out the pull request template when you submit a PR — we review and merge contributions quickly.

**README translations:** `README.md` (English) is the source of truth. When you change its content, update the files under `.github/i18n/` (`README.de.md`, `README.zh.md`, `README.ar.md`, `README.tr.md`, `README.nl.md`, and `README.fr.md`) to match.

## License & Links

MIT License - see LICENSE file

- **Website**: https://opencode-mem.zhafron.my.id
- **Docs**: https://opencode-mem.zhafron.my.id/docs/
- **Repository**: https://github.com/tickernelz/opencode-mem
- **Issues**: https://github.com/tickernelz/opencode-mem/issues
- **npm**: https://www.npmjs.com/package/opencode-mem
- **OpenCode Platform**: https://opencode.ai

Inspired by [opencode-supermemory](https://github.com/supermemoryai/opencode-supermemory)
