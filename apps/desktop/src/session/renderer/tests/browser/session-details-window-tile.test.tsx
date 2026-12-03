import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { ScreenBlockContext } from '@renderer/app/screen-block-context';
import { auxWindows } from '@renderer/app/aux-windows';
import { i18n } from '@/i18n';
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider';
import '@renderer/index.css';
import '@/styles/tokens.css';

// The details page of an agent's conversation, in the main window and in a window of its own (ScreenBlockContext.windowId):
// popping out again from inside the window is not an action, so the tile is not there; back to the main window = close it.
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useSessionViewContext: () => ({ projectId: 'p1' }),
  useWorkspaceViewModel: () => ({ paneLayout: { openBeside: () => undefined } }),
}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => {
  const store = { data: { title: '小菜', providerId: 'codex', createdAt: 0, isPinned: false, isPinnedToSidebar: false } };
  return {
    sessionRegistry: {
      get: () => ({ sessions: new Map([['s1', store]]) }),
      allSessions: () => new Map([['s1', store]]),
    },
  };
});
vi.mock('@renderer/features/sessions/view/session-actions', () => ({ useSessionTabCommands: () => [] }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => undefined } }));
vi.mock('@renderer/features/live-window/LiveWindowDetailsCard', () => ({ LiveWindowDetailsCard: () => null }));
vi.mock('@/lib/chatSummariesBridge', async (original) => ({ ...(await original<object>()), agentChatOf: () => null, setChatRowNotificationLevel: async () => undefined, useChatSummaries: () => undefined }));
vi.mock('@/hooks/useShownAgentName', () => ({ useShownAgentName: ({ name }: { name: string }) => name }));
vi.mock('@/lib/avatarIdentity', async (original) => ({ ...(await original<object>()), useAvatarIdentity: () => null }));

const { TabContent } = await import('@renderer/features/sessions/session-details-tab-view');

let harness: ReturnType<typeof createReactHarness> | undefined;
afterEach(() => {
  harness?.cleanup();
  harness = undefined;
  for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
});

const props = { host: { resolvedTabs: [{ kind: 'session-details', isActive: true, resource: { state: { sessionId: 's1' } } }] } } as unknown as TabContentProps;

async function mount(windowId?: string) {
  await i18n.changeLanguage('zh-CN');
  harness = createReactHarness();
  harness.container.classList.add('emlight', 'gugu-skin');
  await harness.render(
    <ScreenBlockContext.Provider value={{ blockId: null, focused: true, multi: false, windowId }}>
      <TabContent {...props} />
    </ScreenBlockContext.Provider>
  );
}

it('offers 单独成窗 on the main screen', async () => {
  await mount();
  await expect.element(page.getByTestId('session-details-window')).toHaveTextContent('单独成窗');
  await page.getByTestId('session-details-window').click();
  expect(auxWindows.windowOfSession('s1')?.content).toEqual({ kind: 'session', projectId: 'p1', sessionId: 's1' });
});

it('has no window tile inside a window of its own: three tiles, nothing to pop out again', async () => {
  const windowId = auxWindows.add({ kind: 'session', projectId: 'p1', sessionId: 's1' });
  await mount(windowId);
  await expect.element(page.getByTestId('session-details-search')).toBeVisible();
  expect(page.getByTestId('session-details-window').query()).toBeNull();
  expect([...document.querySelectorAll('[data-testid^="session-details-"]')].map((tile) => tile.getAttribute('data-testid'))
    .filter((id) => ['session-details-search', 'session-details-files', 'session-details-apps', 'session-details-window'].includes(id!)))
    .toEqual(['session-details-search', 'session-details-files', 'session-details-apps']);
});
