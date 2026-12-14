/**
 * 飞书 Card JSON 2.0 构建与 UTF-8 字节分页。
 *
 * 这里的函数都是纯函数，不依赖飞书 SDK，便于单测。
 * 分页目标：单张卡片 JSON（含 header/JSON 转义）不超过 30KB。
 *
 * 安全约束：分页按增量字节计数，围栏 info-string / 表头有上限，
 * 并对总块数与总输出字节设硬上限，避免恶意超长 Markdown 造成 CPU/内存放大。
 */

export interface CardChunk {
  color: string;
  title: string;
  content: string;
}

const DEFAULT_CONTENT_BYTES = 24 * 1024;
const MAX_CARD_BYTES = 30 * 1024;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_CHUNKS = 512;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_FENCE_MARKER_BYTES = 8;
const MAX_FENCE_LANG_BYTES = 64;
const MAX_TABLE_HEADER_BYTES = 4096;

const FENCE_START = /^\s*(`{3,}|~{3,})(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|[\s\-:|]+\|\s*$/;

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** 按 UTF-8 字节截断，保留完整 Unicode 码点。 */
function capUtf8(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = utf8Bytes(ch);
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/** 构建 Card JSON 2.0。markdown 为数组时生成多个 markdown element。 */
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

type Segment =
  | { kind: 'text'; lines: string[] }
  | { kind: 'fence'; marker: string; lang: string; body: string[]; closed: boolean }
  | { kind: 'table'; header: string; sep: string; rows: string[] };

function isTableHeader(lines: string[], i: number): boolean {
  return TABLE_ROW.test(lines[i] ?? '') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1] ?? '');
}

function renderFence(seg: Extract<Segment, { kind: 'fence' }>, forceClose = false): string {
  const marker = capUtf8(seg.marker, MAX_FENCE_MARKER_BYTES);
  const lang = capUtf8(seg.lang, MAX_FENCE_LANG_BYTES);
  const close = seg.closed || forceClose ? `\n${marker}` : '';
  return `${marker}${lang}\n${seg.body.join('\n')}${close}`;
}

function renderTable(seg: Extract<Segment, { kind: 'table' }>): string {
  return [seg.header, seg.sep, ...seg.rows].join('\n');
}

function renderSegment(seg: Segment): string {
  if (seg.kind === 'text') return seg.lines.join('\n');
  if (seg.kind === 'fence') return renderFence(seg);
  return renderTable(seg);
}

/** 把内容切成 text / fence / table 段，fence 优先于 table 检测。 */
function tokenize(content: string): Segment[] {
  const lines = content.split('\n');
  const segments: Segment[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const fenceMatch = FENCE_START.exec(line);

    if (fenceMatch) {
      const marker = capUtf8(fenceMatch[1]!, MAX_FENCE_MARKER_BYTES);
      const lang = capUtf8((fenceMatch[2] ?? '').trim(), MAX_FENCE_LANG_BYTES);
      const body: string[] = [];
      let closed = false;
      i++;
      while (i < lines.length) {
        const current = lines[i]!;
        const trimmed = current.trim();
        if (trimmed.startsWith(marker) && trimmed.slice(marker.length).trim() === '') {
          closed = true;
          i++;
          break;
        }
        body.push(current);
        i++;
      }
      segments.push({ kind: 'fence', marker, lang, body, closed });
      continue;
    }

    if (isTableHeader(lines, i)) {
      const header = line;
      const sep = lines[i + 1]!;
      i += 2;
      const rows: string[] = [];
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) {
        rows.push(lines[i]!);
        i++;
      }
      segments.push({ kind: 'table', header, sep, rows });
      continue;
    }

    const text: string[] = [line];
    i++;
    while (i < lines.length) {
      const current = lines[i]!;
      if (FENCE_START.test(current)) break;
      if (isTableHeader(lines, i)) break;
      text.push(current);
      i++;
    }
    segments.push({ kind: 'text', lines: text });
  }

  return segments;
}

/** 按 Unicode 码点切分超长单行；增量计数，O(n)。 */
function splitByCodePoints(line: string, maxBytes: number): string[] {
  const budget = Math.max(1, maxBytes);
  const out: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of line) {
    const size = utf8Bytes(ch);
    if (currentBytes + size > budget && current.length > 0) {
      out.push(current);
      current = ch;
      currentBytes = size;
    } else {
      current += ch;
      currentBytes += size;
    }
  }

  if (current.length > 0) out.push(current);
  return out.length > 0 ? out : [''];
}

/**
 * 按 UTF-8 字节分页：
 * - 代码围栏跨页时自动闭合/重开；
 * - 表格跨页时重复表头与分隔行；
 * - 超长单行按 Unicode 码点硬切；
 * - 对块数/总字节设硬上限，超限时追加明确提示（不静默丢）。
 */
export function paginateMarkdown(content: string, maxBytes: number): string[] {
  const budget = Math.max(1, maxBytes);
  const segments = tokenize(content);
  const chunks: string[] = [];
  let totalBytes = 0;
  let stopped = false;

  const pushChunk = (text: string): boolean => {
    if (stopped) return false;
    const size = utf8Bytes(text);
    if (chunks.length >= MAX_CHUNKS || totalBytes + size > MAX_TOTAL_BYTES) {
      stopped = true;
      chunks.push('（内容超过安全上限，已停止分页；完整内容见终端/Web）');
      return false;
    }
    chunks.push(text);
    totalBytes += size;
    return true;
  };

  let current = '';
  let currentBytes = 0;

  const flush = (): void => {
    if (current.length > 0) {
      pushChunk(current);
      current = '';
      currentBytes = 0;
    }
  };

  const append = (text: string): void => {
    if (text.length === 0 && current.length === 0) return;
    const textBytes = utf8Bytes(text);
    if (current.length > 0 && currentBytes + textBytes + 1 > budget) flush();
    if (current.length > 0) {
      current = `${current}\n${text}`;
      currentBytes += textBytes + 1;
    } else {
      current = text;
      currentBytes = textBytes;
    }
  };

  const pushDirect = (text: string): void => {
    flush();
    pushChunk(text);
  };

  const pushPlainLine = (line: string): void => {
    if (utf8Bytes(line) > budget) {
      for (const piece of splitByCodePoints(line, budget)) pushDirect(piece);
    } else {
      append(line);
    }
  };

  for (const seg of segments) {
    if (stopped) break;

    if (seg.kind === 'text') {
      for (const line of seg.lines) pushPlainLine(line);
      continue;
    }

    if (seg.kind === 'fence') {
      const marker = capUtf8(seg.marker, MAX_FENCE_MARKER_BYTES);
      const lang = capUtf8(seg.lang, MAX_FENCE_LANG_BYTES);
      const fenceFixed = utf8Bytes(`${marker}${lang}`) + 2 + utf8Bytes(marker);
      const renderBody = (body: string[], close: boolean): string =>
        `${marker}${lang}\n${body.join('\n')}${close ? `\n${marker}` : ''}`;

      const whole = renderBody(seg.body, seg.closed);
      if (utf8Bytes(whole) <= budget) {
        append(whole);
        continue;
      }

      flush();

      // 极端 budget：前缀本身都放不下。只输出一次前缀，正文按普通行切。
      if (fenceFixed >= budget) {
        pushChunk(`${marker}${lang}`);
        for (const line of seg.body) {
          for (const piece of splitByCodePoints(line, budget)) pushChunk(piece);
        }
        pushChunk(marker);
        continue;
      }

      let group: string[] = [];
      let groupBytes = 0;
      const emitGroup = (): void => {
        if (group.length > 0) {
          pushChunk(renderBody(group, true));
          group = [];
          groupBytes = 0;
        }
      };

      for (const line of seg.body) {
        const lineBytes = utf8Bytes(line);
        if (group.length > 0 && fenceFixed + groupBytes + 1 + lineBytes > budget) emitGroup();

        if (group.length === 0 && fenceFixed + lineBytes > budget) {
          const pieceBudget = Math.max(1, budget - fenceFixed);
          for (const piece of splitByCodePoints(line, pieceBudget)) {
            pushChunk(renderBody([piece], true));
          }
          continue;
        }

        groupBytes += group.length === 0 ? lineBytes : lineBytes + 1;
        group.push(line);
      }
      emitGroup();
      continue;
    }

    // table：表头/分隔行过大时退回普通文本，避免逐行重复放大。
    const headerFixed = utf8Bytes(seg.header) + 1 + utf8Bytes(seg.sep);
    if (headerFixed > Math.min(MAX_TABLE_HEADER_BYTES, Math.floor(budget / 2))) {
      for (const line of [seg.header, seg.sep, ...seg.rows]) {
        for (const piece of splitByCodePoints(line, budget)) pushDirect(piece);
      }
      continue;
    }

    const whole = renderTable(seg);
    if (utf8Bytes(whole) <= budget) {
      append(whole);
      continue;
    }

    flush();
    let group: string[] = [];
    let groupBytes = 0;
    const emitGroup = (): void => {
      if (group.length > 0) {
        pushChunk(renderTable({ ...seg, rows: group }));
        group = [];
        groupBytes = 0;
      }
    };

    for (const row of seg.rows) {
      const rowBytes = utf8Bytes(row);
      if (group.length > 0 && headerFixed + groupBytes + 1 + rowBytes > budget) emitGroup();

      if (group.length === 0 && headerFixed + 1 + rowBytes > budget) {
        const pieceBudget = Math.max(1, budget - headerFixed - 1);
        for (const piece of splitByCodePoints(row, pieceBudget)) {
          pushChunk(renderTable({ ...seg, rows: [piece] }));
        }
        continue;
      }

      groupBytes += 1 + rowBytes;
      group.push(row);
    }
    emitGroup();
  }

  flush();
  return chunks.length > 0 ? chunks : [content];
}

/** 单个 markdown 组件最多 4 个表格；超过时拆成多个 element 文本。 */
export function splitMarkdownTables(content: string, maxTablesPerElement: number): string[] {
  if (maxTablesPerElement <= 0) return [content];

  const segments = tokenize(content);
  const parts: string[] = [];
  let current: string[] = [];
  let tableCount = 0;

  const flush = (): void => {
    if (current.length > 0) {
      parts.push(current.join('\n'));
      current = [];
      tableCount = 0;
    }
  };

  for (const seg of segments) {
    if (seg.kind === 'table') {
      if (tableCount >= maxTablesPerElement) flush();
      current.push(renderSegment(seg));
      tableCount++;
    } else {
      current.push(renderSegment(seg));
    }
  }

  flush();
  return parts.length > 0 ? parts : [content];
}

/**
 * 生成最终卡组分片。标题在多卡时加 `(1/N)`。
 * 每次构建卡片测量 JSON UTF-8 字节，超 30KB 则缩小内容预算重试。
 */
export function buildCardChunks(
  color: string,
  title: string,
  content: string,
  maxContentBytes: number = DEFAULT_CONTENT_BYTES,
): CardChunk[] {
  if (utf8Bytes(content) > MAX_INPUT_BYTES) {
    content = `${capUtf8(content, MAX_INPUT_BYTES)}\n\n（内容超过 1MB，已截断；完整内容见终端/Web）`;
  }

  let budget = Math.max(1, maxContentBytes);

  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = paginateMarkdown(content, budget);
    const chunks: CardChunk[] = parts.map((part, index) => ({
      color,
      title: parts.length > 1 ? `${title} (${index + 1}/${parts.length})` : title,
      content: part,
    }));

    const tooLarge = chunks.some(
      chunk => utf8Bytes(JSON.stringify(buildCard2(chunk.color, chunk.title, chunk.content))) > MAX_CARD_BYTES,
    );
    if (!tooLarge) return chunks;
    budget = Math.floor(budget * 0.8);
  }

  const parts = paginateMarkdown(content, Math.max(1, budget));
  return parts.map((part, index) => ({
    color,
    title: parts.length > 1 ? `${title} (${index + 1}/${parts.length})` : title,
    content: part,
  }));
}
