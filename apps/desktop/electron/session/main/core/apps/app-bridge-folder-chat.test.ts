import { setAppBridgeHost } from '../app-pages/bridge-host';
import { beforeEach, expect, it, vi } from 'vitest';

// An agent has one folder (`agentFolderChat`, resolved by the host renderer): a Files page reads it whether the person
// or the agent itself works the page — the agent's membership is checked as that agent, ❌ its private chat read instead.

const PAGE = 7;
const DM = '0b000000-0000-4000-8000-00000000000d';
const GROUP = '0b000000-0000-4000-8000-000000000001';
const AGENT = '0a000000-0000-4000-8000-0000000000a1';
const files = vi.hoisted(() => ({ resourceChatOf: vi.fn(async (chatId: string) => chatId) }));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  webContents: {
    fromId: (id: number) =>
      id === 7 ? { id, isDestroyed: () => false, hostWebContents: { id: 42 }, session: {}, once: () => undefined, on: () => undefined, send: () => undefined } : undefined,
  },
}));
vi.mock('../app-pages/partitions', () => ({ appIdForSession: () => 'workspace', isAppSessionConfigured: () => true }));
vi.mock('@main/core/apps/app-background-registry', () => ({ appBackgroundWebContentsId: () => null }));
vi.mock('@main/core/apps/apps-root', () => ({
  appsService: () => ({ grantedCapabilities: () => ['files:read'], hasCapability: () => true, get: () => ({ manifest: { name: 'Workspace' } }) }),
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@main/core/apps/app-files', () => ({
  resourceChatOf: files.resourceChatOf,
  chatMembersOf: async () => [],
  surfaceChatOf: async (chatId: string) => ({ id: chatId, name: 'G', kind: 'group', groupId: chatId }),
}));
vi.mock('@main/core/apps/account-token', () => ({ currentAccountAccessToken: async () => 'token' }));
vi.mock('@gugu/core', async (load) => ({ ...(await load<object>()), userIdFromSupabaseAccessToken: () => '0a000000-0000-4000-8000-00000000000a' }));

const { appSurfaceBindingForTests, bindAppSurface, unbindAppSurface } = await import('./app-bridge');

beforeEach(() => {
  files.resourceChatOf.mockClear();
  unbindAppSurface(PAGE);
  setAppBridgeHost({
    deliver: () => Promise.resolve(),
    selfGuguNumber: () => undefined, presentation: () => ({ locale: 'en', themeMode: 'dark' as const, fullscreen: false, windowFocused: true }),
  });
});

const bind = (operator: { kind: 'person' } | { kind: 'agent'; id: string }) =>
  bindAppSurface({ webContentsId: PAGE, extensionId: 'workspace', tabId: 'slot-1', tabKind: 'workspace.main', conversation: DM, resourceChat: GROUP, operator });

it('a page the person works reads the agent\'s folder chat', async () => {
  await bind({ kind: 'person' });
  expect(appSurfaceBindingForTests(PAGE)?.resourceChat).toBe(GROUP);
});

it('the same page worked by the agent reads the same folder chat, checked as the agent', async () => {
  await bind({ kind: 'agent', id: `user:${AGENT}` });
  expect(appSurfaceBindingForTests(PAGE)?.resourceChat).toBe(GROUP);
  expect(files.resourceChatOf).toHaveBeenCalledWith(GROUP, { asAgent: AGENT });
  expect(files.resourceChatOf).not.toHaveBeenCalledWith(DM, expect.anything());
});
