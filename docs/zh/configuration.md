## Markdown vault 后端（`memoryBackend`）

默认情况下，记忆仅存放在 `storagePath` 下的 Turso 中。也可选将**通用 Markdown 文件夹**设为事实来源（兼容 Obsidian/Raneto 的纯 `.md` 文件 — 并非 Obsidian 专用集成）：

```jsonc
{
  "memoryBackend": "markdown",
  "markdownPath": "~/Documents/LLM-Wiki",
}
```

| 键              | 默认         | 作用                                                                                                                    |
| --------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `memoryBackend` | `"database"` | `"database"` 将内容保存在 Turso。`"markdown"` 将 `markdownPath` 下所有 `.md` 文件作为事实来源。                         |
| `markdownPath`  | —            | `memoryBackend` 为 `"markdown"` 时必填。vault 文件夹的绝对路径或 `~/…`。没有单独的记忆子文件夹 — 该路径_就是_存储本身。 |

启用 Markdown 模式时：

- 插件创建的记忆以 `{id}.md` 写入，含 YAML frontmatter + 正文。
- 文件夹中已有笔记（任意 Markdown 页面风格）会被导入/索引；Turso 仅作为可重建的语义搜索索引。
- 监视文件新增/编辑/删除并重新索引；Web UI 仅在此模式下显示 **Markdown** 侧边栏页（状态、文件列表、重新索引）。
- 切换到 Markdown 会从文件夹重建索引。只有在对可读取、非空的 vault 完成完整扫描后，才会删除没有对应文件的纯数据库记录。如需保留旧数据库记忆，请先用 `memory export` 导出。
- 如果 vault 缺失、不可读取、仅完成部分扫描或处理，或不包含任何 Markdown 文件，对账会跳过删除并发出警告，保留已有的索引记忆。恢复或修复 vault 后，请重新索引。如果确实要移除最后一个文件对应的索引记忆，请通过工具或 Web UI 明确删除该记忆。
- 对于正常且非空的 vault，对应文件已不存在的索引记忆仍会被永久删除。请先导出或备份：这些保护措施不能替代备份，也无法识别看似正常且非空、实则尚未完成同步的 vault。

## 聊天消息捕获与注入（`chatMessage`）

这些设置位于 `~/.config/opencode/opencode-mem.jsonc` 中的 `chatMessage` 键下：

| 选项                                                   | 默认值           | 作用                                                                                                                                                                                            |
| ------------------------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                              | `true`           | 捕获已编写的用户提示并注入记忆上下文。                                                                                                                                                          |
| `recall`                                               | `"relevant"`     | 注入记忆的选择方式：`"relevant"` 在每轮嵌入用户消息并执行向量搜索；`"both"` 优先相关再用 Newest-N 填充。旧的 `"recent"` 映射为 `"relevant"`。上下文总是在每次已编写轮次刷新（issue #460）。     |
| `recallScope`                                          | `"default"`      | 自动召回的范围：`"default"` 遵循 `memory.defaultScope`，也可强制使用 `"project"` / `"all-projects"`。搜索所有项目时，来自当前项目的结果会获得少量相似度加成。                                   |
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

## Update-on-capture（可选）

可选路径，用于在事实变化时保持记忆最新。当 `updateOnCaptureEnabled: true` 时，自动捕获会嵌入新摘要，搜索高于 `updateOnCaptureSimilarityThreshold`（默认 `0.75`）的相似记忆，并由捕获模型选择 `add`、`update`（原地改写）或 `supersede`（保存新条目并将旧条目软删除到回收站）。已固定（pinned）的记忆会被跳过。默认关闭，以便现有安装保持仅新增行为。

```jsonc
"updateOnCaptureEnabled": true,
"updateOnCaptureSimilarityThreshold": 0.75,
"updateOnCaptureMaxCandidates": 5,
```

提示：对 `Xenova/nomic-embed-text-v1`，启用 `embeddingUseTaskPrefixes: true`（并可视情况降低召回 `similarityThreshold`）通常能改善较长记忆的匹配质量。3.0 默认 `true`；升级后请重新嵌入，或设置 `embeddingUseTaskPrefixes: false`。

## Dreaming（可选记忆整合）

可选后台流程，通过 `dreaming.relatedThreshold`（默认 `0.75`，独立于 `deduplicationSimilarityThreshold`）查找**相关**记忆，并由配置的 `opencodeProvider` / `opencodeModel` 执行 `merge` / `update` / `supersede` / `keep` / `flag`（矛盾标记），将过时条目软删除到可恢复回收站。已固定记忆不会被改动。设置 `dreaming.crossProject: true`（或 `memory.defaultScope: "all-projects"`）可跨项目标签分组；用户范围保持分离。在 `opencode-mem.jsonc` 的 `dreaming` 下配置（`enabled` 默认 `true`）。Web UI 提供 **Trash** 与 **Dream**。软删除行在常规清理时于 `dreaming.trashRetentionDays` 后硬清除。

## 选择 / 配置嵌入模型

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
| `embeddingUseTaskPrefixes` | 当自定义/预设前缀未设置时，可选启用 Nomic 的 `search_query:` / `search_document:` 前缀。默认 `true`         |
| `embeddingDtype`           | 可选的本地 ONNX dtype 覆盖（例如 `"q8"`、`"fp32"`）。设置后会传给 transformers.js 的 `pipeline({ dtype })`  |
| `embeddingIdleTimeoutMs`   | 空闲达到该毫秒数后释放本地模型。默认 `600000`（10 分钟）。`0` 在进程生命周期内保持加载                      |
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

## 记忆范围

- `scope: "project"`：仅查询当前项目。这是默认值。
- `scope: "all-projects"`：跨所有项目分片查询 `search` / `list`。
- `memory.defaultScope` 在未提供显式范围时设置默认查询范围。

## Web UI HTTP Basic Auth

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
