import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ source: {} as Record<string, unknown> }));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({ getSessionView: () => ({ paneLayout: {} }) }));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: { get: () => ({ sessions: new Map([['s1', { data: mocks.source }]]) }) },
}));
vi.mock('./view/session-pane-policy', () => ({ activeChatSessionId: () => 's1', sessionConversationTabId: vi.fn() }));
vi.mock('@renderer/lib/stores/agent-replicas', () => ({ agentMetadata: {} }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: {} }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }));

import { canStartSideSession } from './start-side-session';

it.each([
  ['a chat session the agent has opened', { runtime: 'acp', providerSessionId: 'p1' }, true],
  ['a chat session not opened yet', { runtime: 'acp', providerSessionId: null }, false],
  ['a terminal session', { runtime: 'pty', providerSessionId: 'p1' }, false],
  ['a terminal session with no provider session', { runtime: 'pty', providerSessionId: null }, false],
])('offers a side chat from %s: %s', (_name, source, offered) => {
  mocks.source = { id: 's1', providerId: 'opencode', ...source };
  expect(canStartSideSession('project', 'page')).toBe(offered);
});
