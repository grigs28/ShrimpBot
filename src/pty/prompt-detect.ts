/**
 * 从 Claude TUI 文本中识别问句/选项/权限提示。
 *
 * 两类判断必须分开：
 * - looksLikeQuestion：用于“这条飞书消息是不是新问题”，只看最后一行，避免长正文误判；
 * - hasSelectionIntent/containsNumberedOptions：用于“Claude 是否在等选项回答”，
 *   看尾部 30 行，避免编号选项被漏判后走入自动 yes。
 */

/** 路由用：最后一行是问句/明确选择指令。 */
export function looksLikeQuestion(text: string): boolean {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const lastLine = lines.length > 0 ? lines[lines.length - 1]! : '';
  return /[？?]\s*$/.test(lastLine)
    || /请选择|请回复编号|选一个|选哪个|pick|choose|select/i.test(lastLine);
}

/** 选项检测用：尾部区域存在问句或选择意图。 */
export function hasSelectionIntent(text: string): boolean {
  const region = text.split('\n').slice(-30).join('\n');
  return /[？?][\s│|]*$/m.test(region)
    || /请选择|请回复编号|选一个|选哪个|pick|choose|select/i.test(region);
}

/** 尾部 30 行至少有 2 个编号项，且有选择意图。 */
export function containsNumberedOptions(text: string): boolean {
  if (!hasSelectionIntent(text)) return false;
  const lines = text.split('\n').slice(-30);
  let count = 0;
  for (const line of lines) {
    const cleaned = line.replace(/^\|\s*/, '').replace(/\s*\|$/, '').trim();
    if (/^\d{1,2}[.)]\s+/.test(cleaned) || /^[(（]\d{1,2}[)）]\s+/.test(cleaned)) count++;
  }
  return count >= 2;
}

/** 明确的人类审批 yes/no 提示；自动 yes 只允许这种。 */
export function isExplicitYesNoPrompt(text: string): boolean {
  const region = text.split('\n').slice(-15).join('\n');
  return /\[y\/n\]|\(yes\/no\)|\(y\/n\)|needs?\s+your\s+permission|allow\s+(this\s+)?tool|requires approval/i.test(region);
}
