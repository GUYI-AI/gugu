import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Workspace } from '@renderer/app/workspace';
import { screenLayout } from '@renderer/app/screen-layout';
import { setupNavigationGuards } from '@renderer/app/view-registry';
import { leaveSessionView } from '@renderer/features/sessions/leave-session-view';
import { WorkspaceLayoutContextProvider } from '@renderer/lib/layout/layout-provider';
import { appState } from '@renderer/lib/stores/app-state';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerMainCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://127.0.0.1:9', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@renderer/lib/hooks/useTheme', () => ({ useTheme: () => ({ theme: 'system', setTheme: () => {} }) }));
vi.mock('@renderer/features/remote-hosts/workspace/machine-session-wiring', () => ({ ensureMachineSessionWiring: () => {} }));
vi.mock('@renderer/features/remote-hosts/workspace/machine-workspace-backend', () => ({ ensureMachineWorkspaceBackend: () => {} }));
vi.mock('@/store/devicesContext', async (original) => ({ ...(await original<object>()), useDevicesStore: () => ({ devices: [] }) }));

let harness: ReturnType<typeof createReactHarness>;
afterEach(() => {
  harness?.cleanup();
  screenLayout.replaceWith(null);
  appState.navigation.navigate('screen');
  delete document.documentElement.dataset.theme;
});

it.each([
  ['en-US', 'light'],
  ['en-US', 'dark'],
  ['zh-CN', 'light'],
  ['zh-CN', 'dark'],
] as const)('shows the existing empty workspace after archiving the only agent (%s %s)', async (locale, theme) => {
  await page.viewport(1120, 700);
  await i18n.changeLanguage(locale);
  document.documentElement.dataset.theme = theme;
  setupNavigationGuards();
  const shown = { kind: 'session', projectId: 'fixture-project', sessionId: 'fixture-agent' } as const;
  screenLayout.show(shown);
  appState.navigation.navigate('session', { projectId: shown.projectId, sessionId: shown.sessionId });
  harness = createReactHarness();
  harness.container.className = `gugu-skin ${theme === 'dark' ? 'emdark' : 'emlight'}`;
  harness.container.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;background:var(--bg)';
  await renderWithAppProviders(harness,
    <SessionLocalizationProvider><WorkspaceLayoutContextProvider><Workspace /></WorkspaceLayoutContextProvider></SessionLocalizationProvider>,
    { contacts: {}, chat: { chats: [] } });
  expect(screenLayout.sessions.map(({ sessionId }) => sessionId)).toEqual([shown.sessionId]);

  // The completion callback and the host archive event both call this function.
  await act(async () => leaveSessionView(shown.sessionId));
  const phase = import.meta.env.VITE_Q1369_CAPTURE;
  if (phase) await page.screenshot({ element: harness.container, path: `__screenshots__/archive-empty/${phase}-${locale}-${theme}.png`, animations: 'disabled' });
  expect(screenLayout.layout).toBeNull();
  expect(appState.navigation.currentViewId).toBe('screen');
  const caption = locale === 'zh-CN' ? '选择一个对话开始聊天' : 'Select a chat to start chatting';
  await expect.element(page.getByText(caption, { exact: true })).toBeVisible();
});
