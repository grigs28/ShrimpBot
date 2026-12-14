/**
 * AskUserQuestion 卡片文案与回答解析（纯函数，便于单测）。
 *
 * 多问题时逐题展示：每次只显示当前题，回答后进入下一题。
 * `/new <内容>` 用于取消挂起并发送新消息；普通文本作为 Other 自由回答。
 */

export interface AskQuestionOption {
  label?: string;
  description?: string;
}

export interface AskQuestion {
  question?: string;
  header?: string;
  options?: AskQuestionOption[];
}

export function formatQuestionCard(questions: AskQuestion[], index: number): string {
  const question = questions[index] || {};
  const total = questions.length;
  const lines: string[] = [];
  lines.push(total > 1
    ? `🟡 问题 ${index + 1}/${total}（回复编号或选项名）`
    : '🟡 请选择（回复编号或选项名）');
  if (question.question) lines.push(String(question.question));
  (question.options || []).forEach((option, i) => {
    const label = option?.label != null ? String(option.label) : '';
    lines.push(`${i + 1}. ${label}${option?.description ? ' - ' + option.description : ''}`);
  });
  lines.push('发新消息请用 /new <内容>');
  return lines.join('\n');
}

/** 数字或选项名 → label；其他文本返回 null（交给 Other 自由回答判断）。 */
export function resolveOptionAnswer(text: string, question: AskQuestion | undefined): string | null {
  const options = question?.options || [];
  const trimmed = text.trim();

  if (/^\d+$/.test(trimmed)) {
    const index = parseInt(trimmed, 10) - 1;
    const option = options[index];
    return option?.label != null ? String(option.label) : null;
  }

  const match = options.find(option => option?.label === trimmed);
  return match?.label != null ? String(match.label) : null;
}

/** `/new 内容` 或 `!! 内容` → 新消息；否则原样返回。 */
export function parseNewCommand(text: string): { isNew: boolean; payload: string } {
  const match = /^\s*(?:\/new|!!)\s+([\s\S]+)$/i.exec(text);
  if (match) return { isNew: true, payload: match[1]!.trim() };
  return { isNew: false, payload: text };
}
