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

  it('超长围栏 info-string 被截断，不放大输出', () => {
    const input = '```' + 'x'.repeat(100000) + '\ncode\n```';
    const chunks = paginateMarkdown(input, 24000);
    const total = chunks.reduce((n, c) => n + bytes(c), 0);
    expect(total).toBeLessThan(30000);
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

  it('超过 1MB 的输入有明确提示', () => {
    const input = '中'.repeat(400000); // ~1.2MB UTF-8
    const chunks = buildCardChunks('green', 't', input, 24000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.at(-1)!.content).toContain('内容超过 1MB');
  });
});
