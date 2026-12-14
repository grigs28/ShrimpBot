import { describe, it, expect } from 'vitest';
import { sanitizeLogField } from '../../logger.js';

describe('sanitizeLogField', () => {
  it('转义 CR/LF/ESC 等控制字符', () => {
    expect(sanitizeLogField('a\nb\rc\x1bd')).toBe('a\\x0ab\\x0dc\\x1bd');
  });

  it('普通文本保持不变', () => {
    expect(sanitizeLogField('normal 文本 123')).toBe('normal 文本 123');
  });
});
