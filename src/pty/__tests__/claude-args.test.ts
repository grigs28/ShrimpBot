import { describe, it, expect } from 'vitest';
import { buildClaudeArgs } from '../claude-args.js';

describe('buildClaudeArgs', () => {
  it('保留 -c，并追加 manual', () => {
    expect(buildClaudeArgs(['-c'])).toEqual(['-c', '--permission-mode', 'manual']);
  });

  it('保留 --resume 及其值', () => {
    expect(buildClaudeArgs(['--resume', 'abc']))
      .toEqual(['--resume', 'abc', '--permission-mode', 'manual']);
    expect(buildClaudeArgs(['--resume=abc']))
      .toEqual(['--resume=abc', '--permission-mode', 'manual']);
  });

  it('显式 permission-mode 不重复追加', () => {
    expect(buildClaudeArgs(['--permission-mode', 'auto']))
      .toEqual(['--permission-mode', 'auto']);
    expect(buildClaudeArgs(['--permission-mode=plan']))
      .toEqual(['--permission-mode=plan']);
  });

  it('过滤 --dangerously-skip-permissions', () => {
    expect(buildClaudeArgs(['--dangerously-skip-permissions', '-c']))
      .toEqual(['-c', '--permission-mode', 'manual']);
  });

  it('其他参数顺序保持不变', () => {
    expect(buildClaudeArgs(['--model', 'x', '-c']))
      .toEqual(['--model', 'x', '-c', '--permission-mode', 'manual']);
  });
});
