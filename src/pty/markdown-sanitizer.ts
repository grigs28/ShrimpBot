/**
 * 飞书 Markdown 输出净化。
 *
 * Card 2.0 的 markdown 组件会解析飞书控制标签（<at>、<person>、<a>、<font>、
 * <raw> 等）和图片/链接语法。Claude 的输出是不可信内容（可能受代码库/网页
 * 提示注入影响），直接渲染可能导致 @所有人、伪造链接或外链图片。
 *
 * 规则：
 * - 代码围栏内、行内代码内保持原样，不改代码示例；
 * - 围栏外把危险 HTML 标签的 `<` 转义为 `&lt;`，使其按字面显示；
 * - 图片 `![alt](url)` 替换为纯文本，丢弃 URL；
 * - 链接只保留 http/https，其他协议替换为“链接已移除”。
 */

const DANGEROUS_TAGS = 'at|person|a|link|font|text_tag|number_tag|raw|audio|img|iframe|script|style';
const OPEN_TAG = new RegExp(`<(${DANGEROUS_TAGS})\\b`, 'gi');
const CLOSE_TAG = new RegExp(`</(${DANGEROUS_TAGS})>`, 'gi');

function sanitizeText(text: string): string {
  let out = text.replace(OPEN_TAG, '&lt;$1');
  out = out.replace(CLOSE_TAG, '&lt;/$1>');

  // 图片：不加载外链，只保留 alt 文本
  out = out.replace(/!\[([^\]]*)\]\(([^)]*)\)/g, '（图片：$1）');

  // 链接：只允许 http/https
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (full, label: string, url: string) => {
    return /^https?:\/\//i.test(url) ? full : `${label}（链接已移除）`;
  });

  return out;
}

/** 行内代码用反引号分隔；奇数段是代码，保持原样。 */
function sanitizeInline(line: string): string {
  const parts = line.split('`');
  return parts
    .map((part, index) => (index % 2 === 1 ? `\`${part}\`` : sanitizeText(part)))
    .join('');
}

export function sanitizeFeishuMarkdown(content: string): string {
  const lines = content.split('\n');
  const out: string[] = [];
  let fenceMarker: string | null = null;

  for (const line of lines) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (match) {
      out.push(line);
      const marker = match[1]!;
      if (fenceMarker === null) {
        fenceMarker = marker[0]!;
      } else if (marker[0] === fenceMarker) {
        fenceMarker = null;
      }
      continue;
    }

    out.push(fenceMarker ? line : sanitizeInline(line));
  }

  return out.join('\n');
}
