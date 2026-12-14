import { describe, it, expect } from 'vitest';
import {
  looksLikeQuestion,
  hasSelectionIntent,
  containsNumberedOptions,
  isExplicitYesNoPrompt,
} from '../prompt-detect.js';

describe('looksLikeQuestion', () => {
  it('最后一行是问句 → true', () => {
    expect(looksLikeQuestion('解释很长。\n好了？')).toBe(true);
  });

  it('只有正文中间有问号 → false', () => {
    expect(looksLikeQuestion('为什么？\n这是解释。\n结束。')).toBe(false);
  });

  it('选项回答 "1" 不是问句', () => {
    expect(looksLikeQuestion('1')).toBe(false);
  });
});

describe('hasSelectionIntent', () => {
  it('尾部有问号 → true', () => {
    expect(hasSelectionIntent('1. A\n2. B\n请选择？')).toBe(true);
  });

  it('尾部有选择指令 → true', () => {
    expect(hasSelectionIntent('请选择：\n1. A\n2. B')).toBe(true);
  });

  it('解释性编号列表没有选择意图 → false', () => {
    expect(hasSelectionIntent('步骤：\n1. 第一步\n2. 第二步\n完成。')).toBe(false);
  });
});

describe('containsNumberedOptions', () => {
  it('识别编号选项', () => {
    expect(containsNumberedOptions('请选择：\n1. A\n2. B')).toBe(true);
  });

  it('解释性编号列表不识别为选项', () => {
    expect(containsNumberedOptions('步骤：\n1. 第一步\n2. 第二步\n完成。')).toBe(false);
  });

  it('最后一行不是问句，但尾部有选择意图，仍识别', () => {
    expect(containsNumberedOptions('请选择：\n1. A\n2. B\n回复编号')).toBe(true);
  });
});

describe('isExplicitYesNoPrompt', () => {
  it('明确 yes/no 提示 → true', () => {
    expect(isExplicitYesNoPrompt('Do you want to proceed? [y/n]')).toBe(true);
    expect(isExplicitYesNoPrompt('Claude needs your permission to use Bash')).toBe(true);
  });

  it('普通问句 → false', () => {
    expect(isExplicitYesNoPrompt('Do you want to proceed?')).toBe(false);
  });
});
