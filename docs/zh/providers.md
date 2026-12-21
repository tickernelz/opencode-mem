## 自动捕获 AI 提供商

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
"memoryModel": "vendor/fast-model",
"memoryApiUrl": "https://llm.example.com/v1",
"memoryApiKey": "env://MY_GATEWAY_API_KEY",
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

原内置的 OpenAI 兼容供应商 ID 仍可作为 `openai-chat` 的别名使用，并保留原有的默认端点、默认模型及 API 密钥环境变量回退（如有）。现有配置无需修改。

手动 API 请求会将自动捕获和画像提示（含相关对话上下文）发送到配置的端点。

故障排除：

- 自动捕获失败不会阻止手动 `memory` 工具使用。
- 自动捕获会在延迟摘要运行之前，保留来自已投递 V1/V2 事件的有界最终助手文本与终态工具结果。正常的空闲捕获仍优先使用实时主机记录；当会话已不存在时（删除或启动重放），已就绪的待处理证据作为回退。恢复范围限定于同一项目，并使用正常的捕获提供商与认领队列。它不会仅凭请求推断已完成的工作。删除 OpenCode 会话**不会**删除这些待处理记忆证据或已捕获的记忆。
- 待处理证据在持久化前会进行私有标签脱敏（包括跨越同一助手消息内多个最终文本部分的标签）；推理内容、附件、原始提供商元数据、流式增量与工具参数均被排除。限制为每部分 16 KiB、每个提示 16 个部分、全局 256 个部分（文本最多 4 MiB），以及每次捕获 64 KiB。截断会被标记；超出预算时淘汰最旧的部分。证据在 24 小时后过期，并在后续存储访问时清理。当捕获完成/跳过，或其提示被现有删除/保留路径移除时，证据会被清除。这些是逻辑保留限制，而非对 SQLite/WAL 备份的安全擦除。
- V2 事件是易失流：断开/错过的事件、无法解析的提示关联，以及因过期/淘汰而丢失的证据均无法恢复。所保证的是基于已接收、已保存并由空闲/删除事件检查点标记为就绪的证据进行捕获，而非重建未见过或先前已删除的记录。在该检查点之后，会话会被封存以防止迟到的重新绑定，直至下一次用户撰写的输入（V2 `session.inbox.delivered`），因此缓冲的部分无法将就绪证据翻转回未就绪。在终态检查点之前断开连接会使部分证据延迟到之后的检查点；重启不会假定未完成的工作已完成。捕获在 `session.step.started` 时冻结已投递的输入，而非猜测最新排队的提示。
- 若实时主机报告 `Session.NotFoundError`（或删除/启动重放没有就绪证据），捕获会记录 `skipped` / `session_not_found`，释放其认领而不退避或消耗重试次数，并跳过该批次中后续依赖主机的查找。之后带有已就绪保存证据的提示仍会继续。之后独立的空闲事件可能会重试。已耗尽重试的提示不会被复活。其他失败保留其现有的重试行为。
- 自动捕获新增使用稳定的按项目/提示 ID，因此顺序的崩溃/重启重放会复用先前的记忆（包括软删除的记录），而不是插入或复活它。这并不声称对可选的语义更新/取代操作或所有多进程崩溃交错提供分布式恰好一次语义。
- 若自动捕获报告提供商未连接，请用 `opencode providers list` 确认提供商名称，并先在 opencode 中配置该提供商。
- 若代理或自定义提供商返回纯文本而非结构化/工具输出，请选择另一模型/提供商，或使用上方手动提供商模式之一。
- `openai-chat`: 对于拒绝 `temperature` 的模型，在使用手动 API 配置时添加 `"memoryTemperature": false`。
- 对于拒绝强制工具调用（`tool_choice: "required"`，例如某些思考模式）的模型，在使用 `openai-chat` 时添加 `"forceToolChoice": false`。
- 对于 `opencodeProvider` / `opencodeModel`（例如 DeepSeek V4 thinking），OpenCode 仍会为结构化输出发送强制的 `tool_choice`。opencode-mem 在内部 `opencode-mem-structured` 代理上禁用思考（并在变体合并后在 `chat.params` 中重新应用），以便自动捕获与画像学习可以完成。你的交互式聊天代理不变。若捕获仍因 thinking/`tool_choice` 错误失败，请为 `opencodeModel` 选择非思考模型，或配置完整的手动回退（`memoryModel` + `memoryApiUrl`）。
- **`opencode-claude-auth` / Claude Code：** 自动捕获使用带有你已认证 `anthropic` 提供商的 OpenCode。强制的 `format: json_schema` 常与 Claude-auth 循环，因此 opencode-mem 对 `opencodeProvider: "anthropic"` 使用保留认证的 **text-JSON** 路径（无强制 `StructuredOutput` 工具；用 Zod 解析回复）。步骤看门狗仍会在 2 步后中止失控的内部会话。若捕获仍失败，请配置完整的手动 Anthropic API 密钥回退（`memoryProvider: "anthropic"` + `memoryModel` + `memoryApiUrl` + `memoryApiKey`）— Claude Pro/Max OAuth 无法在 OpenCode 外重用。
- **不支持的平台：** 不支持 Intel Mac（`darwin/x64`） — `@tursodatabase/database` 与固定版本的 `onnxruntime-node` 发行版（固定 `1.31.1`）不提供 x64 原生绑定。请使用 Apple Silicon、Linux 或 Windows，或通过 `embeddingApiUrl` + `embeddingApiKey` 使用远程嵌入端点。不支持 MLX。
