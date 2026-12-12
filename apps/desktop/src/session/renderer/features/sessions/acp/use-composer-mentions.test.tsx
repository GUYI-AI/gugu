// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { LinkedIssue } from '@shared/core/linked-issue';
import type { ContextMentionProvider } from '@gugu/session-ui/react/components';
import type { AcpChatStore } from './acp-chat-store';
import { useComposerMentions } from './use-composer-mentions';

const mocks = vi.hoisted(() => ({
  searchIssues: vi.fn(),
  searchFiles: vi.fn(),
  linked: { provider: 'github', identifier: '1', title: 'Pinned issue', url: 'https://example.test/1' } as const,
  local: { id: 'session', label: 'session', name: 'Other task', kind: 'session' } as const,
}));

vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  asMounted: (store: unknown) => store, getProjectStore: () => undefined, getProjectViewStore: () => undefined,
}));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  asProvisioned: (store: unknown) => store, getSessionPageStore: () => ({ workspaceId: 'work' }),
  getRegisteredSessionData: () => ({ linkedIssue: mocks.linked }),
}));
vi.mock('@renderer/features/integrations/use-connected-issue-providers', () => ({
  useConnectedIssueProviders: () => ({ connectedProviders: ['github'], isProviderUsable: () => true }),
}));
vi.mock('@renderer/lib/chat/local-session-mention-provider', () => ({
  createLocalSessionMentionProvider: () => ({ search: async () => [mocks.local] }),
}));
vi.mock('@renderer/lib/chat/use-session-agent-creation-tools', () => ({
  useSessionAgentCreationTools: () => ({ byEngine: {}, renderMentionIcon: () => null }),
}));
vi.mock('@renderer/lib/chat/use-session-mention-drop', () => ({
  useSessionMentionDrop: () => ({ dataDropTypes: [], onDataDropped: vi.fn() }),
}));
vi.mock('@renderer/lib/ipc', () => ({
  rpc: { issues: { searchIssues: mocks.searchIssues }, search: { searchWorkspaceFiles: mocks.searchFiles } },
}));

it('keeps local sessions, the linked issue and files first, then unique issue search results', async () => {
  const fresh: LinkedIssue = { ...mocks.linked, title: 'Fresh issue', identifier: '2' };
  mocks.searchIssues.mockResolvedValue({ success: true, data: [mocks.linked, fresh, { ...fresh, title: 'Duplicate' }] });
  mocks.searchFiles.mockResolvedValue([{ path: '/workspace/note', filename: 'note' }]);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const store = { sessionId: 'self', projectId: 'project', chatState: { uri: 'self' } } as AcpChatStore;
  let provider: ContextMentionProvider | undefined;
  function Probe() {
    provider = useComposerMentions({
      store, editorApiRef: { current: null }, composerSlot: container,
      attachFiles: async () => {}, translate: (key) => key,
    }).mentionProvider;
    return null;
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => root.render(<Probe />));
    expect((await provider!.search(' issue ')).map(item => item.description ?? item.name))
      .toEqual(['Other task', 'Pinned issue', '/workspace/note', 'Fresh issue']);
    expect(mocks.searchIssues).toHaveBeenCalledWith('github', expect.objectContaining({ searchTerm: 'issue' }));
    expect(mocks.searchFiles).toHaveBeenCalledWith({ workspaceId: 'work', query: ' issue ' });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
