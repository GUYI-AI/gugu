import { describe, expect, it } from 'vitest';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { agentSupportsPermissionMode } from './agent-payload';

// 档位按腿摆:antigravity 的只读只在聊天面板腿兑现(agy 1.4.0 没有选它的旗标),终端腿的界面不摆。
describe('权限档按腿判定', () => {
  const capabilities = (id: string) => pluginRegistry.get(id)!.capabilities as never;

  it('antigravity 的只读:聊天面板腿有,终端腿没有', () => {
    expect(agentSupportsPermissionMode(capabilities('antigravity'), 'read-only', 'acp')).toBe(true);
    expect(agentSupportsPermissionMode(capabilities('antigravity'), 'read-only', 'tui')).toBe(false);
    expect(agentSupportsPermissionMode(capabilities('antigravity'), 'edit', 'tui')).toBe(true);
  });

  it('没写 legs 的档两条腿都摆', () => {
    expect(agentSupportsPermissionMode(capabilities('claude'), 'read-only', 'tui')).toBe(true);
    expect(agentSupportsPermissionMode(capabilities('claude'), 'read-only', 'acp')).toBe(true);
  });
});
