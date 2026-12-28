// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ACCOUNT_PROCESS_HOME_CHANNEL } from '../../../../../shared/account-process-mode';
import { accountBrowserPrefix } from '../../../shared/browser';
import { shortId } from '../../../shared/short-id';

let tell: (home: { accountId: string; deviceId: string } | null) => void;
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('electronAPI', {
    invoke: () => Promise.resolve(null),
    eventOn: (channel: string, told: typeof tell) => { if (channel === ACCOUNT_PROCESS_HOME_CHANNEL) tell = told; return () => {}; },
  });
});
afterEach(() => vi.unstubAllGlobals());

it('a saved tab opens with the sign-ins of the account shown now, whoever’s it was saved with', async () => {
  const { browserSessionStore } = await import('./browser-session-store');
  const { accountProcessHome } = await import('@/lib/devices/accountProcessHome');
  accountProcessHome.home();
  const tab = { projectId: 'p', workspaceId: 'w', sessionId: 'own-chat', browserId: 'b1', initialUrl: 'https://site.test/' };
  // The accounts' sessions run in the window: the computer's.
  const saved = browserSessionStore.createSession(tab);
  expect(saved.partition).toBe('persist:b-p');

  tell({ accountId: 'a', deviceId: 'da' });
  expect(browserSessionStore.restoreSession(saved).partition).toBe(`${accountBrowserPrefix('a')}p`);
  tell({ accountId: 'b', deviceId: 'db' });
  expect(browserSessionStore.restoreSession(saved).partition).toBe(`${accountBrowserPrefix('b')}p`);
  expect(browserSessionStore.createSession({ ...tab, browserId: 'b2', profileId: 'isolated-per-session' }).partition).toBe(`${accountBrowserPrefix('b')}i-${shortId('own-chat')}`);
});
