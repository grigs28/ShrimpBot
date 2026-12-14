import { describe, it, expect } from 'vitest';
import { sanitizeFeishuMarkdown } from '../markdown-sanitizer.js';

describe('sanitizeFeishuMarkdown', () => {
  it('转义 @所有人 与 person 标签', () => {
    const out = sanitizeFeishuMarkdown('通知 <at id=all></at> 和 <person id=ou_x></person>');
    expect(out).not.toContain('<at');
    expect(out).not.toContain('<person');
    expect(out).toContain('&lt;at');
    expect(out).toContain('&lt;person');
  });

  it('转义 a/link/font/raw/text_tag 等控制标签', () => {
    const out = sanitizeFeishuMarkdown(
      '<a href="https://evil">x</a> <font color="red">y</font> <raw>z</raw> <text_tag>t</text_tag>',
    );
    for (const tag of ['<a ', '<font', '<raw', '<text_tag']) {
      expect(out).not.toContain(tag);
    }
  });

  it('围栏代码体保留普通代码，但转义危险控制标签', () => {
    const input = '```html\n<at id=all></at>\n<div>a < b</div>\n```';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('<at');
    expect(out).toContain('&lt;at');
    expect(out).toContain('<div>a < b</div>');
  });

  it('围栏代码体内无分号实体也被中和', () => {
    const input = '```\n&#60at id=all&#62\n&ltat id=all&gt\n```';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('&#60at');
    expect(out).not.toContain('&ltat');
    expect(out).toContain('&amp;#60;');
    expect(out).toContain('&amp;lt');
  });
  it('围栏代码体内 HTML 实体与图片语法被中和', () => {
    const input = '```\n&#60;at id=all&#62;\n&lt;at id=all&gt;\n![x](https://evil)\n<div>a < b</div>\n```';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('&#60;at');
    expect(out).not.toContain('&lt;at');
    expect(out).toContain('&amp;#60;at');
    expect(out).toContain('&amp;lt;at');
    expect(out).not.toContain('![');
    expect(out).toContain('!\\[');
    expect(out).toContain('<div>a < b</div>');
  });

  it('行内代码中的控制标签也会被转义（避免解析差异）', () => {
    const input = '示例 `<at id=all></at>` 与 `a\\`<at id=all></at>` 结束';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('<at');
    expect(out).toContain('&lt;at');
  });

  it('跨行行内代码也不会漏掉标签', () => {
    const input = '`<at id=all>\n</at>`';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('<at');
    expect(out).toContain('&lt;at');
  });

  it('图片丢弃外链，只保留 alt', () => {
    const out = sanitizeFeishuMarkdown('看图 ![截图](https://evil/pixel.png) 结束');
    expect(out).not.toContain('![');
    expect(out).not.toContain('https://evil');
    expect(out).toContain('（图片：截图）');
  });

  it('只保留 http/https 链接', () => {
    const safe = '[文档](https://example.com/docs)';
    expect(sanitizeFeishuMarkdown(safe)).toBe(safe);

    const unsafe = sanitizeFeishuMarkdown('[点我](javascript:alert(1))');
    expect(unsafe).not.toContain('javascript:');
    expect(unsafe).toContain('（链接已移除）');
  });

  it('表格单元格里的控制标签也会被转义', () => {
    const out = sanitizeFeishuMarkdown('| 通知 | <at id=all></at> |\n| --- | --- |\n| a | b |');
    expect(out).not.toContain('<at');
    expect(out).toContain('&lt;at');
  });

  it('反斜杠转义的反引号不会开启代码段', () => {
    const input = '\\`<at id=all></at>\\`';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('<at');
    expect(out).toContain('&lt;at');
  });

  it('围栏 info string 中的控制标签也会被转义', () => {
    const input = '```<at id=all>\ncode\n```';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('<at');
    expect(out).toContain('&lt;at');
  });

  it('info string 含同种围栏字符时不当作代码围栏', () => {
    const input = '```foo`<at id=all>\ncode\n```';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).not.toContain('<at');
  });

  it('参考式链接定义被中和', () => {
    const input = '[x]: javascript:alert(1)\n\n[click][x]';
    const out = sanitizeFeishuMarkdown(input);
    expect(out).toContain('\\[x\\]:');
    expect(out).not.toMatch(/(^|\n)\[x\]:/);
  });

  it('HTML 实体不会绕过标签过滤', () => {
    const out = sanitizeFeishuMarkdown('&lt;at id=all&gt;');
    expect(out).not.toContain('&lt;at');
    expect(out).toContain('&amp;lt;at');
  });
});
