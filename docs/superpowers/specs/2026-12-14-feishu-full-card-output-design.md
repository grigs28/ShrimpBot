# 飞书完整卡片输出设计（移除 `--clone`）

- 日期：2026-12-14
- 状态：待批准
- 方案：A（PTY 单会话 + 完整卡片）
- 架构决定：飞书与终端共享**同一个 PTY 会话**；SDK 独立会话不作为主路径（2026-12-14 用户确认）
- 相关：[2026-04-20 clone 模式设计](./2026-04-20-clone-mode-design.md)（本次将其废止）

## 1. 意图与为什么

当前飞书有两个互斥出口：

- `--clone`：`msg_type: post` + `tag: "md"`，发送累积纯文本，按 30KB 字节分片。它不是交互卡片，且关闭思考卡片、改变审批/选项分支。
- 默认：交互卡片。完成时优先用 Stop hook 的 `last_assistant_message`，这是目前最可靠的完整文本源。

问题不在“有没有 `--clone`”，而在默认卡片路径本身：

1. `patchCard()` 按 **字符数 28K** 截断（`src/pty/feishu-bridge.ts:1017`）。中文 28K 字符约 84KB UTF-8，超过飞书 interactive 卡片 30KB 请求上限，触发 `230025`，随后降级为纯文本并只发 4000 字符（`:1061`、`:1274`）。
2. 卡片使用旧版 JSON 1.0，Markdown 表格需要手工拆成原生 table 组件；代码块/标题/表格的保真度依赖手工清洗。
3. `--clone` 造成两套出口、15 处分支，行为不一致。

目标：删除 `--clone`，所有飞书输出统一为交互卡片；最终答复完整、Markdown 保真、超长自动分页；不破坏“三端共享同一个 Claude Code PTY 实例”的核心不变量。

## 2. 目标 / 非目标 / 反目标

### 目标

- 删除 `--clone` 的 CLI 语义与全部 15 处 `config.clone` 分支（保留一个版本的 deprecated no-op）。
- 默认路径统一卡片：🔵 思考中 → 🟢 完成（或 🟡 选项 / 🔴 错误）；普通工具过程不发卡。
- 最终内容以 Stop hook `last_assistant_message` 为权威源，PTY buffer / parser 兜底，transcript 仅最后兜底。
- 迁移到 Card JSON 2.0 `markdown` 组件，保留标题、列表、代码块、表格。
- 按 UTF-8 字节分页续卡，单卡请求体不超过 30KB；代码围栏与表格不因分页损坏。
- 最终卡与续卡串行发送；普通过程不 patch（只保留思考卡），A2 选项卡、错误卡、通知卡例外。
- 启动参数：**保留 `-c` / `--continue` / `--resume`**；默认追加 `--permission-mode manual`（用户显式指定则尊重）；继续过滤 `--dangerously-skip-permissions`。
- 单元测试覆盖卡片构建、字节分页、代码围栏/表格切分。

### 非目标

- 不展示思考过程、工具调用参数/结果、子代理输出（方案 C，后续独立项目）。
- 不引入 CardKit 流式打字机（方案 B，后续可加开关）。
- 不把飞书驱动切到 SDK。飞书与终端必须同一会话，因此生产应设 `SDK_EVENT_MODE=false`；SDK 独立会话路径**不纳入本次**，保持现状（已知限制：SDK 终态仍不分页）。
- 不改 A2 权限审批、ReadyGate、RoundState、三端输入语义。
- 不改 Web 端显示（仍为 PTY raw ANSI 或 SDK 事件流）。

### 反目标

- 不能因为删 `--clone` 而改变“飞书/终端/Web 共享同一个 PTY 实例”。
- 不能静默截断长回复；分页后总内容必须完整。
- 不能把代码围栏或 Markdown 表格从中间切断。
- 不能为了分页引入新的常驻进程/外部依赖。

## 3. 约束（已核实）

- 飞书 interactive 卡片请求体上限 **30KB**；CardKit 卡片实体建议 ≤30KB、≤200 组件、嵌套 ≤5。
- Card JSON 2.0 需客户端 **7.20+**；`update_multi` 必须为 `true`（仅共享卡片）。
- `im.v1 message.patch` 支持 Card JSON 2.0，但要求更新前后 `config.update_multi: true`；单条消息 **5 QPS**；消息 14 天内可更新；content ≤30KB。
- Card 2.0 `markdown` 组件支持 CommonMark 大部分语法，含标题、列表、代码块、表格；**单个 markdown 组件最多 4 个表格**；表格显示每页 5 行（自动分页）。
- Stop hook 提供 `last_assistant_message`（最终 assistant 文本）与 `transcript_path`；官方推荐前者，因为 transcript 异步写入可能滞后。`last_assistant_message` 的 Markdown 保真度文档未明确保证，需实机验证。
- 本机 Claude Code v2.1.346；`last_assistant_message` 需 ≥v2.1.47（项目既有前提）。
- 现有发送结构：`enqueueSend()` 串行化 text/post 新消息（2.5s 间隔）；`patchCard()`、`sendIndependentCard()`、`sendThinkingCard()` **绕过队列直连 API**。分页后会加剧并发，需要统一。
- Stop hook 通过 `curl -d @-` 把 `last_assistant_message` 发到 hub；`express.json()` 默认上限 **100KB**（`web-server.ts:207`）。超过会 413，内容静默回落到 PTY buffer——恰好是本设计要修的场景。需要把本地与 hub 的上限调大（建议 **2MB**），并定义最终内容硬上限（建议 **1MB**）。
- 现有 `config.clone` 分支共 15 处；现有测试不依赖 clone 或卡片 JSON 结构。
- `PTYManager.start()` 当前 `baseArgs` 为空，只过滤 `--dangerously-skip-permissions`。`-c` / `--resume` 要**保留**；为让 A2 生效，启动时默认追加 `--permission-mode manual`（`manual` 是 `default` 的别名；官方文档确认 resume 时 `--permission-mode` 可覆盖恢复的模式，且 `bypassPermissions` 不会在终端 resume 时自动恢复）。

## 4. 方案与选择

### 方案 A：PTY + Stop hook + Card 2.0 + 字节分页（选用）

- 保留 PTY 为唯一实例；飞书仍从 PTY/Stop hook 取内容。
- 最终文本用 `last_assistant_message`，Card 2.0 markdown 渲染，按字节分页续卡。
- 飞书只发一张思考卡；结束后把最终答复分页发完。普通工具过程不更新卡片。
- 优点：改动最小、不加飞书权限、不改变三端模型；直接修复截断。
- 缺点：不展示工具详情；无逐字打字机；依赖 `last_assistant_message` 的 Markdown 保真度。

### 方案 B：A + CardKit 流式打字机

- 用 CardKit 卡片实体 + `cardkit/v1/cards/{card_id}/elements/{element_id}/content` 推送累计全文。
- 优点：逐字效果、官方推荐的长文本流式方案。
- 缺点：需 `cardkit:card:write` 权限、客户端 7.20+、sequence/uuid、10 分钟自动关闭；对“完整”不是必需。

### 方案 C：A + 工具/思考详情（或 SDK 结构化）

- 读 transcript / 收集 `PostToolUse`，在卡片中加折叠面板；若要做到零歧义全量过程，需把飞书驱动切到 SDK。
- 缺点：transcript 有滞后竞态；SDK 路径会打破三端同一 PTY 实例，属于独立项目。

**选择 A。** 你的决定：飞书与终端共享同一个会话，先做最小可行；仅最终回复、自动分页续卡、现有 patch。SDK 的 `query()` 是独立会话（只有 `resume(sessionId)` 才能续，当前代码从不 resume），不满足“同一会话”，因此不作为主路径；生产建议 `SDK_EVENT_MODE=false`。B/C 保留为后续增量。

## 5. 详细设计

### 5.1 删除 `--clone`

`src/index.ts`：

- 从 `SBOT_FLAGS` **保留** `--clone` 一个版本，作为 deprecated no-op：
  ```ts
  case '--clone':
    logger.warn('Main', '--clone 已废弃：飞书输出统一为卡片，该参数将被忽略');
    break;
  ```
- 删除 `CliArgs.clone` 字段与 `clone` 传参。
- `printHelp()` 删除 `--clone` 行，末尾加一句“v1.5.0 起 `--clone` 已移除”。

`src/pty/feishu-bridge.ts`：

- `BridgeConfig` 删除 `clone?: boolean`。
- 15 处分支按下表替换为“总是卡片”行为：

| 位置 | 现 clone 行为 | 替换后 |
|---|---|---|
| `:206` PTY 错误 | 发纯文本 | `sendIndependentCard(red, '🔴 PTY 错误', ...)` |
| `:217` 进程退出 | 发纯文本 | `sendIndependentCard(red, '🔴 进程退出', ...)` |
| `:501` SDK 思考卡 | 跳过 | 总是 `sendThinkingCard` |
| `:511` SDK onApproval | 不传回调 | 总是传 allow 回调（现状不变，非 clone 分支） |
| `:539` SDK 中间态 | 跳过 patch | 总是节流 patch（`scheduleProgressPatch`，保留 renderer 尾部 2000 字） |
| `:525` SDK completed | 总是 patch（无分页） | **不纳入本次**，保持现状（SDK 独立会话，不分页） |
| `:530` SDK error | 总是 patch（无分页） | **不纳入本次**，保持现状 |
| `:633` 飞书消息 | 跳过思考卡 | 总是 `sendThinkingCard` |
| `:647` 超时 | 发纯文本 | `sendIndependentCard(yellow, '⏰ 响应超时', ...)` |
| `:698` 外部命令 | 跳过思考卡 | 总是 `sendThinkingCard` |
| `:746` cron 外部轮次 | 跳过思考卡 | 总是 `sendThinkingCard` |
| `:813` 流式自动通过 | 发富文本 | `patchCard(green, '🟢 自动通过', ...)` |
| `:857` 完成时危险操作 | 发富文本 | `patchCard(red, '🔴 危险操作', ...)` |
| `:872` 完成时自动通过 | 发富文本 | `patchCard(green, '🟢 自动通过', ...)` |
| `:889` 完成回复 | 发富文本 | 走 PTY-ready + Stop hook 完成卡片 |
| `:963` 选项列表 | 发纯文本 | `patchCard(yellow, '🟡 等待选择', ...)` |
| `:1360` Stop hook | 不驱动卡片 | 总是驱动完成卡片 |

此外：`PostToolUse` / `SubagentStop` 的 `🔄 处理中` patch 全部移除；`Notification` / `PostToolUseFailure` 仍发独立卡（通知/错误是用户需要看到的）。

SDK 路径的 clone 条件（`:501` / `:511` / `:539`）仍要删，因为 `BridgeConfig.clone` 会被移除；但 SDK 终态分页不在本次范围。生产若继续 `SDK_EVENT_MODE=true`，飞书看到的是独立会话、长回复仍不分页——这是明确的已知限制，不作为本次验收项。

`README.md`：

- 删除 `--clone` 选项、示例、模式表中的 clone 行。
- 在“模式说明”下加迁移说明：v1.5.0 起删除 `--clone`，飞书统一卡片；旧脚本传 `--clone` 会被忽略并告警。

历史文档 `2026-04-20-clone-mode-design.md` 顶部加“已被 2026-12-14 设计取代”的标注。

### 5.2 统一卡片构建：Card JSON 2.0

新增纯函数模块 `src/pty/card-builder.ts`（从 `feishu-bridge.ts` 抽出，便于单测）：

```ts
export interface CardChunk {
  color: string;
  title: string;
  content: string; // 单个 markdown 组件内容
}

export function buildCard2(
  color: string,
  title: string,
  markdown: string | string[],
): Record<string, unknown> {
  const parts = Array.isArray(markdown) ? markdown : [markdown];
  return {
    schema: '2.0',
    config: { update_multi: true, wide_screen_mode: true },
    header: { template: color, title: { tag: 'plain_text', content: title } },
    body: {
      elements: parts.map((content, i) => ({
        tag: 'markdown',
        content,
        element_id: `main_content_${i}`,
      })),
    },
  };
}

export function paginateMarkdown(content: string, maxBytes: number): string[];
export function splitMarkdownTables(content: string, maxTablesPerElement: number): string[];
```

要点：

- `config.update_multi: true` 必须始终存在，否则 patch 失败。
- `markdown` 为数组时生成多个 `markdown` element；`element_id` 必须唯一、以字母开头、≤20 字符，`main_content_0/1/...` 满足。
- **`[目录名]` 前缀由 FeishuBridge 的统一包装器负责**（`this.cardTag + title`），card-builder 不感知前缀，避免多个调用点漏加。
- 一个 markdown 组件最多 4 个表格；超过则拆成多个 markdown element，每个 ≤4 表。
- 不再手工把 Markdown 表格转成原生 `table` 组件；Card 2.0 的 markdown 表格由客户端分页显示（每页 5 行）。
- 删除旧的 `splitTableContent()` / `parseMdTable()`（如无其他调用）。
- 卡片 JSON 大小必须按 **UTF-8 字节**测量：
  ```ts
  const bytes = Buffer.byteLength(JSON.stringify(card), 'utf8');
  ```
  目标：整个卡片 ≤30KB。内容预算先取 **24KB**，留出 JSON 转义、标题、多 markdown element 的余量；若实测仍超，按 0.8 系数重切。

### 5.3 字节级分页

`paginateMarkdown(content, maxBytes)` 返回若干块，每块单独构建一张卡。

规则：

1. 按行扫描，累计 UTF-8 字节数；超过 `maxBytes` 时在**安全边界**切：
   - 优先空行；其次列表项/标题/段落起始行；再次任意行首。
2. **代码围栏**：
   - 跟踪 ``` / ~~~ 的开闭与语言。
   - 若切点位于围栏内：当前块末尾补 `\n```\n`；下一块开头补 ` ```<lang>\n`。
   - 语言标识沿用原围栏。
3. **Markdown 表格**：
   - 识别表头 + 分隔行 + 数据行。
   - 整表放得下则作为整体，不切。
   - 整表放不下则按数据行切；下一块重复表头与分隔行。
4. **超长单行**（如压缩 JSON）：按 Unicode 码点累计字节硬切，避免拆散代理对；围栏内同样补开闭。
5. 每块再经过 `splitMarkdownTables(..., 4)`；若一个块内表格 >4，拆成多个 markdown element（同一张卡）。
6. 生成卡片后测量 JSON 字节；若 >30KB，将 `maxBytes` 降低 20% 重新分页，最多重试 3 次。

分页标题：

- 单块：保持原标题（如 `🟢 完成`），不加 `(1/1)`。
- 多块：`🟢 完成 (1/N)`、`(2/N)` …；其他类型同理（如 `🟡 请选择 (1/N)`）。
- 续卡均为新消息，按顺序发送。

### 5.4 内容源与最终卡片

**统一终态出口** `emitFinalCard(color, title, content)`，PTY 路径必须走它（SDK 路径不纳入本次）：

1. 按 5.3 分页；单块保持原标题，多块加 `(1/N)`。
2. 第一块：`patchNow()` 更新当前思考卡；若没有 `currentCardId` 或 patch 失败，则创建新卡。
3. 其余块：按顺序 `enqueueCard()`。
4. 清空 `currentCardId` / `currentCardChatId`；置 `completionHandled = true`。
5. 返回“本轮卡片组发送完成”的 Promise；调用方据此决定何时允许下一轮。

调用点：

- PTY `doFinalPatch()`
- `sendIndependentCard()` 的长内容（错误/通知/超时/危险操作）
- SDK `completed` / `error`：**不纳入本次**，保持现状（已知限制：不分页）

`patchCard()` 不再做 28K 字符截断；它只接受已经分好块的内容。若传入内容超过 30KB，视为调用方错误，记录 error 并转交 `emitFinalCard()` 重新分页。

**非终态卡片**：

- 普通工具过程（`PostToolUse` / `SubagentStop` / 流式文本）**不发卡、不 patch**；飞书只保留一张思考卡。
- 例外：A2 选项卡、错误卡、通知卡。它们属于用户必须看到的内容，仍按现有逻辑发送；长内容先分页。
- 所有**新卡**（`sendIndependentCard()`、续卡、通知、错误）都先分页；工具失败卡不再直接塞 transcript 全文。
- 选项/问题卡超过 30KB 时按独立分页卡发送，避免 `230025`。

`doFinalPatch()` 优先级调整为：

1. `this.lastAssistantMessage.trim()`（Stop hook，权威）
2. `this.pty.getBufferText().trim()`
3. `this.fallbackPtyText.trim()`
4. `readLastAssistantFromTranscript(this.lastTranscriptPath)`（仅最后兜底）

为什么 transcript 最后：`CLAUDE.md` 已指出 transcript 可能残留中间 Stop 的过期数据；且现有 `readLastAssistantFromTranscript()` 有“>50 字符才算”的启发式，短最终回复时可能返回更早的长消息。最后兜底时放宽该阈值（接受任意非空、跳过 `No response`），但绝不排到 buffer 之前。

日志记录 `source=hook|buffer|pty|transcript`、字符数、UTF-8 字节数、分页数。

空内容：仍发一张 `🟢 完成` 卡片，正文为“（无文本回复）”，避免用户以为没响应。

Markdown 保真度验证（实施时）：

- 在 debug 日志中打印 `last_assistant_message` 前 300 字符。
- 手工构造包含标题、列表、代码块、表格的回复，对比终端与飞书卡片。
- 若发现 `last_assistant_message` 不是 Markdown 源文（例如被转成纯文本），把权威源改为 transcript 的 `message.content` text 块，`last_assistant_message` 仅作兜底；此变更需在设计评审中确认。

### 5.5 中间态节流与发送串行化

问题：分页会产生多次新消息；`patchCard`/`sendIndependentCard` 目前绕过队列。新增：

- **新消息统一入队**：扩展 `sendQueue` 为判别联合：
  ```ts
  type SendItem =
    | { kind: 'text'; chatId: string; text: string; label: string }
    | { kind: 'post'; chatId: string; text: string; label: string }
    | { kind: 'card'; chatId: string; color: string; title: string; content: string; label: string };
  ```
  `enqueueCard()` 入队；`drainSendQueue()` 串行消费，保持 2.5s 间隔。
- **思考卡例外（安全）**：`sendThinkingCard()` 需要返回 `messageId` 供后续 patch，保留直连 `message.create`。由于下一轮被“轮次锁定”推迟到本轮续卡 drain 完，它不会与前一轮分页并发。
- **卡片更新**：
  - 普通进度不再 patch；`scheduleProgressPatch()` 只在 A2 选项/危险操作等需要瞬时状态的场景使用。
  - 最终/选项/危险操作等关键状态用 `patchNow()`：串行执行，确保终态不被旧更新覆盖。
  - 用 `completionHandled` 作为门闩：终态发出后，任何待执行的旧更新直接丢弃。
- **patch 失败降级**：
  1. patch 失败 → 发一张新的终态卡（`enqueueCard`）。
  2. 新卡失败 → 发 `post` md（≤30KB 字节，复用 `doSendPostMd`）。
  3. 仍失败 → 发 `text`（4000 字符）并记录错误。
- **轮次锁定**：`emitFinalCard()` 返回“本轮卡片组发送完成”的 Promise；`doFinalPatch()` 在该 Promise 完成后才 `processQueue()`。续卡发送期间 `claudeBusy` 保持 true，下一轮不会插到 `(3/5)` 中间。分页组发送失败/超时也必须 resolve，避免永锁。
- **发送失败语义**：只对明确的限频错误退避重试（限频时消息未创建，重试安全）；网络超时/未知结果不重试，避免重复块。非限频错误视为该块失败：停止该组后续块，用 `post md` 重发“该块及剩余内容”（已发出的块不重复）；仍失败则发红色提示卡，写明“第 k/N 块失败，完整内容见终端/Web”，绝不静默丢弃。
- **分页发送顺序**：先 `patchNow()` 第一张卡为终态（或创建新卡），再按顺序 `enqueueCard` 续卡；队列保证顺序与频控。

### 5.6 启动参数硬化（同一会话的前提）

“飞书与终端是同一个会话”意味着继续用原生 TUI + PTY。启动部分只做三件事：

- **保留 `-c` / `--continue` / `--resume`**：不再过滤，飞书和终端继续使用同一会话。
- **默认追加 `--permission-mode manual`**：除非用户显式传了 `--permission-mode` 或 `--dangerously-skip-permissions`。官方文档确认 resume 时 `--permission-mode` 可以覆盖恢复的模式，且 `bypassPermissions` 不会在终端 resume 时自动恢复；这样 `-c` 恢复的会话仍是 ask-first，A2 能触发。
- **继续过滤 `--dangerously-skip-permissions`**：保持现有 A2 行为；bypass 不在本次范围。
- **不要**添加 `-p` / `--print` / `--output-format stream-json`：这些会把 Claude 变成 headless 模式，原生 TUI 消失，就不再是“终端同一个会话”。
- 其他 Claude 参数继续原样透传；`ensureHookSettings()` 仍在启动前写入 hooks。

### 5.7 迁移与兼容

- `--clone` 保留一个 minor 版本为 no-op，下一次 minor 彻底删除解析。
- `web-server.ts`：本地与 hub 的 `express.json()` 上限从默认 100KB 调到 **2MB**。最终内容硬上限 **1MB**（约 43 张 24KB 卡）；超过 1MB 时发送前 N 张 + 一张提示卡（“内容超过 1MB，完整内容见终端/Web”），并记 error 日志。正常 128K tokens 输出远低于此，这是极端上限，不是常规截断。生产 hub 需同步重启。
- `package.json` 版本建议 `1.4.3 → 1.5.0`（CLI 行为变更）。
- `NOTICE`：仓库当前不存在该文件，项目约定处于失效状态；本次不创建，除非另行要求。
- Docker / systemd 部署不需要改镜像，但 hub 需重启以加载 `express.json` 新上限；无新飞书权限。

## 6. 验收标准

- `grep -rn "config\.clone" src/` 无结果；`--clone` 不再出现在帮助与 README。
- 传入 `--clone` 时只打印弃用告警，不透传给 Claude CLI，不改变行为。
- 50KB 中文 Markdown 回复：生成 N 张卡，全部发送成功，无 `230025`；总内容与原文一致（仅允许代码围栏/表头重复）。
- 代码块跨越分页时，每块围栏闭合且语言标识保留，飞书渲染为独立代码块。
- Markdown 表格超过 5 行正常显示（客户端分页），不被截断。
- 单张卡片 JSON 的 UTF-8 字节数 ≤30KB；日志可见每块字节数。
- 最终卡片内容来自 `last_assistant_message`；日志 `source=hook`。旧版 CLI 下 `source=transcript`。
- 生产以 `SDK_EVENT_MODE=false`（PTY 单会话）验收；SDK 路径保持现状，不作为本次验收项。
- 启动时 `-c` / `--resume` 保留；默认追加 `--permission-mode manual`；`--dangerously-skip-permissions` 仍被过滤；启动后 A2 / Stop hook 可触发。
- 飞书 → Claude 输入链路不变：单行/多行投递、A2 回答、ReadyGate 行为与改动前一致；每条飞书消息只投递一次。
- 1MB 级内容（模拟）不触发 hook 413；超过 1MB 时有明确提示卡，不静默截断。
- 续卡发送期间下一轮消息排队，不插到 `(3/5)` 中间。
- 发送失败时无静默缺失（`post` md / 红色提示卡兜底）。
- 普通过程不发卡；飞书只出现 🔵 思考中、🟡 选项、🟢/🔴 最终/错误卡；发送间隔 ≥2.5 秒。
- `npm run build`、`npm test` 通过；新增单测覆盖分页与卡片构建。
- 实机验证需要 7.20+ 飞书客户端；若本次交付没有可用测试环境，验收降级为“单测 + build + 请求体字节断言”，并在计划中明确标注。

## 7. 实施顺序（供计划使用）

0. **前置 spike**：用现有 lark SDK 向测试会话发一张 Card 2.0（含代码块、表格、`update_multi: true`），再 patch 一次，确认 `im.v1 message.create/patch` 在当前飞书应用权限下可用；失败则先解决权限/版本，再进入改造。
1. 新建 `card-builder.ts`：`buildCard2`、`paginateMarkdown`、`splitMarkdownTables`，先写测试。
2. `feishu-bridge.ts` 换用 `buildCard2`（含 `sendThinkingCard`）；删除旧表格转换。
3. 加 `emitFinalCard`、`enqueueCard`；统一新消息队列；普通进度不发卡。
4. 改写 `doFinalPatch()`：内容源优先级 + `emitFinalCard()`；轮次锁定到分页组 drain 完。SDK 终态不纳入。
5. 删除 15 处 clone 分支、`BridgeConfig.clone`、CLI 传参；保留 deprecated no-op。
6. `PTYManager.start()` 启动参数：保留 `-c` / `--resume`；默认追加 `--permission-mode manual`；继续过滤 `--dangerously-skip-permissions`。
7. 更新 `web-server.ts` 的 `express.json` 上限（本地 + hub）；更新 README、历史设计文档标注、帮助文本、版本号。
8. 全量测试 + 飞书实机验证（长中文、代码块、表格、超长单行）。

## 8. 留给实施者的决定（仅调参）

- 分页内容预算的具体值（建议 24KB，实测可调 20–28KB）。
- 续卡发送间隔（建议沿用 2.5s；若飞书限频宽松可降到 1.5s）。
- 超长单行硬切的具体策略（按码点/按 Buffer 边界），只要不产生非法 UTF-8。
- `splitMarkdownTables` 在单表 >24KB 时的行切分粒度（建议按行）。

## 9. 风险

- **Card 2.0 客户端兼容**：<7.20 客户端会显示升级提示。到 2026 年主流客户端应已 ≥7.20；若部署环境有旧客户端，需回退 Card 1.0（本设计未做自动回退，API 也不会报错）。
- **`last_assistant_message` Markdown 保真度**：文档只保证“最终回复文本”，未承诺 Markdown 原样；实施时先验证，必要时改用 transcript。
- **分页边界**：代码围栏/表格切分是最易出错处，必须有单测覆盖，不能只靠实机。
- **频控**：分页 + 通知 + 选项卡片并发时可能触发限频；统一队列与节流是必须项，不是优化项。
- **内容完整性**：`last_assistant_message` 只是最后一条 assistant 消息，不含本轮工具前的中间叙述；这符合“仅最终回复”的范围，但要在 README 中说明。
- **SDK 模式**：本次不纳入。生产若继续 `SDK_EVENT_MODE=true`，飞书是独立会话且长回复不分页；要满足“终端同一会话”，生产应设 `SDK_EVENT_MODE=false`。
- **启动权限模式**：默认追加 `--permission-mode manual` 会覆盖 resume 恢复的 auto/plan 模式；这正是 A2 生效所需。若用户显式传了权限模式，以用户为准；`-c` / `--resume` 保留。
- **hook 体积**：`express.json` 上限调到 2MB 后，hub 需要重启；旧 hub 会继续 413。

## 10. Builder 复核处理记录

复核提出 8 个问题，处理如下：

| # | 问题 | 处理 |
|---|---|---|
| 1 | SDK 路径是否在范围内 | 已定：飞书与终端同一会话 → PTY 主路径；SDK 独立会话不纳入，生产建议 `SDK_EVENT_MODE=false` |
| 2 | 端到端最大回复体积 | 我的决定：hub `express.json` 2MB、最终内容硬上限 1MB、超限发提示卡 |
| 3 | 非终态卡片是否分页 | 已定：所有新卡分页；普通过程不发卡；A2 选项/错误/通知例外 |
| 4 | 续卡期间是否允许下一轮 | 我的决定：`claudeBusy` 保持到本轮卡片组 drain 完 |
| 5 | 续卡发送失败语义 | 我的决定：限频重试；其他错误 `post md` 重发剩余；仍失败红色提示 |
| 6 | transcript 优先级 | 按项目既有结论：hook → buffer → pty → transcript |
| 7 | `buildCard2` 与 cardTag | 我的决定：`markdown: string \| string[]`；前缀由 FeishuBridge 统一包装器加 |
| 8 | 实机验收环境 | 单测/build/字节断言必过；有 7.20+ 客户端再做实机 |
