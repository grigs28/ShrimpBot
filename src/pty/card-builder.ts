/**
 * 飞书 Card JSON 2.0 构建与 UTF-8 字节分页。
 *
 * 这里的函数都是纯函数，不依赖飞书 SDK，便于单测。
 * 分页目标：单张卡片 JSON（含 header/JSON 转义）不超过 30KB。
 */

export interface CardChunk {
  color: string;
  title: string;
  content: string;
}

const DEFAULT_CONTENT_BYTES = 24 * 1024;
const MAX_CARD_BYTES = 30 * 1024;

const FENCE_START = /^\s*(`{3,}|~{3,})(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|[\s\-:|]+\|\s*$/;

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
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
  const close = seg.closed || forceClose ? `\n${seg.marker}` : '';
  return `${seg.marker}${seg.lang}\n${seg.body.join('\n')}${close}`;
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
      const marker = fenceMatch[1]!;
      const lang = (fenceMatch[2] ?? '').trim();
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

function splitByCodePoints(line: string, maxBytes: number): string[] {
  const budget = Math.max(1, maxBytes);
  const out: string[] = [];
  let current = '';
  for (const ch of line) {
    if (utf8Bytes(current + ch) > budget) {
      if (current) out.push(current);
      current = ch;
    } else {
      current += ch;
    }
  }
  if (current) out.push(current);
  return out.length > 0 ? out : [''];
}

/**
 * 按 UTF-8 字节分页：
 * - 代码围栏跨页时自动闭合/重开；
 * - 表格跨页时重复表头与分隔行；
 * - 超长单行按 Unicode 码点硬切。
 */
export function paginateMarkdown(content: string, maxBytes: number): string[] {
  const budget = Math.max(1, maxBytes);
  const segments = tokenize(content);
  const chunks: string[] = [];

  let current = '';
  let currentBytes = 0;

  const flush = (): void => {
    if (current.length > 0) {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    }
  };

  const append = (text: string): void => {
    if (text.length === 0 && current.length === 0) return;
    const add = current.length > 0 ? utf8Bytes(text) + 1 : utf8Bytes(text);
    if (current.length > 0 && currentBytes + add > budget) flush();
    current = current.length > 0 ? `${current}\n${text}` : text;
    currentBytes = utf8Bytes(current);
  };

  const pushDirect = (text: string): void => {
    flush();
    chunks.push(text);
  };

  for (const seg of segments) {
    if (seg.kind === 'text') {
      for (const line of seg.lines) {
        if (utf8Bytes(line) > budget) {
          for (const piece of splitByCodePoints(line, budget)) pushDirect(piece);
        } else {
          append(line);
        }
      }
      continue;
    }

    if (seg.kind === 'fence') {
      const rendered = renderFence(seg, true);
      if (utf8Bytes(rendered) <= budget) {
        append(rendered);
        continue;
      }

      flush();
      const overhead = utf8Bytes(`${seg.marker}${seg.lang}\n\n${seg.marker}`);
      let group: string[] = [];

      for (const line of seg.body) {
        if (utf8Bytes(line) + overhead > budget) {
          if (group.length > 0) {
            chunks.push(renderFence({ ...seg, body: group }, true));
            group = [];
          }
          for (const piece of splitByCodePoints(line, Math.max(1, budget - overhead))) {
            chunks.push(renderFence({ ...seg, body: [piece] }, true));
          }
          continue;
        }

        const candidate = [...group, line];
        if (utf8Bytes(renderFence({ ...seg, body: candidate }, true)) > budget && group.length > 0) {
          chunks.push(renderFence({ ...seg, body: group }, true));
          group = [];
        }
        group.push(line);
      }

      if (group.length > 0) chunks.push(renderFence({ ...seg, body: group }, true));
      continue;
    }

    const rendered = renderTable(seg);
    if (utf8Bytes(rendered) <= budget) {
      append(rendered);
      continue;
    }

    flush();
    let group: string[] = [];
    for (const row of seg.rows) {
      const candidate = [...group, row];
      if (utf8Bytes(renderTable({ ...seg, rows: candidate })) > budget && group.length > 0) {
        chunks.push(renderTable({ ...seg, rows: group }));
        group = [];
      }
      group.push(row);
    }
    if (group.length > 0) chunks.push(renderTable({ ...seg, rows: group }));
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
