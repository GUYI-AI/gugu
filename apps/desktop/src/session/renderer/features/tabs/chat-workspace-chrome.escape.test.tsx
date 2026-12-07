// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PaneLayoutStore } from './pane-layout-store';

vi.mock('../chats/chat-tabs/chat-layouts', () => ({ openPanelItem: vi.fn() }));
vi.mock('@renderer/lib/commands/use-command-provider', () => ({ useCommandProvider: vi.fn() }));
vi.mock('./chat-workspace-new-tab', () => ({ openChatWorkspaceNewTab: vi.fn() }));
vi.mock('./tab-bar', () => ({ TAB_STRIP_NARROW_PX: 320, TabBar: () => null, TabStripShell: () => null }));
vi.mock('@renderer/features/sessions/titlebar-actions', () => ({ TabBarActionRow: () => null }));
vi.mock('@renderer/app/screen-block-context', () => ({ useScreenBlock: () => ({ focused: true }) }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));

const { ChatWorkspaceChrome } = await import('./chat-workspace-chrome');

function pressEscape(target: HTMLElement) {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

it('leaves full tool view for its own Escape and leaves other workspaces and editors alone', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const active = document.body.appendChild(document.createElement('section'));
  active.dataset.chatToolWorkspace = '';
  const parked = active.appendChild(document.createElement('div'));
  const editor = active.appendChild(document.createElement('textarea'));
  const other = document.body.appendChild(document.createElement('section'));
  other.dataset.chatToolWorkspace = '';
  const portalHeads = { chat: document.createElement('div'), tools: document.createElement('div') };
  const setChatToolLayout = vi.fn();
  const layout = { chatWorkspaceMode: 'full', setChatToolLayout } satisfies Pick<PaneLayoutStore, 'chatWorkspaceMode' | 'setChatToolLayout'>;
  try {
    await act(async () => root.render(<ChatWorkspaceChrome layout={layout as unknown as PaneLayoutStore}
      heads={portalHeads} inCells={false} park={{ current: parked }} anchor="--test-chat" composerBox={() => undefined} actions={null} addTab={null} embedded />));
    expect(pressEscape(editor)).toBe(false);
    expect(pressEscape(other)).toBe(false);
    expect(setChatToolLayout).not.toHaveBeenCalled();
    expect(pressEscape(parked)).toBe(true);
    expect(setChatToolLayout).toHaveBeenCalledExactlyOnceWith('split');

    act(() => root.render(null));
    expect(pressEscape(parked)).toBe(false);
    expect(setChatToolLayout).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    active.remove();
    other.remove();
    vi.unstubAllGlobals();
  }
});
