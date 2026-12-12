import { afterEach, expect, it, vi } from 'vitest';
import type { SessionAppPages } from './app-session-app-pages';

type SelectPage = ConstructorParameters<typeof SessionAppPages>[1];

const ports = vi.hoisted(() => ({
  selectPage: vi.fn<SelectPage>(),
  pageFor: vi.fn(async () => ({ getTitle: () => 'Task page', getURL: () => 'about:blank' })),
  leasePageProtocol: vi.fn(() => ({ protocol: {}, cleanup: vi.fn() })),
  showSessionAppPageOnDesktop: vi.fn(async () => {}),
  protocolLoadStarted: Promise.withResolvers<void>(),
  protocolLoaded: Promise.withResolvers<void>(),
}));

vi.mock('electron', () => ({ app: { getPath: () => '/profile' }, BrowserWindow: {} }));
vi.mock('./app-session-app-pages', () => ({
  SessionAppPages: class {
    constructor(_authorize: unknown, select: SelectPage) { ports.selectPage.mockImplementation(select); }
  },
}));
vi.mock('./apps-root', () => ({ appsService: vi.fn() }));
vi.mock('../app-pages/bindings', () => ({ appPagePresentation: vi.fn() }));
vi.mock('./session-file-payloads', () => ({ readSessionFilePayloads: vi.fn(), sessionFilePayloadSource: vi.fn() }));
vi.mock('./app-agent-context', () => ({ agentSessionContext: async () => ({ projectId: 'project' }) }));
vi.mock('../session-extension-services', () => ({
  log: { warn: vi.fn() },
  projectEvents: { on: vi.fn() },
  sessionEvents: { on: vi.fn() },
  serverBrowserFactory: async () => () => ({ pageFor: ports.pageFor }),
  sessionActions: async () => ({ showSessionAppPageOnDesktop: ports.showSessionAppPageOnDesktop }),
  appPageProtocol: async () => {
    ports.protocolLoadStarted.resolve();
    await ports.protocolLoaded.promise;
    return [{ leasePageProtocol: ports.leasePageProtocol }];
  },
}));

import './session-app-page-host';

afterEach(() => vi.unstubAllEnvs());

it('does not publish or lease a server task page after cancellation during protocol loading', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '1');
  const lease = new AbortController();
  const reason = new Error('Task page access ended');
  const select = ports.selectPage({ sessionId: 'task', signal: lease.signal, lifetime: lease.signal });
  await ports.protocolLoadStarted.promise;
  lease.abort(reason);
  ports.protocolLoaded.resolve();

  const outcome = await select.catch((error: unknown) => error);
  expect(ports.showSessionAppPageOnDesktop).not.toHaveBeenCalled();
  expect(ports.leasePageProtocol).not.toHaveBeenCalled();
  expect(outcome).toBe(reason);
});
