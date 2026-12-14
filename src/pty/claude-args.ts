/**
 * 构造传给 Claude Code 的启动参数。
 *
 * 规则：
 * - 保留 -c / --continue / --resume，让飞书和终端继续使用同一会话；
 * - 没有显式权限模式时追加 --permission-mode manual，保证 A2 审批可触发；
 * - 继续过滤 --dangerously-skip-permissions（bypass 不在本次范围）。
 */
export function buildClaudeArgs(extraArgs: string[]): string[] {
  const kept = extraArgs.filter(arg => arg !== '--dangerously-skip-permissions');
  const hasPermissionMode = kept.some(
    arg => arg === '--permission-mode' || arg.startsWith('--permission-mode='),
  );
  return hasPermissionMode ? kept : [...kept, '--permission-mode', 'manual'];
}
