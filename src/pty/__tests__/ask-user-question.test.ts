import { describe, it, expect } from 'vitest';
import {
  formatQuestionCard,
  resolveOptionAnswer,
  parseNewCommand,
  type AskQuestion,
} from '../ask-user-question.js';

const single: AskQuestion[] = [{
  question: '选哪个？',
  options: [{ label: '选项 A' }, { label: '选项 B', description: '说明' }],
}];

const multi: AskQuestion[] = [
  { question: '第一题？', options: [{ label: 'A1' }, { label: 'A2' }] },
  { question: '第二题？', options: [{ label: 'B1' }, { label: 'B2' }] },
];

describe('formatQuestionCard', () => {
  it('单问题显示编号选项和 /new 提示', () => {
    const text = formatQuestionCard(single, 0);
    expect(text).toContain('请选择');
    expect(text).toContain('1. 选项 A');
    expect(text).toContain('2. 选项 B - 说明');
    expect(text).toContain('/new');
  });

  it('多问题显示当前题号', () => {
    expect(formatQuestionCard(multi, 0)).toContain('问题 1/2');
    expect(formatQuestionCard(multi, 1)).toContain('问题 2/2');
    expect(formatQuestionCard(multi, 1)).toContain('B1');
    expect(formatQuestionCard(multi, 1)).not.toContain('A1');
  });
});

describe('resolveOptionAnswer', () => {
  it('数字映射到 label', () => {
    expect(resolveOptionAnswer('1', multi[0])).toBe('A1');
    expect(resolveOptionAnswer('2', multi[0])).toBe('A2');
  });

  it('选项名精确匹配', () => {
    expect(resolveOptionAnswer('A2', multi[0])).toBe('A2');
  });

  it('越界/自由文本返回 null', () => {
    expect(resolveOptionAnswer('9', multi[0])).toBeNull();
    expect(resolveOptionAnswer('我自己写', multi[0])).toBeNull();
  });
});

describe('parseNewCommand', () => {
  it('/new 与 !! 解析为新消息', () => {
    expect(parseNewCommand('/new 你好')).toEqual({ isNew: true, payload: '你好' });
    expect(parseNewCommand('!! 重启服务')).toEqual({ isNew: true, payload: '重启服务' });
  });

  it('普通文本原样返回', () => {
    expect(parseNewCommand('1')).toEqual({ isNew: false, payload: '1' });
  });
});
