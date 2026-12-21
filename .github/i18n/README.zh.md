# OpenCode Memory

[![npm version](https://img.shields.io/npm/v/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![npm downloads](https://img.shields.io/npm/dm/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![license](https://img.shields.io/npm/l/opencode-mem.svg)](https://www.npmjs.com/package/opencode-mem)
[![GitHub stars](https://img.shields.io/github/stars/tickernelz/opencode-mem.svg)](https://github.com/tickernelz/opencode-mem)
[![Website](https://img.shields.io/badge/website-opencode--mem.zhafron.my.id-blue)](https://opencode-mem.zhafron.my.id)
[![Docs](https://img.shields.io/badge/docs-opencode--mem.zhafron.my.id%2Fdocs-blue)](https://opencode-mem.zhafron.my.id/docs/)

![OpenCode Memory Banner](../pics/banner.png)

语言: [🇬🇧](../../README.md) | [🇩🇪](./README.de.md) | **🇨🇳** | [🇸🇦](./README.ar.md) | [🇹🇷](./README.tr.md) | [🇳🇱](./README.nl.md) | [🇫🇷](./README.fr.md)

面向 AI 编程代理的持久记忆系统，基于本地向量数据库技术，实现跨会话的长期上下文保留。

## 核心功能

- **本地数据库：** 内嵌 Turso 与原生向量搜索，存储于 `storagePath` 下。无需单独的向量数据库。
- **基于提示的智能记忆提取 (auto-capture)：** 当会话进入空闲状态时，后台 AI 请求会将技术工作转化为持久化项目记忆。
- **自动召回：** 相关记忆和用户画像会被注入到模型上下文中（`chatMessage`）。
- **自动用户画像学习：** 跨项目汇总你的偏好、模式和工作流程。
- **记忆整理：** 智能去重、可选的 update-on-capture，以及可选的 dreaming 整合，并配有可恢复的回收站。
- **多提供商 AI 支持：** 可使用 OpenCode 中配置的任意提供商（`opencodeProvider` / `opencodeModel`），或手动配置 API：OpenAI Chat Completions、OpenAI Responses、Anthropic、MiniMax。
- **嵌入：** 12+ 本地嵌入模型，在 CPU 上运行（无需 GPU），或使用任意 OpenAI 兼容的嵌入 API。
- **功能完整的 Web UI：** 统一的 memory–prompt timeline、用户画像、技能库、Markdown vault 和健康统计，并支持可选的 HTTP Basic Auth。
- **内置隐私保护：** `<private>` 标签、捕获前凭据脱敏，以及可选的静态加密。
- **可移植性：** 可选的 Markdown vault 后端，以及 `memory` 工具的 `export` / `import` / `migrate`，适用于移动或复制的项目。

## 前置要求

本插件使用嵌入式 Turso（`@tursodatabase/database`），配合 `F32_BLOB` 向量与通过 `vector_distance_cos` 的精确余弦搜索。无需单独的向量数据库或自定义 SQLite 构建。

**推荐运行时：**

- Bun
- 标准 OpenCode 插件环境
- 若使用默认本地嵌入模型，首次使用时需要联网，因为模型由 `@huggingface/transformers` 下载。
- 对于源码/开发安装，请在构建或测试前运行 `bun install`。已发布的插件包会通过 OpenCode 自动安装其运行时依赖。

**CI 已测试平台：** Linux、Windows，以及 Apple Silicon 上的 macOS 15 / macOS 26（`darwin/arm64`）。**不支持 Intel Mac（`darwin/x64`）** — `@tursodatabase/database` 与固定版本的 `onnxruntime-node` 发行版均不提供 x64 原生绑定。更旧的 macOS 版本并未被该矩阵排除；它们只是不在当前 GitHub 托管的 runner 集合内。

**说明：**

- 向量嵌入直接存储并在 Turso 中搜索；插入时以 `F32_BLOB` 向量存储，用于精确余弦排序。
- 向量搜索通过 `vector_distance_cos` 使用精确余弦距离（无 DiskANN / 近似索引）；在提供查询字符串时可选用关键词混合排序（`@tursodatabase/database` 不附带 FTS5）。
- 会话查找使用已索引的 `session_id` 列（在 schema v2 上从 `metadata.sessionID` 回填）。
- 自动捕获与用户画像学习需要能返回结构化/工具调用输出的 AI 提供商。即使未配置自动捕获提供商，记忆的搜索/添加/列表仍可正常工作。

### 硬件 / 资源预期

opencode-mem **不**需要 GPU。本地嵌入通过 `@huggingface/transformers` 与 ONNX 在 CPU 上运行（没有 MLX 后端）。不需要额外的 VRAM。

| 工作负载                                              | 典型额外资源                                                                                                                                                                                       |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本地嵌入**（默认 `Xenova/nomic-embed-text-v1`）     | 模型加载期间约 **0.5–2 GB RAM**，取决于所选 Hugging Face id。首次使用会下载模型；磁盘缓存在 `{storagePath}/.cache`（默认 `~/.opencode-mem/data/.cache`），每个模型通常为 **数百 MB 至约 1–2 GB**。 |
| **远程嵌入**（`embeddingApiUrl` + `embeddingApiKey`） | 本地 ML RAM 可忽略不计 — 仅有插件 + Turso 开销。                                                                                                                                                   |
| **数据库 / 插件**                                     | Turso 存储在 `storagePath` 下的磁盘上。体积随存储的记忆数量增长，与 GPU 内存无关。                                                                                                          |

上述平台限制仍适用（不支持 Intel Mac `darwin/x64`；请使用 Apple Silicon、Linux、Windows，或远程嵌入端点）。参见[选择 / 配置嵌入模型](#选择--配置嵌入模型)。

### 从旧版 SQLite 分片升级

旧版 libSQL/DiskANN 索引不再自动转换。请关闭所有 OpenCode 会话，备份 `storagePath`，然后使用相同路径运行一次 `opencode-mem@3.1.1`。确认记忆可用后再升级。新建或已迁移的 Turso 数据库无需此步骤。

完整 2.x→3.0 清单：[docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md)。

在 macOS 与 Linux 上，多个 OpenCode 会话可通过 Turso 的实验性 `multiprocess_wal` 共享同一 `storagePath`（每个进程必须使用相同模式 — 升级后请重启所有会话）。在 Windows 上引擎会拒绝该标志，因此同一时间只能有一个 OpenCode 会话拥有记忆数据库。

`tursoMultiprocessWal: false` 改为单所有者模式打开：其他进程会以 `database is locked` 失败，而不是共享存储。若非插件工具会触碰相同文件，这更安全——因为_正在写入_的外部 SQLite 进程会使 Turso 的 WAL 索引过期，随后本进程的下一次写入会静默丢失。`tursoAutoHeal`（默认 `true`）在因过期 WAL 索引导致打开失败时，会在验证主数据库副本后，将存储的 `-shm`/`-tshm` 索引旁路文件移到 `storagePath/recovery/<db>-<timestamp>/` 并重试一次。非空 `-wal` 永不移动，因此已提交但未检查点的事务得以保留；仅删除缺失或 0 字节的 `-wal`。并发会话通过 `storagePath/recovery/<db>.lock` 串行化修复。

若分片变得不兼容（例如更改 `embeddingDimensions` 之后），写入会被阻止，且原始数据库保持不变。请使用 Web UI 的重新嵌入迁移来构建并验证替换项，然后再交换到位。先前的分片仍可作为 `<shard>.db.pre-reembed-<pid>-<timestamp>.bak` 使用。手动维度迁移使用 `.turso-operation.lock`；在迁移完成前，其他插件进程会拒绝新的记忆写入。

## Schema 迁移

本地 Turso 分片与辅助数据库（`metadata.db`、`user-prompts.db`、`user-profiles.db`、`ai-sessions.db`）通过 `src/storage/turso/schema-migrations.ts` 中按序的 `PRAGMA user_version` 迁移进行升级。迁移是幂等的：启动插件时仅应用待处理的版本。

## 快速开始

对于 OpenCode v2，将包添加到原生 `plugins` 列表：

```jsonc
{
  "plugins": ["opencode-mem@3"],
}
```

OpenCode 也会自动加载该包的 `./tui` 配套组件，以便
自动捕获 / 画像 / 错误 toast 能在 TUI 中渲染（服务器插件
无法直接调用 `ui.toast`）。你无需在
`plugins` 中添加第二条条目。若你对远程 OpenCode 服务器运行仅 CLI 的 TUI，
请在该 CLI 的插件列表中注册 `opencode-mem/tui`（例如
`cli.json`），以便配套组件可以订阅 toast RPC 事件。

使用 `opencode-mem@3` 让 OpenCode 留在 3.x 线。优先于 `@latest`：OpenCode
自身会在启动时以及大约每 24 小时安装并热重载写作 `name@latest`（以及 semver
范围）的插件，包括跨主版本（`2.x` → `3.0`）。该主机路径**不读取**
`opencode-mem.jsonc` 中的 `autoUpdate`。要用 2.x 请写 `opencode-mem@2` 或
`opencode-mem@latest-2`。精确版本（例如 `opencode-mem@3.0.4`）则不会被
OpenCode 自动拉取。

另外，当插件装在 OpenCode 的 `@latest` / 范围包装下且 `autoUpdate: true`
（默认）时，插件会在有更新的**同主版本** npm 发布时清除该缓存并提示重启。
该开关不会把 `@latest` 钉在旧主版本上。精确包装如 `opencode-mem@3.0.4`
也不会被插件清除。DiskANN 用户请先使用 `opencode-mem@3.1.1`——见
[docs/MIGRATION-3.0.md](https://github.com/tickernelz/opencode-mem/blob/40ba2ff/docs/MIGRATION-3.0.md)。

### OpenCode v2 上的自动记忆上下文

v2 插件通过模型的系统上下文提供自动记忆上下文。
这些块不会添加到已编写的用户提示中，也不会存储在聊天记录中。
自动记忆上下文会在每次已编写的用户轮次刷新，使召回与当前提示对齐（`recall: "relevant"` / `"both"`，issue #460）。

在主机或插件重启后，已恢复的会话会在其
下一次模型请求时从当前记忆存储重建上下文，即使没有新的用户提示到达。
重建的上下文可能因记忆与画像的演变而与原先不同。
恢复不会捕获合成用户提示，也不会在 OpenCode 插件存储中存储
记忆文本的第二份副本。压缩会使缓存的自动
上下文失效；现有的压缩记忆恢复也会继续运行。

### 使用本地检出

要从本地源码检出而非 npm 发布版运行插件，请在检出目录中执行 `bun install && bun run build`，然后将 `plugins` 列表指向该检出目录：

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-mem"],
}
```

请指向包根目录，而非 `dist/` 或单个文件。OpenCode 通过回退到 `<directory>/index` 解析目录插件（当前版本上，OpenCode 对路径规格不会读取 `package.json` 的 `exports`/`main`），因此本仓库提供一个精简的根目录 `index.js`，从 `dist/plugin.js` 重新导出已构建的 v2 入口点，以及一个根目录 `tui.js`，重新导出 `dist/tui.js` 供 TUI 配套使用。指向文件的路径会被拒绝（`configured plugin path must be a directory`），没有根目录 `index.js` 的目录会被静默跳过。

### 可选的静态数据库加密

在 `~/.config/opencode/opencode-mem.jsonc` 中为本地 Turso 分片启用 AES-256-GCM 加密：

```jsonc
{
  "databaseEncryptionEnabled": true,
}
```

首次启动时，插件会创建 `~/.config/opencode/opencode-mem-db.key`（32 字节十六进制密钥，`chmod 600`）并迁移现有明文分片。若你自行管理密钥，可用 `"databaseEncryptionKey": "env://OPENCODE_MEM_DB_KEY"` 或 `"file://~/path/to.key"` 覆盖。丢失密钥意味着无法打开已加密的数据库。`databaseEncryptionCipher` 用于选择加密算法：`aes256gcm`（默认）、`aes128gcm`、`aegis256`、`aegis256x2`、`aegis128l`、`aegis128x2` 或 `aegis128x4`。

**Windows：** 使用 `%USERPROFILE%\.config\opencode\opencode.json`（例如 `C:\Users\<you>\.config\opencode\opencode.json`）。本插件**不会**从 `%APPDATA%` 或 `%LOCALAPPDATA%` 读取其 OpenCode 插件条目 — 请将文件放在用户配置文件下的 `.config\opencode`，然后重启 OpenCode。若插件未出现，请确认该路径并再次重启。

插件会在下次启动时自动下载。

## 日常使用方式

你**不必**要求 OpenCode“记住”某些内容才能让插件工作。在默认设置下，记忆会随着你的工作逐步积累。

### 典型日常流程

1. 启用插件（参见[快速开始](#快速开始)）并重启 OpenCode。
2. 为自动捕获配置 AI 提供商 — 推荐：`opencodeProvider` + `opencodeModel`（或 `"opencodeModel": "inherit"`）。详情见[自动捕获 AI 提供商](#自动捕获-ai-提供商)。
3. 在 OpenCode 中正常工作。当会话空闲时，自动捕获会提取值得记住的技术上下文并存储。
4. 在后续会话中，相关记忆会被注入上下文（参见 `chatMessage` / 压缩设置）。可在 `http://127.0.0.1:4747` 的 Web UI 中浏览或编辑它们。
5. 当你希望立即存储或检索某些内容时，使用 `memory` 工具（参见[使用示例](#使用示例)）。

### 自动与手动记忆

| 方式                                             | 何时运行                 | 你需要做什么                                                                                       |
| ------------------------------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------- |
| **自动捕获**（`autoCaptureEnabled: true`，默认） | 会话空闲后的对话轮次之后 | 无需操作 — 提取是自动的                                                                            |
| **手动** `memory` 工具 / 命令                    | 按需                     | `add`、`search`、`list`、`profile`、`forget`、`list-shards`、`migrate`、`export`、`import`、`help` |

即使自动捕获未配置提供商，手动搜索/添加/列表仍可工作。自动捕获与用户画像学习需要能返回结构化/工具调用输出的提供商。

### 记忆 vs AGENTS.md vs Skills

| 存入**记忆**                                  | 存入 **AGENTS.md** / 静态文档        | 存为 **Skills**（Web UI / `skills.db`）       |
| --------------------------------------------- | ------------------------------------ | --------------------------------------------- |
| 项目特定决策、缺陷模式、“我们试过 X 但失败了” | 很少变化的稳定规则与工作流           | 代理按需加载的可复用流程                      |
| 跨会话发现的用户偏好                          | 始终生效的编码约定与流程             | 通过同一存储共享、可由团队编辑的 skill 包     |
| 应跟随你跨聊天的事实                          | 无论检索如何、每个代理都应看到的指令 | OpenCode 原生 `skill` 工具（V2 插件桥接）     |

经验法则：持久的始终生效项目指令 → `AGENTS.md`；不断增长的工作上下文 → 记忆；可复用的按需流程 → **Skills**。

#### Shared Skills（V2）

- 在 Web 资源管理器中创建/编辑 skills（**Skills** 选项卡，路径 `/skill-library`）。
- 保存在插件存储路径下的 `skills.db`（不是记忆向量）。
- 在 OpenCode **V2** 上，插件通过 `ctx.skill.transform` 注册已启用的 skills，以便代理用原生 `skill` 工具加载。
- 供其他 OpenCode 实例使用的可选 HTTP 目录：`"skills": ["http://127.0.0.1:4747/skills/"]`（提供 `/skills/index.json` 与 `/skills/<id>/<id>.md` — 与 UI 路径分开）。
- REST：`GET/POST /api/v2/skills`，`GET/PUT/DELETE /api/v2/skills/:id`。

### 健康统计

Web UI 的 **Stats** 选项卡（`/stats`）一眼展示记忆系统健康状况：按范围合计、带过期/缺失分片警告与同标签重复代理的每分片记忆计数、当前用户画像版本，以及从 `~/.opencode-mem/` 中插件结构化日志解析出的 14 天活动序列（捕获、跳过的捕获、画像/压缩注入，以及按消息分桶的错误）。只读 — `GET /api/v2/stats` — 若某数据库不可用则按区块降级，以便在事故期间仍能继续报告。

### 基于提示的智能记忆提取

功能列表中的这一说法即**自动捕获**：对话结束后，后台 AI 请求会总结技术工作并将其保存为记忆。你无需特殊提示。设置了 `opencodeProvider` / `opencodeModel` 时使用它们，否则回退到手动的 `memoryProvider`。

**摘要的调度。** 自动捕获会对会话的执行结束事件做防抖：摘要在最后一轮之后 `autoCaptureIdleDelayMs` 才运行（默认 `10000`，限定在 `0..3600000`）。当摘要模型就是你交互使用的那个模型、后台捕获总排在它后面时，调大这个值 — 例如 `1200000`（20 分钟）。启用 `autoCaptureIdleResetOnPrompt: true`（需显式开启）后，若你在该会话中发送新的提示词，待处理的摘要会被丢弃而不是照常运行：你在工作时摘要并不紧急，下一段空闲期会重新计时。不会遗漏任何内容 — 提示词仍保持待处理状态，下一次捕获（或重启后的启动恢复扫描）会涵盖它们。删除会话仍会立即捕获，插件关闭时会清除待处理的计时器。

### 用户画像

**用户画像**是一份独立的、跨项目的关于你工作方式的摘要（偏好、习惯）。它按间隔更新（`userProfileAnalysisInterval`，默认每分析 10 条提示），显示在 Web UI 的画像视图中，并可通过 `memory({ mode: "profile" })` 读取。正常使用时你无需手动填充 — 当提供商就绪时，画像学习会填充它。输出语言遵循 `autoCaptureLanguage`（默认 `"auto"`，镜像你提示的语言），与自动捕获记忆使用相同设置。

**“No profile found. Keep chatting to build your profile.”** 是预期的空状态，而非崩溃。画像学习需要：

1. 自动捕获正在运行且提供商可达（`opencodeProvider` + `opencodeModel`，或带有 `memoryModel` + `memoryApiUrl` 的完整手动回退）。
2. 自上次分析以来有足够的会话提示 — 至少 `userProfileAnalysisInterval`（默认 **10**）。
3. 该提供商支持结构化/工具调用输出（与自动捕获相同要求）。

若你已聊了一段时间仍看到该消息，请检查日志中自动捕获是否真正在触发，以及已配置的提供商是否成功（当提供商出错时，失败的画像分析不再隐藏在通用空状态之后）。

### Web UI

打开 `http://127.0.0.1:4747` 以浏览 memory–prompt timeline、检查捕获内容并管理用户画像。该 UI 包含五个视图：**Project memories**（`/project-memories`）、**User profile**（`/user-profile`）、**Skill library**（`/skill-library`）、**Markdown vault**（`/markdown-vault`）和 **Stats**（`/stats`）。可通过 `webServerPort` 更改端口，或设置 `webServerEnabled: false` 以在不启用 Web UI 的情况下运行。若将服务器绑定到回环以外，参见 [Web UI HTTP Basic Auth](#web-ui-http-basic-auth)。

## 使用示例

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

在 `http://127.0.0.1:4747` 访问 Web 界面，进行可视化的记忆浏览与管理。

**网络绑定安全：** 除非你有意暴露 UI，否则请将 `webServerHost` 保持在 `127.0.0.1`。绑定到 `0.0.0.0`（或任何非回环主机）需要 `webServerApiToken`；所有 `/api/*` 请求随后必须发送 `Authorization: Bearer <token>` 或 `X-Opencode-Mem-Token`。使用 `?apiToken=<token>` 打开 UI，以便浏览器存储并发送它。

维度迁移会先生成每个新嵌入，将它们导入临时索引分片，验证行数，然后才替换原始文件。失败的迁移会保持源分片不变。

## 配置要点

在 `~/.config/opencode/opencode-mem.jsonc` 配置：

**Windows：** `%USERPROFILE%\.config\opencode\opencode-mem.jsonc`（与上述相同的 `.config\opencode` 目录 — 不是 AppData）。默认存储解析为 `%USERPROFILE%\.opencode-mem\data`（`~` 形式在 Windows 上也会展开为你的用户主目录）。

插件首次启动时会创建精简配置文件。更多选项参见 [`opencode-mem.example.jsonc`](../../opencode-mem.example.jsonc)。

常用的顶层选项：

| 选项                                                                  | 默认值                          | 作用                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `storagePath`                                                         | `"~/.opencode-mem/data"`        | 记忆数据库的存放位置。                                                                                 |
| `webServerEnabled` / `webServerPort` / `webServerHost`                | `true` / `4747` / `"127.0.0.1"` | Web UI 服务器开关、端口与绑定地址。                                                                    |
| `autoCaptureEnabled`                                                  | `true`                          | 将空闲会话总结为记忆（需要配置提供方，参见 [Auto-Capture AI Provider](#自动捕获-ai-提供商)）。 |
| `autoCaptureIdleDelayMs` / `autoCaptureIdleResetOnPrompt`             | `10000` / `false`               | 该摘要运行前的空闲等待时长，以及回到会话时是否丢弃待处理的运行。 |
| `similarityThreshold` / `maxMemories`                                 | `0.6` / `10`                    | 记忆搜索的最低相似度分数与最大结果数量。                                                               |
| `injectProfile`                                                       | `true`                          | 将用户画像（偏好、模式、工作流）注入 AI 上下文。                                                       |
| `deduplicationEnabled` / `deduplicationSimilarityThreshold`           | `true` / `0.9`                  | 检测并移除重复记忆。                                                                                   |
| `autoCleanupEnabled` / `autoCleanupRetentionDays`                     | `true` / `30`                   | 每天最多一次，删除早于保留期的提示词，以及在保留期内未更新的记忆。已置顶的记忆会被保留。                                       |
| `showAutoCaptureToasts` / `showUserProfileToasts` / `showErrorToasts` | `true`                          | auto-capture、画像更新与错误的提示通知。                                                               |
| `autoUpdate`                                                          | `true`                          | 同主版本更新时清除 OpenCode 缓存安装（不会阻止主机跟随 `@latest` 跨主版本）。                                          |

### [Markdown vault 后端（`memoryBackend`）](../../docs/zh/configuration.md#markdown-vault-后端memorybackend)

### [聊天消息捕获与注入（`chatMessage`）](../../docs/zh/configuration.md#聊天消息捕获与注入chatmessage)

### [Update-on-capture（可选）](../../docs/zh/configuration.md#update-on-capture可选)

### [Dreaming（可选记忆整合）](../../docs/zh/configuration.md#dreaming可选记忆整合)

### [选择 / 配置嵌入模型](../../docs/zh/configuration.md#选择--配置嵌入模型)

### [记忆范围](../../docs/zh/configuration.md#记忆范围)

### [Web UI HTTP Basic Auth](../../docs/zh/configuration.md#web-ui-http-basic-auth)

### [在嵌套仓库间共享同一项目记忆](../../docs/zh/projects.md#在嵌套仓库间共享同一项目记忆)

### [迁移或恢复项目记忆](../../docs/zh/projects.md#迁移或恢复项目记忆)

### [自动捕获 AI 提供商](../../docs/zh/providers.md#自动捕获-ai-提供商)

## 公共子路径导出

除了主插件入口外，`opencode-mem` 还暴露一个稳定的子路径，
其他 opencode 插件可直接导入。这避免了在编写读写同一记忆存储的第三方工具时，
不得不逆向工程容器标签约定。

### `opencode-mem/tags`

规范的容器标签辅助函数。与 opencode-mem 自身用于
限定自动捕获记忆范围的相同函数。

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

这些辅助函数产生的标签与自动捕获写入的匹配，因此调用 `POST /api/v2/memories` 的第三方
插件会落入系统其余部分已理解的同一分片。手工制作的标签若子串不是
`_project_` 或 `_user_`，会落入 `/api/v2/stats` 与
`/api/v2/memories` 静默过滤掉的影子分片 — 使用这些辅助函数可避免该陷阱。

## 开发与贡献

本地构建与测试：

```bash
bun install
bun run build
bun test
bun run check
```

`bun run check` 会运行 `format:check`、`lint` 和 `typecheck`；`bun run format` 会重写格式。

[文档](https://opencode-mem.zhafron.my.id/docs/)由本 README、`docs/` 下的指南和 `.github/i18n/` 下的翻译生成；[首页](https://opencode-mem.zhafron.my.id)位于 `github-site/src/`。每个 README 标题都必须在 `github-site/docs-map.json` 中映射到一个文档页面，否则站点构建会失败。可使用 `cd github-site && bun install && bun run build` 在本地构建站点。

本项目积极寻求贡献，以成为 AI 编程代理的权威记忆插件。无论你是修复缺陷、添加功能、改进文档，还是扩展嵌入模型支持，你的贡献都至关重要。代码库结构良好，已准备好增强。请使用 Issue 或 Feature request 模板提出问题，并在提交 PR 时填写 pull request 模板 — 我们会快速审查并合并贡献。

**README 翻译：** `README.md`（英文）为唯一权威来源。更改其内容时，请同步更新 `.github/i18n/` 下的文件（`README.de.md`、`README.zh.md`、`README.ar.md`、`README.tr.md`、`README.nl.md` 和 `README.fr.md`）。

## 许可证与链接

MIT License - 参见 LICENSE 文件

- **网站**：https://opencode-mem.zhafron.my.id
- **文档**：https://opencode-mem.zhafron.my.id/docs/
- **仓库**：https://github.com/tickernelz/opencode-mem
- **Issues**：https://github.com/tickernelz/opencode-mem/issues
- **npm**：https://www.npmjs.com/package/opencode-mem
- **OpenCode 平台**：https://opencode.ai

灵感来自 [opencode-supermemory](https://github.com/supermemoryai/opencode-supermemory)
