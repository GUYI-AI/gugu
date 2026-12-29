import { act, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { i18n } from '@/i18n';
import { followRendererSession } from '@/lib/replica';
import { publishChatSummaries } from '@/lib/chatSummariesBridge';
import { sharedAppPackages } from '@/components/appBundle/packageReplicas';
import { ChatPanes, ChatTabChip } from '@renderer/features/chats/chat-tabs/chat-panes';
import { chatLayoutOf, closeChatTab } from '@renderer/features/chats/chat-tabs/chat-layouts';
import { installSessionTabViews } from '@renderer/features/sessions/session-tab-views';
import { installedApps } from '@renderer/features/apps/installed-apps';
import { EXTENSION_API_VERSION, parseExtensionManifest } from '@shared/extensions/manifest';
import { answerRest } from '../../../../../../../tests/support/answerRest';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import '@renderer/index.css';
import '@/styles/tokens.css';

const fixture = vi.hoisted(() => ({ open: vi.fn(async () => {}), files: new Map<string, string>() }));
vi.mock('@/lib/guguLinks', async original => ({ ...await original<object>(), openLinkTarget: fixture.open }));
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>();
  const browser = { registerSession: async () => ({ success: false }), unregisterSession: async () => {}, setActiveBrowser: async () => {} };
  return { ...actual, rpc: new Proxy(actual.rpc, { get: (target, key) => key === 'browser' ? browser : Reflect.get(target, key) }) };
});
vi.mock('@/components/appSlot/hereHost', () => ({ HERE_HOST: 'local', LISTED_HOST: 'local' }));
vi.mock('@/components/appSlot/appsHere', () => ({ appsHere: {
  appInChat: async ({ extensionId, existingOnly }: { extensionId: string; existingOnly?: boolean }) => {
    if (extensionId === 'code-reincarnation' && !existingOnly) throw new Error('Discovery must not open the named App');
    const itemId = fixture.files.get(extensionId);
    return { success: true, data: { files: itemId ? [{ itemId }] : [] } };
  },
} }));
vi.mock('@renderer/features/chats/owned-agent-chat-boundary', () => ({
  OwnedAgentChatBoundary: ({ children }: { children: ReactNode }) => children,
}));

answerRest({ messages_view: () => [] });

it.each([true, false])('New tab offers the existing named file (present: %s)', async (present) => {
  await i18n.changeLanguage('zh-CN');
  await page.viewport(1240, 640);
  const chatId = present ? 'existing-chat-file' : 'absent-chat-file';
  const theme = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = 'light';
  const name = '輪廻転生';
  const manifest = (id: string, label: string, chatFile?: string) => parseExtensionManifest({
    id, name: label, version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', entry: 'index.html',
    contributes: { tabs: [{ name: 'main', title: label, opensFiles: { chat: [`.${id}.json`] }, ...(chatFile ? { chatFile } : {}) }] },
  });
  followRendererSession('SIGNED_IN', 'user-1'); // whom renderWithAppProviders signs in
  installedApps.set(['local'], { extensions: [manifest('board', '任务看板'), manifest('code-reincarnation', name, name + '.code-reincarnation.json')], invalid: [] } as never);
  sharedAppPackages.set([chatId], []);
  publishChatSummaries([{ id: chatId, kind: 'group', first_unread: null, calls: 0 }]);
  fixture.files.clear();
  fixture.files.set('board', 'board-file');
  if (present) fixture.files.set('code-reincarnation', 'named-file');
  const before = [...fixture.files];
  const view = createReactHarness();
  view.container.className = 'emlight gugu-skin';
  view.container.style.cssText = 'position:fixed;inset:0';
  installSessionTabViews();
  const layout = chatLayoutOf(chatId);
  try {
    await renderWithAppProviders(view, <ChatPanes chatId={chatId} actionsSlot={null} body={<div>测试群的消息</div>}
      chip={({ tab, host }) => <ChatTabChip tab={tab} host={host} label="群文件测试" menu={null} focused />} />);
    await act(() => userEvent.click(page.getByRole('button', { name: '显示标签页' })));
    await expect.element(page.getByRole('button', { name: '任务看板', exact: true })).toBeVisible();
    const tile = page.getByRole('button', { name, exact: true });
    expect(tile.elements()).toHaveLength(present ? 1 : 0);
    expect([...fixture.files]).toEqual(before);
    if (present) {
      await act(() => userEvent.click(tile));
      expect(fixture.open).toHaveBeenCalledWith({ kind: 'file', itemId: 'named-file' }, { from: { chatId, tabId: expect.any(String) }, intent: 'navigate' });
    }
  } finally {
    await act(() => {
      for (const { pane } of layout.groups) for (const tab of [...pane.resolvedTabs]) if (tab.kind !== 'chat') closeChatTab(chatId, tab.tabId);
    });
    view.cleanup();
    publishChatSummaries([]);
    installedApps.set(['local'], { extensions: [], invalid: [] } as never);
    followRendererSession('SIGNED_OUT', null);
    fixture.open.mockClear();
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }
});
