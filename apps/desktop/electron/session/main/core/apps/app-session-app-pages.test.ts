import { describe, expect, it, vi } from 'vitest';

vi.mock('../session-extension-services', () => ({
  appPageProtocol: async () => [{}, { pageProtocolMaintenance: () => false }],
  isSupportedBrowserNavigationUrl: () => true,
  log: { error: vi.fn(), warn: vi.fn() },
  openAppProgramAccess: () => ({ signal: new AbortController().signal, release: vi.fn() }),
}));
vi.mock('./program-resource-lifetime', () => ({ ownProgramResource: () => () => {} }));
vi.mock('../app-pages/live-window-source-changes', () => ({ liveWindowSourcesChanged: vi.fn() }));
vi.mock('./app-page-resources', () => ({ ownAppPageResource: () => () => {} }));

const { SessionAppPages } = await import('./app-session-app-pages');
import type { BridgeCaller } from './app-bridge';

function setup(closePage?: () => Promise<void>) {
  const order: string[] = [];
  const native = {
    projectId: 'project', title: 'Page', url: 'https://example.org/',
    protocol: { send: vi.fn(), onMessage: () => () => {}, onClose: () => () => {}, close: () => { order.push('lease'); } },
    setActive: vi.fn(), release: () => { order.push('release'); },
    ...(closePage ? { closePage: async () => { order.push('page'); await closePage(); } } : {}),
  };
  const pages = new SessionAppPages(() => {}, async () => native as never, error => { throw error; });
  const call = new AbortController();
  const caller = { kind: 'program', pageId: 7, extensionId: 'browser-use', callingSession: 'session', signal: call.signal,
    hear: () => {} } as unknown as BridgeCaller;
  return { pages, caller, call, order, native };
}

describe('task page release', () => {
  it('only hands the lease back by default, leaving the page open', async () => {
    const closePage = vi.fn(async () => {});
    const { pages, caller, order } = setup(closePage);
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await pages.release(caller, id);
    expect(order).toEqual(['lease', 'release']);
    expect(closePage).not.toHaveBeenCalled();
  });

  it('closes the page itself after releasing the lease when the App asks inside a call', async () => {
    const closePage = vi.fn(async () => {});
    const { pages, caller, order } = setup(closePage);
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await pages.release(caller, id, true);
    expect(order).toEqual(['lease', 'release', 'page']);
    expect(pages.describeSession('session')).toEqual([]);
  });

  it('refuses to close the page outside a live call, and keeps the lease', async () => {
    const closePage = vi.fn(async () => {});
    const { pages, caller, call } = setup(closePage);
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    call.abort(new Error('call ended'));
    await expect(pages.release(caller, id, true)).rejects.toThrow('call ended');
    expect(closePage).not.toHaveBeenCalled();
  });

  it('says so when the host cannot close a page', async () => {
    const { pages, caller } = setup();
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await expect(pages.release(caller, id, true)).rejects.toThrow('This host cannot close a task page');
  });
});

describe('task page activity', () => {
  it('keeps the page active for the whole tool call that used it, not only while a command runs', async () => {
    const { pages, caller, call, native } = setup();
    const { id } = await pages.acquire(caller, { watchId: 'w' });
    await pages.send(caller, { id, method: 'Page.navigate', params: { url: 'https://example.org/' } });
    await pages.send(caller, { id, method: 'Runtime.evaluate', params: { expression: '1' } });
    expect(native.setActive.mock.calls).toEqual([[true]]);
    call.abort(new Error('call ended'));
    expect(native.setActive.mock.calls).toEqual([[true], [false]]);
  });
});
