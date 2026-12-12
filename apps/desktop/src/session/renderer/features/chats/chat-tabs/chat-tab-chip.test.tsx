// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ChatWorkspaceTabContext } from '@renderer/features/tabs/chat-workspace-context';
import type { TabHost } from '@renderer/features/tabs/core/tab-host';
import type { ResolvedTab } from '@renderer/features/tabs/core/tab-provider';
import type { PaneLayoutStore } from '@renderer/features/tabs/pane-layout-store';

vi.mock('../owned-agent-chat-boundary', () => ({ OwnedAgentChatBoundary: () => null }));
vi.mock('./chat-layouts', () => ({ chatLayoutOf: vi.fn() }));
vi.mock('./chat-tab-providers', () => ({ CHAT_TAB_KIND: 'chat', ChatTabHostContext: null }));
vi.mock('@renderer/app/screen-layout', () => ({ screenLayout: {} }));
vi.mock('@renderer/app/screen-layout-actions', () => ({ openChatTabInWindow: vi.fn(), revealTabWindow: vi.fn() }));
vi.mock('@renderer/features/tabs/pane-tree-view', () => ({ PaneTreeView: () => null }));
vi.mock('@renderer/features/tabs/pane-content', () => ({ PaneContent: () => null }));
vi.mock('@renderer/features/tabs/chat-workspace-new-tab', () => ({ ChatWorkspaceNewTab: () => null }));
vi.mock('@renderer/features/sessions/tab-bar-actions', () => ({ SplitPaneHotkey: () => null, TabBarAddMenu: () => null }));

const { ChatTabChip } = await import('./chat-panes');

it('returns from full tool view to the conversation with either activation key', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const tab: ResolvedTab = { tabId: 'chat-tab', kind: 'chat', isActive: false, resource: { dispose() {} } };
  const pane = { setActiveTab: vi.fn() } satisfies Pick<TabHost, 'setActiveTab'>;
  const layout = { showChatWorkspaceConversation: vi.fn() } satisfies Pick<PaneLayoutStore, 'showChatWorkspaceConversation'>;
  try {
    await act(async () => root.render(<ChatWorkspaceTabContext.Provider value={{ role: 'conversation', layout: layout as unknown as PaneLayoutStore }}>
      <ChatTabChip tab={tab} host={pane as unknown as TabHost} focused label="Conversation" menu={null} />
    </ChatWorkspaceTabContext.Provider>));
    const chip = host.querySelector<HTMLElement>('[data-chat-workspace-conversation-tab] [role="button"]')!;
    expect(chip.textContent).toContain('Conversation');
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => { chip.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(press('ArrowRight')).toBe(false);
    expect(layout.showChatWorkspaceConversation).not.toHaveBeenCalled();
    expect(press('Enter')).toBe(true);
    expect(press(' ')).toBe(true);
    expect(layout.showChatWorkspaceConversation).toHaveBeenCalledTimes(2);
    expect(pane.setActiveTab).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
