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

- **本地数据库：** 内嵌 Turso/libSQL 与原生向量搜索，存储于 `storagePath` 下。无需单独的向量数据库。
- **基于提示的智能记忆提取 (auto-capture)：** 当会话进入空闲状态时，后台 AI 请求会将技术工作转化为持久化项目记忆。
- **自动召回：** 相关记忆和用户画像会被注入到模型上下文中（`chatMessage`）。
- **自动用户画像学习：** 跨项目汇总你的偏好、模式和工作流程。
- **记忆整理：** 智能去重、可选的 update-on-capture，以及可选的 dreaming 整合，并配有可恢复的回收站。
- **多提供商 AI 支持：** 可使用 OpenCode 中配置的任意提供商（`opencodeProvider` / `opencodeModel`），或手动配置 API：OpenAI Chat Completions、OpenAI Responses、Anthropic、MiniMax、OrcaRouter、Atlas Cloud、Cheaper Inference、API Route、Runcrate、CloudGPU。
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
| **数据库 / 插件**                                     | Turso/libSQL 存储在 `storagePath` 下的磁盘上。体积随存储的记忆数量增长，与 GPU 内存无关。                                                                                                          |

上述平台限制仍适用（不支持 Intel Mac `darwin/x64`；请使用 Apple Silicon、Linux、Windows，或远程嵌入端点）。参见[选择 / 配置嵌入模型](#选择--配置嵌入模型)。

### 从旧版 SQLite 分片升级

**opencode-mem 3.0 不会迁移或检测旧版 libSQL/DiskANN 存储。** 升级到 3.x 之前，请先用**最新 2.x** 对现有 `storagePath` 启动一次，以便在那里完成引擎转换与分片迁移。全新的 3.x 存储以及已迁移的 Turso 存储无需升级步骤；启动时仅恢复中断的重新嵌入交换、加密迁移与分片路径交换。

完整 2.x→3.0 清单：[docs/MIGRATION-3.0.md](../../docs/MIGRATION-3.0.md)。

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
也不会被插件清除。旧存储会在首次 3.0.1+ 启动时迁移——见
[docs/MIGRATION-3.0.md](docs/MIGRATION-3.0.md)。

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

插件在首次启动时会在此路径创建完整的注释模板。有关每项设置与注释，参见 [`opencode-mem.example.jsonc`](../../opencode-mem.example.jsonc)。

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

### Markdown vault 后端（`memoryBackend`）

默认情况下，记忆仅存放在 `storagePath` 下的 Turso 中。也可选将**通用 Markdown 文件夹**设为事实来源（兼容 Obsidian/Raneto 的纯 `.md` 文件 — 并非 Obsidian 专用集成）：

```jsonc
{
  "memoryBackend": "markdown",
  "markdownPath": "~/Documents/LLM-Wiki",
}
```

| 键              | 默认         | 作用                                                                                                                       |
| --------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `memoryBackend` | `"database"` | `"database"` 将内容保存在 Turso。`"markdown"` 将 `markdownPath` 下所有 `.md` 文件作为事实来源。                            |
| `markdownPath`  | —            | `memoryBackend` 为 `"markdown"` 时必填。vault 文件夹的绝对路径或 `~/…`。没有单独的记忆子文件夹 — 该路径_就是_存储本身。 |

启用 Markdown 模式时：

- 插件创建的记忆以 `{id}.md` 写入，含 YAML frontmatter + 正文。
- 文件夹中已有笔记（任意 Markdown 页面风格）会被导入/索引；Turso 仅作为可重建的语义搜索索引。
- 监视文件新增/编辑/删除并重新索引；Web UI 仅在此模式下显示 **Markdown** 侧边栏页（状态、文件列表、重新索引）。
- 切换到 Markdown 会从文件夹重建索引。只有在对可读取、非空的 vault 完成完整扫描后，才会删除没有对应文件的纯数据库记录。如需保留旧数据库记忆，请先用 `memory export` 导出。
- 如果 vault 缺失、不可读取、仅完成部分扫描或处理，或不包含任何 Markdown 文件，对账会跳过删除并发出警告，保留已有的索引记忆。恢复或修复 vault 后，请重新索引。如果确实要移除最后一个文件对应的索引记忆，请通过工具或 Web UI 明确删除该记忆。
- 对于正常且非空的 vault，对应文件已不存在的索引记忆仍会被永久删除。请先导出或备份：这些保护措施不能替代备份，也无法识别看似正常且非空、实则尚未完成同步的 vault。

### 聊天消息捕获与注入（`chatMessage`）

这些设置位于 `~/.config/opencode/opencode-mem.jsonc` 中的 `chatMessage` 键下：

| 选项                                                   | 默认值           | 作用                                                                                                                                                                                            |
| ------------------------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                              | `true`           | 捕获已编写的用户提示并注入记忆上下文。                                                                                                                                                          |
| `recall`                                               | `"relevant"`     | 注入记忆的选择方式：`"relevant"` 在每轮嵌入用户消息并执行向量搜索；`"both"` 优先相关再用 Newest-N 填充。旧的 `"recent"` 映射为 `"relevant"`。上下文总是在每次已编写轮次刷新（issue #460）。 |
| `recallScope`                                          | `"default"`      | 自动召回的范围：`"default"` 遵循 `memory.defaultScope`，也可强制使用 `"project"` / `"all-projects"`。搜索所有项目时，来自当前项目的结果会获得少量相似度加成。                                    |
| `similarityThreshold`                                  | （顶层）         | 可选的注入专用下限；否则使用顶层的 `similarityThreshold`。                                                                                                                                      |
| `maxMemories` / `excludeCurrentSession` / `maxAgeDays` | `3` / `true` / — | 注入上下文保留多少条记忆、是否排除当前会话中捕获的记忆，以及可选的天数年龄截止。                                                                                                                |
| `filterInjectedPrompts`                                | `true`           | 跳过由主机或其他 OpenCode 插件注入的提示文本（系统提醒、编排指令、后台任务通知），以免将其当作用户亲自输入而存储。                                                                              |
| `injectionMarkers`                                     | 内置             | 识别注入块的额外标记；添加到内置列表，永不替换它。                                                                                                                                              |
| `captureChildSessions`                                 | `false`          | 捕获编排器子会话的提示（带有 `parentID` 的会话，例如 OpenCode 任务/子代理子会话）。其“用户”消息由父代理写入，而非你本人，因此默认不会存储、自动捕获、用于画像学习，也不会获得注入的记忆上下文。 |

会话和时间范围的排除条件会在应用记忆注入数量上限之前生效，因此被排除的记忆
不会占用原本可供符合条件的记忆使用的名额。将 `chatMessage.maxMemories` 设为 `0`
会禁用项目记忆注入，但启用用户画像后仍可注入用户画像。

注入的记忆标签会标明 `selection="recent"` 或 `selection="semantic"`。
最近选择（包括回退以及 `both` 中的最近填充）不带数值分数。语义选择在可用时会携带有限的 `retrieval_score`；
这是一个排序信号，可能包含当前项目加成，并非相关性或事实正确性的概率。缺失或无效的分数会被省略。
这取代了以前的 `relevance="...%"` 提示属性，但不改变记忆的选择、排序、内容或来源。压缩保留其现有格式。

当语义召回失败时（例如嵌入不可用），`relevant` 和 `both` 会回退到现有的最近列表，
并沿用相同的范围、数量、会话和时间限制。搜索成功但没有符合条件的匹配时，`relevant` 保持为空；
`both` 仍照常用最近记忆填充。部分分片警告不会触发失败回退。如果最近列表回退也失败，召回保持为空且不致命。
缺失查询时的回退以及每轮刷新行为保持不变。

### Update-on-capture（可选）

可选路径，用于在事实变化时保持记忆最新。当 `updateOnCaptureEnabled: true` 时，自动捕获会嵌入新摘要，搜索高于 `updateOnCaptureSimilarityThreshold`（默认 `0.75`）的相似记忆，并由捕获模型选择 `add`、`update`（原地改写）或 `supersede`（保存新条目并将旧条目软删除到回收站）。已固定（pinned）的记忆会被跳过。默认关闭，以便现有安装保持仅新增行为。

```jsonc
"updateOnCaptureEnabled": true,
"updateOnCaptureSimilarityThreshold": 0.75,
"updateOnCaptureMaxCandidates": 5,
```

提示：对 `Xenova/nomic-embed-text-v1`，启用 `embeddingUseTaskPrefixes: true`（并可视情况降低召回 `similarityThreshold`）通常能改善较长记忆的匹配质量。3.0 默认 `true`；升级后请重新嵌入，或设置 `embeddingUseTaskPrefixes: false`。

### Dreaming（可选记忆整合）

可选后台流程，通过 `dreaming.relatedThreshold`（默认 `0.75`，独立于 `deduplicationSimilarityThreshold`）查找**相关**记忆，并由配置的 `opencodeProvider` / `opencodeModel` 执行 `merge` / `update` / `supersede` / `keep` / `flag`（矛盾标记），将过时条目软删除到可恢复回收站。已固定记忆不会被改动。设置 `dreaming.crossProject: true`（或 `memory.defaultScope: "all-projects"`）可跨项目标签分组；用户范围保持分离。在 `opencode-mem.jsonc` 的 `dreaming` 下配置（`enabled` 默认 `true`）。Web UI 提供 **Trash** 与 **Dream**。软删除行在常规清理时于 `dreaming.trashRetentionDays` 后硬清除。

### 选择 / 配置嵌入模型

嵌入为记忆与用户画像提供相似性搜索能力。在同一文件中配置（`~/.config/opencode/opencode-mem.jsonc`）。**没有 MLX 后端** — 本地嵌入使用带 ONNX 的 `@huggingface/transformers`，而非 Apple MLX。

**本地（默认）：** 仅设置 `embeddingModel`。首次使用时模型从 Hugging Face 下载并缓存在 `{storagePath}/.cache`（默认 `~/.opencode-mem/data/.cache`）下。模型权重会在空闲 `embeddingIdleTimeoutMs`（默认 10 分钟）后释放；下一次记忆操作会从本地缓存重新预热（约一秒，而非重新下载）。将 `embeddingIdleTimeoutMs` 设为 `0` 可使其在进程生命周期内保持加载。

**远程（OpenAI 兼容）：** 同时设置 `embeddingApiUrl` 与 `embeddingApiKey`。插件随后使用 Bearer 令牌调用 `{embeddingApiUrl}/embeddings`。`embeddingApiKey` 接受与 `memoryApiKey` 相同的密钥格式（`literal`、`env://…`、`file://…`）。

**Docker / 仅远程（#525）：** `@huggingface/transformers` 与 `onnxruntime-node` 为 `optionalDependencies`（默认仍会安装）。仅改配置不会缩小 `node_modules` — 安装后删除 `node_modules/@huggingface/transformers`、`onnxruntime-node` 与 `onnxruntime-web`（约 740 MB）。不要单独使用 `install --omit=optional`（也会去掉 Turso 平台绑定）。

| 键                         | 作用                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `embeddingModel`           | Hugging Face id（本地）或 API 模型名（远程）。默认：`Xenova/nomic-embed-text-v1`                            |
| `embeddingDimensions`      | 可选覆盖；通常可省略 — 维度从内置映射查找                                                                   |
| `embeddingPooling`         | 本地池化：`"mean"`（默认）、`"cls"` 或 `"last_token"`。未设置 → 小型已知模型预设或 `"mean"`                 |
| `embeddingQueryPrefix`     | 查询任务嵌入的前缀。未设置 → 模型预设，或在 `embeddingUseTaskPrefixes` 为 true 时使用 Nomic。显式 `""` 禁用 |
| `embeddingDocumentPrefix`  | 文档任务嵌入的前缀（与 `embeddingQueryPrefix` 相同的解析规则）                                              |
| `embeddingUseTaskPrefixes` | 当自定义/预设前缀未设置时，可选启用 Nomic 的 `search_query:` / `search_document:` 前缀。默认 `true`        |
| `embeddingDtype`           | 可选的本地 ONNX dtype 覆盖（例如 `"q8"`、`"fp32"`）。设置后会传给 transformers.js 的 `pipeline({ dtype })`  |
| `embeddingIdleTimeoutMs`   | 空闲达到该毫秒数后释放本地模型。默认 `600000`（10 分钟）。`0` 在进程生命周期内保持加载          |
| `embeddingApiUrl`          | OpenAI 兼容嵌入 API 的基础 URL（末尾路径不超过 `/v1`）                                                      |
| `embeddingApiKey`          | 该端点的 API 密钥（需与 `embeddingApiUrl` 一起设置）                                                        |

推荐的本地模型：

| 模型                                 | 维度 | 说明                                 |
| ------------------------------------ | ---- | ------------------------------------ |
| `Xenova/nomic-embed-text-v1`         | 768  | 默认；多语言，8192 上下文；mean 池化 |
| `Xenova/jina-embeddings-v2-base-en`  | 768  | 仅英语，8192 上下文                  |
| `Xenova/jina-embeddings-v2-small-en` | 512  | 更快，8192 上下文                    |
| `Xenova/all-MiniLM-L6-v2`            | 384  | 非常快，512 上下文                   |
| `Xenova/all-mpnet-base-v2`           | 768  | 质量较好，512 上下文                 |
| `Xenova/bge-m3`                      | 1024 | 多语言；自动 CLS 池化                |
| `intfloat/multilingual-e5-large`     | 1024 | 自动 `query:` / `passage:` 前缀      |

示例 — 远程 OpenAI 嵌入：

```jsonc
{
  "embeddingApiUrl": "https://api.openai.com/v1",
  "embeddingApiKey": "env://OPENAI_API_KEY",
  "embeddingModel": "text-embedding-3-small",
}
```

示例 — 本地 bge-m3（池化通过预设默认为 CLS；如需可覆盖）：

```jsonc
{
  "embeddingModel": "Xenova/bge-m3",
  // "embeddingPooling": "cls",
  // "embeddingDtype": "q8",
}
```

更改 `embeddingModel`、维度、池化或任务前缀可能需要对已存储的记忆重新嵌入，以使存储与查询向量保持对齐。建议为给定数据目录选定一次模型（以及池化/前缀设置）并坚持使用。同一权重的已知 Hugging Face 镜像（例如旧元数据 `baai/bge-m3` 与配置 `Xenova/bge-m3`）视为同一向量空间，不会强制重新嵌入。

**不支持 — Intel Mac（`darwin/x64`）：** 本地持久化需要 `@tursodatabase/database`，其不发布 Intel Mac 原生绑定。固定版本的 `onnxruntime-node` 发行版（`1.24.1+`，包括固定的 `1.31.1`）也缺少 darwin/x64。请使用 Apple Silicon Mac、Linux 或 Windows，或通过 `embeddingApiUrl` + `embeddingApiKey` 使用远程端点（见上方示例）。在受支持平台上，`opencode-mem` 固定 `onnxruntime-node@1.31.1`（来自 `1.24.1` / #225 的 Ort::Env 拆卸修复），并通过 CJS 解析 shim 加载 transformers，以便 OpenCode 嵌套安装保留该绑定。在安装该 shim 之前，transformers 会解析为绝对路径，以免 OpenCode 的 Bun `--compile` 主机因 `Cannot find module '@huggingface/transformers' from ''` 而失败。升级后，请清除 OpenCode 的嵌套插件缓存（`~/.cache/opencode/packages/opencode-mem@*`）并重新安装。

### 记忆范围

- `scope: "project"`：仅查询当前项目。这是默认值。
- `scope: "all-projects"`：跨所有项目分片查询 `search` / `list`。
- `memory.defaultScope` 在未提供显式范围时设置默认查询范围。

### Web UI HTTP Basic Auth

当 `webServerHost` 设置为回环以外的任何值（例如 `0.0.0.0`）时，网络上的任何人都可以访问 Web UI。为避免记忆暴露在局域网中，请通过用于其他一切的同一配置文件，用 HTTP Basic Auth 保护 Web 服务器：

```jsonc
{
  "webServerHost": "0.0.0.0", // optional: reach the UI from the LAN
  "webServerAuthPassword": "pick-a-strong-one",
  "webServerAuthUsername": "admin", // optional, defaults to the current OS user
}
```

| 字段                    | 默认值             | 效果                                                                            |
| ----------------------- | ------------------ | ------------------------------------------------------------------------------- |
| `webServerAuthPassword` | _(空)_             | 设置后，服务器会在每个请求上要求 HTTP Basic Auth 凭据。留空以保持默认开放行为。 |
| `webServerAuthUsername` | OS 用户（`$USER`） | Basic Auth 质询所需的用户名。                                                   |

`webServerAuthPassword` 接受与 `memoryApiKey` 相同的密钥格式：

- 字面字符串（简单，适合个人机器），
- `env://SOME_ENV_VAR` 在启动时从环境拉取值，
- `file:///path/to/secret` 从文件读取（推荐 `chmod 600` — 若文件全局可读，插件会发出警告）。

浏览器会弹出其原生 Basic Auth 对话框，并在当前会话中记住凭据；关闭所有浏览器窗口会丢弃它们，因此重新打开浏览器需要再次登录。凭据以恒定时间比较进行比对，未认证的 401 响应带有 `Cache-Control: no-store`，因此中间缓存不会重放它。启用认证后 CORS 也会放宽，以便同一局域网上的其他工具在认证后可以访问 API。

### 在嵌套仓库间共享同一项目记忆

默认情况下，项目由其包围的 git 仓库标识，因此每个
物理 git 仓库都有自己独立的记忆存储。这对
多仓库工作区是错误的 — 由 Google [`repo`](https://gerrit.googlesource.com/git-repo/+/HEAD/Docs/manual-repo.md)
管理的树、单体仓库，或任何多个嵌套 git 仓库属于同一
逻辑项目的布局 — 因为每个子仓库都会被隔离。

在工作区根目录放置一个空的 **`.opencode-mem-project`** 标记文件：

```
my-workspace/
├── .opencode-mem-project   ← workspace root
├── kernel/                 (own git repo)
├── userspace/              (own git repo)
└── tools/                  (own git repo)
```

然后，在标记下方任意位置启动的每个会话都会解析到该
根目录并共享一个记忆存储，无论工作目录位于哪个子仓库：

```sh
touch ~/my-workspace/.opencode-mem-project
```

标记通过从每条代码路径已经传入的工作目录向上遍历来查找
（插件的工作目录、Web API 的
`process.cwd()`），因此身份是**目录驱动且与进程无关**的。
它不依赖环境变量或全局配置值，在这里这些会
不可靠：opencode-mem 跨多个共享单个 Web 服务器的
opencode 进程运行，而这些进程中只有一部分携带给定
环境变量。有了标记，项目根始终从会话实际
运行的位置派生。

标记优先于 git 检测。存在时，
子仓库自己的 git remote 会被有意忽略（它只会描述一个
嵌套仓库）。没有标记时，行为不变（基于 git 的
身份）。

### 迁移或恢复项目记忆

opencode-mem 按项目身份的哈希为项目分片建立键。移动
仓库（操作系统迁移、路径重组、从 Windows 挂载切换到
原生路径）因此可能使旧分片在
`~/.opencode-mem/data/projects/` 下成为孤立，同时为新路径创建新的空分片。

这些是带有 JSON 参数的 OpenCode `memory` 工具调用，而非在
终端中运行的命令。Issue 风格的 `memory migrate --from ...` 记法对应
`memory({ mode: "migrate", fromPath: "..." })`。

**1. 你仍知道旧路径时的本地移动**

在**新**项目目录中打开 OpenCode。目标项目不得
已包含记忆（冲突时迁移会中止且保持不变）。在更改任何内容之前预览
检测到的源、目标与文件操作：

```typescript
memory({ mode: "migrate", fromPath: "/old/path/to/project", dryRun: true });
memory({ mode: "migrate", fromPath: "/old/path/to/project" });
```

为安全起见，若源的已存储项目目录仍然存在，迁移会拒绝。若你有意移动活动源，请先检查 dry-run
输出，然后传入 `allowLinkedSource: true`。原始源分片
文件会保留为带时间戳的 `*.pre-path-migrate-*.bak` 备份。

**2. 旧路径已消失 — 先发现孤立分片**

```typescript
memory({ mode: "list-shards" });
memory({ mode: "migrate", fromHash: "fa645294d88bbae2" });
```

`list-shards` 报告每个项目哈希、已存储的 `projectPath`、记忆数量，
以及状态（`current`、`linked`、`orphaned`、`missing-file`、`empty` 或
`ambiguous`）。`fromHash` 是此调用返回的 16 字符小写十六进制 `scopeHash`。
当旧目录不再存在或
多个分片包含相同已存储路径时优先使用它，因为基于 git 的身份
并不总能从缺失路径重新计算。

**3. 跨机器备份 / 恢复**

```typescript
// on the source machine / old checkout
memory({ mode: "export", outputPath: "./memories.json" });

// on the destination machine / new checkout
memory({ mode: "import", inputPath: "./memories.json", dryRun: true });
memory({ mode: "import", inputPath: "./memories.json" });
```

导出写入不含向量的版本化 JSON 文档。导入会将
记忆重新映射到当前项目，并用当前配置的模型重新计算嵌入。导入会向现有项目添加记忆，但重复的
记忆 ID 会在写入前中止整个导入；这与 `migrate` 不同，
后者要求目标为空。

导出文件是明文的，可能包含记忆内容、用户名/电子
邮件地址、仓库 URL 与绝对项目路径。请像对待其他
敏感备份一样存储它们，并在不再需要时删除。完全私有的条目
会被省略，且不包含用户画像与提示历史。该
文档包含 `schemaVersion: 1`；导入会拒绝较新的不支持 schema
版本，而非猜测。

### 自动捕获 AI 提供商

自动捕获运行后台 AI 请求以总结技术工作并将其保存为记忆。它需要以下提供商配置之一。

**推荐：** 使用已在 opencode 中认证且支持结构化输出的提供商：

```jsonc
"opencodeProvider": "anthropic",
"opencodeModel": "claude-haiku-4-5-20251001",
```

插件向 opencode 的会话 API 发出结构化输出请求，而非直接调用提供商端点，因此由 opencode 拥有认证、令牌刷新与提供商路由。提供商名称必须与 `opencode providers list` 中的条目匹配，且所选模型必须通过 opencode 支持结构化 JSON 输出。

可选地用 `"opencodeVariant": "xhigh"` 固定模型推理变体（例如用于 grok-4.7）。它会应用于插件的内部 LLM 调用（自动捕获摘要、画像学习、画像清理），包括当 `opencodeModel` 为 `"inherit"` 时，以便后台工作可以使用与交互式会话不同的推理级别。

慢速推理模型（或非常大的画像提示）可能超过默认的 90 秒结构化输出预算。设置 `"opencodeTimeoutMs"`（毫秒）可为内部结构化输出调用（自动捕获摘要、画像学习）延长 — 例如 `"opencodeTimeoutMs": 180000` 表示 3 分钟。值钳制在 10000..600000；默认保持 90000。数字字符串会被强制转换。

画像清理超时是单独的：外部/手动 API 清理默认 60 秒，通过 `"userProfileCleanupTimeoutMs"`（同样钳制在 10000..600000；例如 `"userProfileCleanupTimeoutMs": 180000`）。OpenCode 会话清理保持固定的 300 秒预算。Node HTTP 空闲超时按 `max(userProfileCleanupTimeoutMs, 300000) + 30000` 推导，Web UI 对 `/ai-cleanup` 的 fetch 最多允许 630 秒，这样任一层都不会低于提高后的外部截止时间。

支持的提供商：`opencode providers list` 列出的任何提供商（例如 `anthropic`、`openai`、`github-copilot`、`openrouter` 等）。

**内置 Free / Zen 模型**（提供商 id 为 `opencode`，例如 `big-pickle`）通常无法运行插件的内部结构化输出会话 — OpenCode 可能在交互式聊天之外拒绝它们。请优先使用 `opencode providers list` 中已认证的提供商，或使用 `"opencodeModel": "inherit"`，让捕获跟随你在会话中已使用的模型。

若 `autoCaptureEnabled` 为 `true`（默认），但既未配置 `opencodeProvider`/`opencodeModel`，也未配置完整的手动回退，插件会记录警告并显示启动提示（当启用 `showErrorToasts` 时），使缺失的配置无需翻查日志即可发现。

若设置了 `opencodeProvider` 与 `opencodeModel`，默认情况下它们优先于下方的手动 `memoryProvider` 设置（`"autoCaptureProviderOrder": "opencode-first"`）。设置 `"autoCaptureProviderOrder": "external-first"` 可在两者均已配置时优先使用手动 API（适用于主机会话 API 繁忙/缓慢时）；另一通道用作回退。调低 `"opencodeTimeoutMs"` 可更快地从 opencode 通道故障转移。

**跟随会话模型：** 设置 `"opencodeModel": "inherit"` 以在调用时使用具体的 OpenCode 模型，而非固定 id。对于**自动捕获**，每个提示通过 `chat.params` 钩子记录，捕获请求重用该提示的提供商/模型。对于**画像学习**及其他结构化输出路径（不绑定到单条用户消息），`inherit` 先复用主机在 `chat.params` / V2 context 钩子上报的最近模型，再回退到 OpenCode `model.json` 最近列表（若存在；优先使用已配置的 `opencodeProvider`）。OpenCode v2 不再写入 `model.json`，因此进程内会话模型是主要回退。发送字面模型 id `inherit` 永远无效，此前会在这些路径上导致 `ProviderModelNotFoundError: Model not found: <provider>/inherit`。`opencodeProvider` 仍作为正常配置门控是必需的。

**回退：** 手动 API 配置（若不使用 opencodeProvider）：

```jsonc
"memoryProvider": "openai-chat",
"memoryModel": "gpt-4o-mini",
"memoryApiUrl": "https://api.openai.com/v1",
"memoryApiKey": "sk-...",
```

**API 密钥格式：**

```jsonc
"memoryApiKey": "sk-..."
"memoryApiKey": "file://~/.config/opencode/api-key.txt"
"memoryApiKey": "env://OPENAI_API_KEY"
```

手动 `memoryProvider` 模式：

- `openai-chat`：兼容 OpenAI Chat Completions、带工具/函数调用的 API。仅当所选上游模型与代理保留工具调用时，这可与兼容代理（如 LiteLLM）一起工作。
- `openai-responses`：带函数调用输出的 OpenAI Responses API。
- `anthropic`：带工具使用的 Anthropic Messages API。
- `minimax`：MiniMax Anthropic Messages 兼容端点。将 `memoryApiUrl` 设置为全球端点（`https://api.minimax.io`）或[中国端点](https://platform.minimaxi.com/docs/api-reference/text-anthropic-api.md)（`https://api.minimax.cn`）；`/anthropic/v1/messages` 路径与 `x-api-key` 标头会自动应用。使用 `MiniMax-M3.1-Flash`（推荐）或 `MiniMax-M3`，二者均为 1,000,000-token 上下文。Flash 始终开启思考；可选将 `memoryExtraParams` 设为 `{ "output_config": { "effort": "max" } }`，取值为 `low`、`medium`、`high`、`xhigh` 或 `max`（默认）。Flash 会拒绝禁用思考与 effort `none`，且不支持 `service_tier`。在此端点上 M3 思考默认关闭；可通过 `{ "thinking": { "type": "adaptive" } }` 启用。模型 ID 仍需显式配置；已有自定义或旧版 ID 会原样透传。参见 [MiniMax 兼容性参考](https://platform.minimax.io/docs/api-reference/text-anthropic-api.md)。
- `orcarouter`：带命名空间模型 ID 的 OpenAI 兼容模型网关。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://api.orcarouter.ai/v1` 与 `orcarouter/auto`（按请求选择有能力模型的路由别名）。若设置 `memoryModel`，请使用命名空间 ID，例如 `openai/gpt-5.5` 或 `deepseek/deepseek-v4-flash`；OrcaRouter 拒绝裸模型名。示例：
  ```jsonc
  "memoryProvider": "orcarouter",
  "memoryApiKey": "<OrcaRouter API key>",
  ```
  [OrcaRouter](https://www.orcarouter.ai) 还在同一端点上为 AI 代理运行网关级零信任安全 — 默认拒绝基础上筛选每个提示/响应并治理每个工具调用，无需更改应用代码。
- `atlas-cloud`：面向 [Atlas Cloud](https://www.atlascloud.ai) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://api.atlascloud.ai/v1` 与 `deepseek-ai/deepseek-v4-pro`。若省略 `memoryApiKey`，则使用环境中的 `ATLASCLOUD_API_KEY`。示例：
  ```jsonc
  "memoryProvider": "atlas-cloud",
  "memoryApiKey": "env://ATLASCLOUD_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://api.atlascloud.ai`。
- `cheaper-inference`：面向 [Cheaper Inference](https://cheaperinference.com) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://api.cheaperinference.com/v1` 与 `gpt-5.4-mini`。若省略 `memoryApiKey`，则使用环境中的 `CHEAPER_INFERENCE_API_KEY`。示例：
  ```jsonc
  "memoryProvider": "cheaper-inference",
  "memoryApiKey": "env://CHEAPER_INFERENCE_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://api.cheaperinference.com`。
- `api-route`：面向 [API Route](https://www.api-route.com/en/docs/quickstart) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://global.api-route.com/v1` 与 `gpt-6.1-sol`。若省略 `memoryApiKey`，则使用环境中的 `API_ROUTE_API_KEY`。示例：
  ```jsonc
  "memoryProvider": "api-route",
  "memoryApiKey": "env://API_ROUTE_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://global.api-route.com`。
- `runcrate`：面向 [Runcrate](https://www.runcrate.ai) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://api.runcrate.ai/v1` 与 `deepseek-ai/DeepSeek-V4.1-Flash`。若省略 `memoryApiKey`，则使用环境中的 `RUNCRATE_API_KEY`。示例：
  ```jsonc
  "memoryProvider": "runcrate",
  "memoryApiKey": "env://RUNCRATE_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://api.runcrate.ai`。
- `cloudgpu`：面向 [CloudGPU](https://cloudgpu.app) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://cloudgpu.app/v1` 与 `deepseek-v4.1-flash`。若省略 `memoryApiKey`，则使用环境中的 `CLOUDGPU_API_KEY`（在 https://cloudgpu.app/api/console 创建密钥；API 文档：https://cloudgpu.app/api/docs）。示例：
  ```jsonc
  "memoryProvider": "cloudgpu",
  "memoryApiKey": "env://CLOUDGPU_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://cloudgpu.app`。
- `standardcompute`：面向 [Standard Compute](https://standardcompute.com) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://api.stdcmpt.com/v1` 与 `StandardCompute`。若省略 `memoryApiKey`，则使用环境中的 `STANDARDCOMPUTE_API_KEY`（在 https://standardcompute.com/dashboard 创建密钥；API 文档：https://docs.standardcompute.com）。示例：
  ```jsonc
  "memoryProvider": "standardcompute",
  "memoryApiKey": "env://STANDARDCOMPUTE_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://api.stdcmpt.com`。
- `martllm`：面向 [MartLLM](https://martllm.com) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选 — 它们默认为 `https://api.martllm.com/v1` 与 `deepseek/deepseek-v4-flash`。若省略 `memoryApiKey`，则依次使用环境中的 `MARTLLM_API_KEY`（在 https://martllm.com/signup 创建密钥；API 文档：https://martllm.com/docs/quickstart）。示例：
  ```jsonc
  "memoryProvider": "martllm",
  "memoryApiKey": "env://MARTLLM_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://api.martllm.com`。
- `aigrow`：面向 [AIGROW](https://aigrow.gg/ai-api) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://aigrow.gg/v1` 与 `claude-haiku-5.5`。若省略 `memoryApiKey`，则使用环境中的 `AIGROW_API_KEY`（在 https://aigrow.gg/dashboard/api 创建密钥；API 文档：https://aigrow.gg/ai-api/guide）。示例：
  ```jsonc
  "memoryProvider": "aigrow",
  "memoryApiKey": "env://AIGROW_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://aigrow.gg`。
- `teamorouter`：面向 [TeamoRouter](https://teamorouter.com) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://api.teamorouter.com/v1` 与 `deepseek-v4-flash`。若省略 `memoryApiKey`，则使用环境中的 `TEAMOROUTER_API_KEY`（在 https://teamorouter.com/dashboard?tab=api-keys 创建密钥；API 文档：https://teamorouter.com/docs）。示例：
  ```jsonc
  "memoryProvider": "teamorouter",
  "memoryApiKey": "env://TEAMOROUTER_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://api.teamorouter.com`。
- `onomeo`：面向 [onomeo](https://onomeo.com) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://onomeo.com/v1` 与 `deepseek-v4.1-flash`。若省略 `memoryApiKey`，则使用环境中的 `ONOMEO_API_KEY`（在 https://onomeo.com/dashboard 创建密钥；API 文档：https://onomeo.com/integrations）。示例：
  ```jsonc
  "memoryProvider": "onomeo",
  "memoryApiKey": "env://ONOMEO_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://onomeo.com`。
- `llmtr`：面向 [LLMTR](https://llmtr.com) 的 OpenAI 兼容 Chat Completions 预设。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://llmtr.com/v1` 与 `qwen/qwen3.8-flash`。若省略 `memoryApiKey`，则使用环境中的 `LLMTR_API_KEY`（在 https://llmtr.com/dashboard/keys 创建密钥；模型列表：`GET https://llmtr.com/v1/models`）。示例：
  ```jsonc
  "memoryProvider": "llmtr",
  "memoryApiKey": "env://LLMTR_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://llmtr.com`。
- `morse`：面向 [Morse](https://trymorse.ai/inference) 的 OpenAI 兼容 Chat Completions 预设，Morse 以零数据保留的方式提供无审查（uncensored 与 abliterated）及标准的开放权重模型（DeepSeek、GLM、Qwen、Kimi、Gemma）。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://inference.trymorse.ai/v1` 与 `deepseek/deepseek-v4.1-flash`。若省略 `memoryApiKey`，则使用环境中的 `MORSE_API_KEY`（在 https://console.trymorse.ai 创建密钥；模型列表：`GET https://inference.trymorse.ai/v1/models`）。示例：
  ```jsonc
  "memoryProvider": "morse",
  "memoryApiKey": "env://MORSE_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://inference.trymorse.ai`。
- `worldrouter`：面向 [WorldRouter](https://router.worldclaw.ai) 的 OpenAI 兼容 Chat Completions 预设，是 DeepSeek、GLM、Kimi、Claude、GPT 与 Gemini 的预付费网关。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://inference-api.worldrouter.ai/v1` 与 `deepseek-v4-flash`。若省略 `memoryApiKey`，则使用环境中的 `WORLDROUTER_API_KEY`。该网关上的 Claude 模型会拒绝强制 `tool_choice`；使用时请设置 `"forceToolChoice": false`。示例：
  ```jsonc
  "memoryProvider": "worldrouter",
  "memoryApiKey": "env://WORLDROUTER_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://inference-api.worldrouter.ai`。
- `requesty`：面向 [Requesty](https://www.requesty.ai) 的 OpenAI 兼容 Chat Completions 预设，是一个使用 `vendor/model` 标识路由到第一方提供商（OpenAI、Anthropic、Google 等）的网关。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://router.requesty.ai/v1` 与 `openai/gpt-4o-mini`。若省略 `memoryApiKey`，则使用环境中的 `REQUESTY_API_KEY`。如需欧盟区域，请将 `memoryApiUrl` 设为 `https://router.eu.requesty.ai/v1`。示例：
  ```jsonc
  "memoryProvider": "requesty",
  "memoryApiKey": "env://REQUESTY_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://router.requesty.ai`。
- `straitly`：面向 [Straitly](https://straitly.ai) 的 OpenAI 兼容 Chat Completions 预设，是一个 AI 网关，用一个 API 密钥访问 100+ 个模型，包括 Claude、GPT、Gemini、Grok 和 DeepSeek。`memoryApiUrl` 与 `memoryModel` 可选，它们默认为 `https://api.straitly.ai/v1` 与 `deepseek/deepseek-v4-1-flash-1017`。若省略 `memoryApiKey`，则使用环境中的 `STRAITLY_API_KEY`。模型标识列在 https://straitly.ai/models。示例：
  ```jsonc
  "memoryProvider": "straitly",
  "memoryApiKey": "env://STRAITLY_API_KEY",
  ```
  选择此提供商时，自动捕获 / 画像提示、模型响应与相关对话上下文会传输到 `https://api.straitly.ai`。

故障排除：

- 自动捕获失败不会阻止手动 `memory` 工具使用。
- 自动捕获会在延迟摘要运行之前，保留来自已投递 V1/V2 事件的有界最终助手文本与终态工具结果。正常的空闲捕获仍优先使用实时主机记录；当会话已不存在时（删除或启动重放），已就绪的待处理证据作为回退。恢复范围限定于同一项目，并使用正常的捕获提供商与认领队列。它不会仅凭请求推断已完成的工作。删除 OpenCode 会话**不会**删除这些待处理记忆证据或已捕获的记忆。
- 待处理证据在持久化前会进行私有标签脱敏（包括跨越同一助手消息内多个最终文本部分的标签）；推理内容、附件、原始提供商元数据、流式增量与工具参数均被排除。限制为每部分 16 KiB、每个提示 16 个部分、全局 256 个部分（文本最多 4 MiB），以及每次捕获 64 KiB。截断会被标记；超出预算时淘汰最旧的部分。证据在 24 小时后过期，并在后续存储访问时清理。当捕获完成/跳过，或其提示被现有删除/保留路径移除时，证据会被清除。这些是逻辑保留限制，而非对 SQLite/WAL 备份的安全擦除。
- V2 事件是易失流：断开/错过的事件、无法解析的提示关联，以及因过期/淘汰而丢失的证据均无法恢复。所保证的是基于已接收、已保存并由空闲/删除事件检查点标记为就绪的证据进行捕获，而非重建未见过或先前已删除的记录。在该检查点之后，会话会被封存以防止迟到的重新绑定，直至下一次用户撰写的输入（V2 `session.inbox.delivered`），因此缓冲的部分无法将就绪证据翻转回未就绪。在终态检查点之前断开连接会使部分证据延迟到之后的检查点；重启不会假定未完成的工作已完成。捕获在 `session.step.started` 时冻结已投递的输入，而非猜测最新排队的提示。
- 若实时主机报告 `Session.NotFoundError`（或删除/启动重放没有就绪证据），捕获会记录 `skipped` / `session_not_found`，释放其认领而不退避或消耗重试次数，并跳过该批次中后续依赖主机的查找。之后带有已就绪保存证据的提示仍会继续。之后独立的空闲事件可能会重试。已耗尽重试的提示不会被复活。其他失败保留其现有的重试行为。
- 自动捕获新增使用稳定的按项目/提示 ID，因此顺序的崩溃/重启重放会复用先前的记忆（包括软删除的记录），而不是插入或复活它。这并不声称对可选的语义更新/取代操作或所有多进程崩溃交错提供分布式恰好一次语义。
- 若自动捕获报告提供商未连接，请用 `opencode providers list` 确认提供商名称，并先在 opencode 中配置该提供商。
- 若代理或自定义提供商返回纯文本而非结构化/工具输出，请选择另一模型/提供商，或使用上方手动提供商模式之一。
- 对于拒绝 `temperature` 的模型，在使用手动 API 配置时添加 `"memoryTemperature": false`。
- 对于拒绝强制工具调用（`tool_choice: "required"`，例如某些思考模式）的模型，在使用 `openai-chat` / `orcarouter` / `atlas-cloud` / `cheaper-inference` / `api-route` / `runcrate` / `cloudgpu` / `standardcompute` / `martllm` / `aigrow` / `teamorouter` / `onomeo` / `llmtr` / `morse` / `worldrouter` / `requesty` / `straitly` 时添加 `"forceToolChoice": false`。
- 对于 `opencodeProvider` / `opencodeModel`（例如 DeepSeek V4 thinking），OpenCode 仍会为结构化输出发送强制的 `tool_choice`。opencode-mem 在内部 `opencode-mem-structured` 代理上禁用思考（并在变体合并后在 `chat.params` 中重新应用），以便自动捕获与画像学习可以完成。你的交互式聊天代理不变。若捕获仍因 thinking/`tool_choice` 错误失败，请为 `opencodeModel` 选择非思考模型，或配置完整的手动回退（`memoryModel` + `memoryApiUrl`）。
- **`opencode-claude-auth` / Claude Code：** 自动捕获使用带有你已认证 `anthropic` 提供商的 OpenCode。强制的 `format: json_schema` 常与 Claude-auth 循环，因此 opencode-mem 对 `opencodeProvider: "anthropic"` 使用保留认证的 **text-JSON** 路径（无强制 `StructuredOutput` 工具；用 Zod 解析回复）。步骤看门狗仍会在 2 步后中止失控的内部会话。若捕获仍失败，请配置完整的手动 Anthropic API 密钥回退（`memoryProvider: "anthropic"` + `memoryModel` + `memoryApiUrl` + `memoryApiKey`）— Claude Pro/Max OAuth 无法在 OpenCode 外重用。
- **不支持的平台：** 不支持 Intel Mac（`darwin/x64`） — `@tursodatabase/database` 与固定版本的 `onnxruntime-node` 发行版（固定 `1.31.1`）不提供 x64 原生绑定。请使用 Apple Silicon、Linux 或 Windows，或通过 `embeddingApiUrl` + `embeddingApiKey` 使用远程嵌入端点。不支持 MLX。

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

[文档](https://opencode-mem.zhafron.my.id/docs/)由本 README 和 `.github/i18n/` 下的翻译生成；[首页](https://opencode-mem.zhafron.my.id)位于 `github-site/src/`。每个 README 标题都必须在 `github-site/docs-map.json` 中映射到一个文档页面，否则站点构建会失败。可使用 `cd github-site && bun install && bun run build` 在本地构建站点。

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
