# 飞书完整卡片输出 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 移除 `--clone`，让飞书只显示「🔵 思考中 → 🟢/🟡/🔴 最终卡」，最终答复按 UTF-8 字节自动分成多张 Card 2.0 卡片，不截断；保留 `-c`/`--resume`，默认 `--permission-mode manual`；飞书→Claude 的输入链路完全不变。

**Architecture:** 继续用 PTY 原生 TUI 作为唯一 Claude 会话。新增纯函数 `card-builder.ts` 负责 Card 2.0 构建、字节分页、代码围栏/表格切分；`feishu-bridge.ts` 只改输出侧：思考卡、最终卡组、A2/错误/通知例外，普通工具过程不发卡。启动参数由 `claude-args.ts` 统一处理，保留 `-c` 并补 `--permission-mode manual`。

**Tech Stack:** TypeScript、Node 20+、vitest、`@larksuiteoapi/node-sdk`、`node-pty`。

**Spec:** `docs/superpowers/specs/2026-12-14-feishu-full-card-output-design.md`

## Global Constraints

- **飞书→Claude 输入链路不可改**：`handleFeishuMessage()` 的消息路由、`dispatchToClaude()` 的输入侧、`deliverText()`、`sendToPty()`、A2 回答分支、`ReadyGate`、`PTYManager.send()` 的多行两段式写入，全部保持原样。
- 飞书 interactive 卡片请求体 ≤ **30KB**；内容预算默认 **24KB**（UTF-8 字节）。
- Card JSON 2.0 必须带 `config.update_multi: true`；客户端 7.20+。
- 单条消息 patch 5 QPS；新消息发送间隔沿用 **2.5s**。
- 启动参数：保留 `-c` / `--continue` / `--resume`；若没有显式 `--permission-mode`，追加 `--permission-mode manual`；继续过滤 `--dangerously-skip-permissions`。
- 不引入 CardKit、不切 SDK、不改 Web 显示。
- 提交信息用中文；不 push；`NOTICE` 不存在，本次不创建。

## Review Focus

这些输入/条件最容易被改动波及，必须有测试或明确的手工检查：

1. 飞书单行消息 → PTY 恰好一次 `text + '\r'`（已有 `pty-manager.test.ts` 覆盖）。
2. 飞书多行消息 → 先写文本、80ms 后单独写 `\r`（已有覆盖）。
3. 50KB 中文最终答复 → 多张卡、无截断、无 `230025`（`card-builder.test.ts`）。
4. 代码围栏/表格跨页 → 围栏闭合、表头重复（`card-builder.test.ts`）。
5. `-c` 启动且未指定权限模式 → 参数里保留 `-c` 并追加 `--permission-mode manual`；显式模式不重复追加；bypass 被过滤（`claude-args.test.ts`）。

---

### Task 1: Card 2.0 构建与字节分页

**Files:**
- Create: `src/pty/card-builder.ts`
- Create: `src/pty/__tests__/card-builder.test.ts`

**Interfaces:**
- Produces:
  - `export interface CardChunk { color: string; title: string; content: string }`
  - `export function buildCard2(color: string, title: string, markdown: string | string[]): Record<string, unknown>`
  - `export function paginateMarkdown(content: string, maxBytes: number): string[]`
  - `export function splitMarkdownTables(content: string, maxTablesPerElement: number): string[]`
  - `export function buildCardChunks(color: string, title: string, content: string, maxContentBytes?: number): CardChunk[]`

- [ ] **Step 1: 写失败测试**

创建 `src/pty/__tests__/card-builder.test.ts`：

```ts
import { describe, it, expect } from 'vitest';
import { buildCard2, paginateMarkdown, splitMarkdownTables, buildCardChunks } from '../card-builder.js';

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

describe('buildCard2', () => {
  it('生成 Card JSON 2.0 + update_multi + 单个 markdown element', () => {
    const card = buildCard2('green', '[x] 🟢 完成', 'hello');
    expect(card.schema).toBe('2.0');
    expect((card.config as any).update_multi).toBe(true);
    expect((card.header as any).title.content).toBe('[x] 🟢 完成');
    expect((card.body as any).elements).toHaveLength(1);
    expect((card.body as any).elements[0].content).toBe('hello');
    expect((card.body as any).elements[0].element_id).toBe('main_content_0');
  });

  it('数组内容生成多个 markdown element', () => {
    const card = buildCard2('green', 't', ['a', 'b']);
    expect((card.body as any).elements.map((e: any) => e.element_id))
      .toEqual(['main_content_0', 'main_content_1']);
  });
});

describe('paginateMarkdown', () => {
  it('中文按 UTF-8 字节切分，不超预算，内容可拼回', () => {
    const input = '中文内容'.repeat(5000);
    const chunks = paginateMarkdown(input, 24000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(bytes(c)).toBeLessThanOrEqual(24000);
    expect(chunks.join('')).toBe(input);
  });

  it('代码围栏跨页自动闭合/重开', () => {
    const code = '```js\n' + 'const x = 1;\n'.repeat(5000) + '```\n';
    const chunks = paginateMarkdown(code, 24000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      const fences = c.split('\n').filter(l => l.trim().startsWith('```')).length;
      expect(fences % 2).toBe(0);
    }
    expect(chunks[1]!.startsWith('```js\n')).toBe(true);
  });

  it('超长单行不产生非法 UTF-8', () => {
    const input = '中'.repeat(20000);
    const chunks = paginateMarkdown(input, 24000);
    for (const c of chunks) {
      expect(c).not.toContain('�');
      expect(bytes(c)).toBeLessThanOrEqual(24000);
    }
  });

  it('表格跨页重复表头', () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `| ${i} | 中文内容${i} |`).join('\n');
    const input = `| 编号 | 内容 |\n| --- | --- |\n${rows}\n`;
    const chunks = paginateMarkdown(input, 24000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks.slice(1)) {
      expect(c.startsWith('| 编号 | 内容 |\n| --- | --- |')).toBe(true);
    }
  });
});

describe('splitMarkdownTables', () => {
  it('超过 4 个表格拆成多个 element', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
    const input = Array.from({ length: 5 }, () => table).join('\n');
    const parts = splitMarkdownTables(input, 4);
    expect(parts.length).toBe(2);
  });
});

describe('buildCardChunks', () => {
  it('多块标题带 (1/N)', () => {
    const input = '中文内容'.repeat(5000);
    const chunks = buildCardChunks('green', '🟢 完成', input, 24000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]!.title).toBe(`🟢 完成 (1/${chunks.length})`);
    expect(chunks.at(-1)!.title).toContain(`(${chunks.length}/${chunks.length})`);
  });

  it('每张卡 JSON ≤ 30KB', () => {
    const input = '中文内容'.repeat(5000);
    for (const c of buildCardChunks('green', '🟢 完成', input, 24000)) {
      const card = buildCard2(c.color, c.title, c.content);
      expect(bytes(JSON.stringify(card))).toBeLessThanOrEqual(30 * 1024);
    }
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run src/pty/__tests__/card-builder.test.ts`
Expected: FAIL，`Cannot find module '../card-builder.js'`。

- [ ] **Step 3: 实现 `src/pty/card-builder.ts`**

实现要点（函数签名以上面 Interfaces 为准）：

- `buildCard2`：返回 `{ schema:'2.0', config:{ update_multi:true, wide_screen_mode:true }, header:{ template:color, title:{tag:'plain_text',content:title} }, body:{ elements: parts.map((content,i)=>({tag:'markdown',content,element_id:`main_content_${i}`})) } }`。
- `paginateMarkdown`：
  - 按行扫描，累计 UTF-8 字节；超预算时在空行/列表项/标题/段落起始/行首切。
  - 跟踪 ``` / ~~~ 围栏；切在围栏内时，当前块补 `\n```\n`，下一块开头补 ` ```<lang>\n`。
  - 识别 Markdown 表格（表头 + `| --- |` 分隔行 + 数据行）；整表放不下时按数据行切，下一块重复表头与分隔行。
  - 单行超预算时按 Unicode 码点切，绝不在代理对中间切。
- `splitMarkdownTables`：按表格块分组，每组最多 `maxTablesPerElement` 个表格；返回字符串数组。
- `buildCardChunks`：
  - `maxContentBytes` 默认 `24 * 1024`。
  - 先 `paginateMarkdown`；若块数 >1，标题改成 `${title} (${i+1}/${n})`。
  - 对每块构建卡片并测 `Buffer.byteLength(JSON.stringify(card),'utf8')`；若 >30KB，把 `maxContentBytes` 降到 80% 重试，最多 3 次。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx vitest run src/pty/__tests__/card-builder.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/pty/card-builder.ts src/pty/__tests__/card-builder.test.ts
git commit -m "feat: 新增飞书卡片2.0构建与字节分页"
```

---

### Task 2: 启动参数保留 `-c` 并默认 manual

**Files:**
- Create: `src/pty/claude-args.ts`
- Create: `src/pty/__tests__/claude-args.test.ts`
- Modify: `src/pty/pty-manager.ts:76-82`

**Interfaces:**
- Produces: `export function buildClaudeArgs(extraArgs: string[]): string[]`

- [ ] **Step 1: 写失败测试**

创建 `src/pty/__tests__/claude-args.test.ts`：

```ts
import { describe, it, expect } from 'vitest';
import { buildClaudeArgs } from '../claude-args.js';

describe('buildClaudeArgs', () => {
  it('保留 -c，并追加 manual', () => {
    expect(buildClaudeArgs(['-c'])).toEqual(['-c', '--permission-mode', 'manual']);
  });

  it('保留 --resume 及其值', () => {
    expect(buildClaudeArgs(['--resume', 'abc']))
      .toEqual(['--resume', 'abc', '--permission-mode', 'manual']);
    expect(buildClaudeArgs(['--resume=abc']))
      .toEqual(['--resume=abc', '--permission-mode', 'manual']);
  });

  it('显式 permission-mode 不重复追加', () => {
    expect(buildClaudeArgs(['--permission-mode', 'auto']))
      .toEqual(['--permission-mode', 'auto']);
    expect(buildClaudeArgs(['--permission-mode=plan']))
      .toEqual(['--permission-mode=plan']);
  });

  it('过滤 --dangerously-skip-permissions', () => {
    expect(buildClaudeArgs(['--dangerously-skip-permissions', '-c']))
      .toEqual(['-c', '--permission-mode', 'manual']);
  });

  it('其他参数顺序保持不变', () => {
    expect(buildClaudeArgs(['--model', 'x', '-c']))
      .toEqual(['--model', 'x', '-c', '--permission-mode', 'manual']);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run src/pty/__tests__/claude-args.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `src/pty/claude-args.ts`**

```ts
export function buildClaudeArgs(extraArgs: string[]): string[] {
  const kept = extraArgs.filter(a => a !== '--dangerously-skip-permissions');
  const hasPermissionMode = kept.some(
    a => a === '--permission-mode' || a.startsWith('--permission-mode=')
  );
  return hasPermissionMode ? kept : [...kept, '--permission-mode', 'manual'];
}
```

- [ ] **Step 4: 接入 `PTYManager.start()`**

把 `src/pty/pty-manager.ts` 的：

```ts
const extraArgs = (this.options.extraArgs || []).filter(
  a => a !== '--dangerously-skip-permissions'
);
const args = [...baseArgs, ...extraArgs];
```

替换为：

```ts
const args = [...baseArgs, ...buildClaudeArgs(this.options.extraArgs || [])];
```

并在文件顶部加 `import { buildClaudeArgs } from './claude-args.js';`。

- [ ] **Step 5: 跑测试**

Run: `npx vitest run src/pty/__tests__/claude-args.test.ts src/pty/__tests__/pty-manager.test.ts`
Expected: 全部 PASS（ptx-manager 的单行/多行投递行为不变）。

- [ ] **Step 6: 提交**

```bash
git add src/pty/claude-args.ts src/pty/__tests__/claude-args.test.ts src/pty/pty-manager.ts
git commit -m "feat: 保留-c并默认manual权限模式"
```

---

### Task 3: 切到 Card 2.0，只保留思考卡

**Files:**
- Modify: `src/pty/feishu-bridge.ts`（`buildCard()`、`sendThinkingCard()`、`handleHookEvent()`）
- Delete: `splitTableContent()` / `parseMdTable()`（确认无其他调用）

**Interfaces:**
- Consumes: `buildCard2` from `src/pty/card-builder.js`
- Produces: `private buildCard(color: string, title: string, content: string): Record<string, unknown>`（内部方法，签名不变）

- [ ] **Step 1: 替换 `buildCard()` 实现**

导入：

```ts
import { buildCard2, splitMarkdownTables } from './card-builder.js';
```

把 `buildCard()` 的 body 换成：

```ts
return buildCard2(color, this.cardTag + title, splitMarkdownTables(content, 4));
```

删除 `splitTableContent()` 与 `parseMdTable()` 两个方法。确认 `grep -n "splitTableContent\|parseMdTable" src/pty/feishu-bridge.ts` 无结果。

- [ ] **Step 2: 删除普通进度 patch**

在 `handleHookEvent()` 中：

- `Stop` 的 debounce 分支：删除 `if (content.trim() && this.currentCardId) { this.patchCard('blue', '🔄 处理中', content, true); }`，保留 8s 兜底完成 timer。
- `PostToolUse`：删除 `this.patchCard('blue', '🔄 处理中', ...)` 分支；可以保留日志。
- `SubagentStop`：删除 `this.patchCard('blue', '🔄 处理中', ...)`。
- `Notification`、`PostToolUseFailure` 不动。

`handleClaudeResponse()` 的流式分支：保留 yes/no、危险操作、自动通过、选项检测；不要新增普通内容 patch。

- [ ] **Step 3: 跑单测与类型检查**

Run: `npx vitest run src/pty/__tests__/card-builder.test.ts src/pty/__tests__/pty-manager.test.ts`
Run: `npx tsc --noEmit`
Expected: PASS；无类型错误。

- [ ] **Step 4: 提交**

```bash
git add src/pty/feishu-bridge.ts
git commit -m "refactor: 飞书卡片切到Card2.0并移除过程进度卡"
```

---

### Task 4: 最终卡分页 + 发送队列 + 去掉截断

**Files:**
- Modify: `src/pty/feishu-bridge.ts`（`sendQueue`、`enqueueSend()`、`drainSendQueue()`、`patchCard()`、`sendIndependentCard()`、`doFinalPatch()`）

**Interfaces:**
- Consumes: `buildCardChunks`, `CardChunk` from `src/pty/card-builder.js`
- Produces:
  - `private enqueueCard(chatId: string, color: string, title: string, content: string, label: string): Promise<void>`
  - `private async emitFinalCard(color: string, title: string, content: string): Promise<void>`
  - `private async sendCardGroup(chatId: string, color: string, title: string, content: string): Promise<void>`
  - `private async finalizeAndProcess(): Promise<void>`

- [ ] **Step 1: 扩展发送队列为判别联合**

把 `sendQueue` 的类型改为：

```ts
type SendItem =
  | { kind: 'text'; chatId: string; text: string; label: string; resolve: () => void }
  | { kind: 'post'; chatId: string; text: string; label: string; resolve: () => void }
  | { kind: 'card'; chatId: string; color: string; title: string; content: string; label: string; resolve: () => void };
```

`enqueueSend(chatId, text, rich, label)` **保留原签名**，内部按下 `rich` 转成 `kind:'text'|'post'` 并返回 `Promise<void>`（现有调用点不用改）；新增 `enqueueCard()` 推入 `kind:'card'`。`drainSendQueue()` 按 `kind` 分支：text→`doSendRawText`，post→`doSendPostMd`，card→`buildCard`+`message.create`。每项发送成功/失败兜底后调用 `resolve()`，保证 `emitFinalCard` 不会永锁。

- [ ] **Step 2: 新增 `emitFinalCard()` 与 `sendCardGroup()`**

```ts
private async emitFinalCard(color: string, title: string, content: string): Promise<void> {
  const chunks = buildCardChunks(color, title, content);
  if (chunks.length === 0) return;
  await this.patchCard(chunks[0]!.color, chunks[0]!.title, chunks[0]!.content);
  await Promise.all(chunks.slice(1).map(c => this.enqueueCard(
    this.currentCardChatId || this.responseChatId || this.defaultChatId,
    c.color, c.title, c.content, `续卡 ${c.title}`
  )));
}

private async sendCardGroup(chatId: string, color: string, title: string, content: string): Promise<void> {
  const chunks = buildCardChunks(color, title, content);
  await Promise.all(chunks.map(c => this.enqueueCard(chatId, c.color, c.title, c.content, c.title)));
}
```

注意：`emitFinalCard` 第一块的 `chatId` 取自当前卡片/会话；若 `currentCardId` 为空，`patchCard` 会创建新卡。

- [ ] **Step 3: 去掉 `patchCard()` 的 28K 字符截断**

删除：

```ts
const truncated = content.length > 28000 ? ... : content;
```

改为直接使用 `content`。若 `Buffer.byteLength(JSON.stringify(this.buildCard(color,title,content)),'utf8') > 30*1024`，记录 error 并走 `await this.enqueueSend(chatId, content, true, '卡片超限降级')` 后 return（用 `post md` 兜底，避免递归）。

- [ ] **Step 4: `sendIndependentCard()` 改走分页**

把 `sendIndependentCard()` 的实现改为：

```ts
private async sendIndependentCard(chatId: string, color: string, title: string, content: string): Promise<void> {
  await this.sendCardGroup(chatId, color, title, content);
}
```

失败降级（`post md` / `text`）保留在 `enqueueCard`/`drainSendQueue` 的 card 分支里。

- [ ] **Step 5: `doFinalPatch()` 走 `emitFinalCard` 并锁轮次**

把 `doFinalPatch()` 改为异步收尾：

```ts
private doFinalPatch(): void {
  if (this.completionHandled) return;
  this.completionHandled = true;
  // clear timers ...
  const content = ... // 保持现有优先级
  void this.finalizeAndProcess(content);
}

private async finalizeAndProcess(content: string): Promise<void> {
  try {
    await this.emitFinalCard('green', '🟢 完成', content.trim() ? content : '（无文本回复）');
  } finally {
    this.processQueue();
  }
}
```

确保 `emitFinalCard` 的 Promise 覆盖第一块 patch + 所有续卡发送；在此期间 `claudeBusy` 保持 true。`finalizeAndProcess` 的 `finally` 必须执行，避免发送失败永锁。

- [ ] **Step 6: 跑测试与类型检查**

Run: `npx vitest run src/pty/__tests__/card-builder.test.ts src/pty/__tests__/pty-manager.test.ts`
Run: `npx tsc --noEmit`
Expected: PASS；无类型错误。

- [ ] **Step 7: 提交**

```bash
git add src/pty/feishu-bridge.ts
git commit -m "feat: 飞书最终答复按字节分页续卡"
```

---

### Task 5: 删除 `--clone`

**Files:**
- Modify: `src/index.ts`
- Modify: `src/pty/feishu-bridge.ts`
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-04-20-clone-mode-design.md`

- [ ] **Step 1: `src/index.ts` 移除 clone 语义**

- 保留 `'--clone'` 在 `SBOT_FLAGS` 中一个版本，但 switch 改为：
  ```ts
  case '--clone':
    logger.warn('Main', '--clone 已废弃：飞书输出统一为卡片，该参数将被忽略');
    break;
  ```
- 删除 `CliArgs.clone` 字段。
- 删除 `clone: cliArgs.clone` 传参。
- `printHelp()` 删除 `--clone` 行，加一句“v1.5.0 起 `--clone` 已移除，误传会被忽略”。

- [ ] **Step 2: `feishu-bridge.ts` 删除 `BridgeConfig.clone` 与 15 处分支**

- 删除 `clone?: boolean`。
- 按设计文档 5.1 的表替换 15 处：全部走卡片路径；SDK 的 `:501/:511/:539` 删掉 clone 条件后保持原行为；`:525/:530` 不分页（已知限制）。
- `PostToolUse` / `SubagentStop` 的进度 patch 已在 Task 3 删除；这里只处理 clone 条件。
- 不要修改 `handleFeishuMessage()`、`dispatchToClaude()` 的输入侧、`deliverText()`、`sendToPty()`。

- [ ] **Step 3: 文档**

- `README.md`：删除 `--clone` 选项、示例、模式表 clone 行；加一句“v1.5.0 起飞书统一卡片，`-c` 仍支持，默认 `--permission-mode manual`”。
- `docs/superpowers/specs/2026-04-20-clone-mode-design.md` 顶部加“已被 2026-12-14 设计取代”。

- [ ] **Step 4: 验证**

Run: `grep -rn "config\.clone" src/`
Expected: 无输出。

Run: `grep -n -- "--clone" src/index.ts README.md`
Expected: 只剩 deprecated no-op 与迁移说明，没有功能分支。

Run: `npx vitest run src/pty/__tests__/card-builder.test.ts src/pty/__tests__/claude-args.test.ts src/pty/__tests__/pty-manager.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/index.ts src/pty/feishu-bridge.ts README.md docs/superpowers/specs/2026-04-20-clone-mode-design.md
git commit -m "refactor: 移除clone模式，飞书统一卡片输出"
```

---

### Task 6: hook 体积、版本、最终验证

**Files:**
- Modify: `src/pty/web-server.ts:207`
- Modify: `package.json`
- Modify: `README.md`（如需要补 `-c`/分页说明）

- [ ] **Step 1: 调大 hook JSON 上限**

把 `this.app.use(express.json());` 改为：

```ts
this.app.use(express.json({ limit: '2mb' }));
```

- [ ] **Step 2: 版本号**

`package.json`：`1.4.3` → `1.5.0`。

- [ ] **Step 3: 全量测试与构建**

Run: `npm test`
Expected: 全部 PASS（e2e 被排除）。

Run: `npm run build`
Expected: tsc 成功；`npm link` 成功。

- [ ] **Step 4: 输入链路回归检查**

Run:
```bash
git diff -U0 -- src/pty/feishu-bridge.ts | grep -E "handleFeishuMessage|dispatchToClaude\(|deliverText|sendToPty|pty\.send" || true
```
Expected: 无输出（这些输入链路未被修改）。若必须改 `dispatchToClaude` 的 clone 分支，diff 中只允许出现 clone 相关行，不允许出现 `deliverText`/`sendToPty` 的实现变化。

Run: `npx vitest run src/pty/__tests__/pty-manager.test.ts`
Expected: PASS（单行/多行投递语义不变）。

- [ ] **Step 5: 手工验证（有飞书测试环境时）**

1. 飞书发单行命令 → 终端收到并执行；飞书只出现 🔵 思考卡，完成后 🟢 完成卡。
2. 飞书发多行命令 → 能正常提交（不卡在输入框）。
3. 让 Claude 输出 >30KB 中文 + 代码块 + 表格 → 多张 `(1/N)` 卡，内容完整，围栏/表头正常。
4. 触发 AskUserQuestion → 🟡 选项卡，回复编号后继续。
5. 启动带 `-c` → 会话续接成功，状态栏为 manual，A2 仍可触发。

如无 7.20+ 客户端/测试会话，验收降级为：单测 + build + 请求体字节断言，并在交付说明中标注未做实机验证。

- [ ] **Step 6: 提交**

```bash
git add src/pty/web-server.ts package.json README.md
git commit -m "chore: 提升hook体积上限并发布v1.5.0"
```
