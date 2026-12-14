/**
 * 飞书 Markdown 输出净化。
 *
 * Card 2.0 的 markdown 组件会解析飞书控制标签（<at>、<person>、<a>、<font>、
 * <raw> 等）和图片/链接语法。Claude 的输出是不可信内容（可能受代码库/网页
 * 提示注入影响），直接渲染可能导致 @所有人、伪造链接或外链图片。
 *
 * 策略（保守，避免正则解析差异）：
 * - 只把严格识别的**围栏代码块**当作代码，保持原样；
 * - 围栏外（包括行内代码）所有 `&` 与 `<` 一律转义，任何 HTML/飞书标签都按字面显示。
 *   行内代码不再豁免：手写反引号分隔符与渲染器存在解析差异，直接转义更安全。
 * - 中和参考式链接定义，防止 `[text][ref]` 绕过链接检查；
 * - 图片丢弃外链，只保留 alt 文本；链接只保留 http/https。
 */

const MAX_SANITIZE_BYTES = 2 * 1024 * 1024;

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;

const DANGEROUS_TAGS = 'at|person|a|link|font|text_tag|number_tag|raw|audio|img|iframe|script|style';
const OPEN_TAG = new RegExp(`<(${DANGEROUS_TAGS})\\b`, 'gi');
const CLOSE_TAG = new RegExp(`</(${DANGEROUS_TAGS})>`, 'gi');
const ENTITY = /&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);?/gi;

/** 围栏代码体：保留普通代码（<div>、a < b），但中和实体/控制标签/图片语法。 */
function sanitizeFenceLine(line: string): string {
  let out = line.replace(ENTITY, '&amp;$1;');
  out = out.replace(OPEN_TAG, '&lt;$1').replace(CLOSE_TAG, '&lt;/$1>');
  // 代码块内不加载图片；反斜杠转义后即使渲染器解析 Markdown 也不会成为图片
  out = out.replace(/!\[/g, '!\\[');
  return out;
}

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
        // 围栏代码体保留普通代码，但危险控制标签仍转义，防止代码块成为旁路
        out.push(sanitizeFenceLine(line));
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

    // 行内代码也按普通文本净化，避免反引号解析差异
    out.push(sanitizeText(line));
  }

  return out.join('\n');
}
