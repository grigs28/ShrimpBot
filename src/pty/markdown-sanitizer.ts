/**
 * 飞书 Markdown 输出净化。
 *
 * Card 2.0 的 markdown 组件会解析飞书控制标签（<at>、<person>、<a>、<font>、
 * <raw> 等）和图片/链接语法。Claude 的输出是不可信内容（可能受代码库/网页
 * 提示注入影响），直接渲染可能导致 @所有人、伪造链接或外链图片。
 *
 * 策略（保守，避免正则解析差异）：
 * - 只把严格识别的代码围栏 / 行内代码当作代码，保持原样；
 * - 代码外所有 `&` 与 `<` 一律转义，任何 HTML/飞书标签都按字面显示；
 * - 中和参考式链接定义，防止 `[text][ref]` 绕过链接检查；
 * - 图片丢弃外链，只保留 alt 文本；链接只保留 http/https。
 */

const MAX_SANITIZE_BYTES = 2 * 1024 * 1024;
const MAX_INLINE_CODE_SEARCH = 8192;

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;

function capByCodePoints(text: string, maxBytes: number): string {
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

function countRun(text: string, start: number, ch: string): number {
  let length = 0;
  while (start + length < text.length && text[start + length] === ch) length++;
  return length;
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++;
  return backslashes % 2 === 1;
}

function findClosingRun(text: string, start: number, ch: string, length: number): number {
  const limit = Math.min(text.length, start + MAX_INLINE_CODE_SEARCH);
  let i = start;
  while (i < limit) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === ch) {
      const run = countRun(text, i, ch);
      if (run === length && !isEscaped(text, i)) return i;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

/** 按行内代码切分；只有严格配对的反引号 run 才算代码。 */
function splitInlineCode(line: string): Array<{ text: string; code: boolean }> {
  const segments: Array<{ text: string; code: boolean }> = [];
  let i = 0;
  let textStart = 0;

  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line[i] === '`') {
      const run = countRun(line, i, '`');
      const close = findClosingRun(line, i + run, '`', run);
      if (close !== -1) {
        if (i > textStart) segments.push({ text: line.slice(textStart, i), code: false });
        segments.push({ text: line.slice(i, close + run), code: true });
        i = close + run;
        textStart = i;
        continue;
      }
      i += run;
      continue;
    }
    i++;
  }

  if (textStart < line.length) segments.push({ text: line.slice(textStart), code: false });
  return segments;
}

function sanitizeText(text: string): string {
  // & 先转义，避免 &lt; / &#60; 等实体绕过；< 再转义，禁用所有 HTML/飞书标签
  let out = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

  // 参考式链接/图片定义：转义方括号，避免 [text][ref] 解析
  out = out.replace(/^( {0,3})\[([^\]]+)\]:/, '$1\\[$2\\]:');

  // 图片：丢弃 URL，只保留 alt
  out = out.replace(/!\[([^\]]*)\]\(([^)]*)\)/g, '（图片：$1）');
  out = out.replace(/!\[([^\]]*)\]\[([^\]]*)\]/g, '（图片：$1）');

  // 行内链接：只保留 http/https
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (full, label: string, url: string) => {
    return /^https?:\/\//i.test(url) ? full : `${label}（链接已移除）`;
  });

  return out;
}

function sanitizeInline(line: string): string {
  return splitInlineCode(line)
    .map(segment => (segment.code ? segment.text : sanitizeText(segment.text)))
    .join('');
}

export function sanitizeFeishuMarkdown(content: string): string {
  if (Buffer.byteLength(content, 'utf8') > MAX_SANITIZE_BYTES) {
    content = `${capByCodePoints(content, MAX_SANITIZE_BYTES)}\n\n（内容超过 2MB，已截断）`;
  }

  const lines = content.split('\n');
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;

  for (const line of lines) {
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) {
        out.push(line);
        fence = null;
      } else {
        // 代码体保持原样
        out.push(line);
      }
      continue;
    }

    const open = FENCE_OPEN.exec(line);
    if (open) {
      const marker = open[2]!;
      const char = marker[0]!;
      const info = open[3] ?? '';

      // info string 含同种围栏字符 → 不当作代码围栏，按普通文本净化
      if (!info.includes(char)) {
        const safeInfo = info.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        out.push(`${open[1]}${marker}${safeInfo}`);
        fence = { char, length: marker.length };
        continue;
      }
    }

    out.push(sanitizeInline(line));
  }

  return out.join('\n');
}
