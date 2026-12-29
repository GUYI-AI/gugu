import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createPageProtocol } from './page-protocol';
import { PageTarget, type PipeConnection } from './server-session-browser';

vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }));

/** A server page the agent holds, over a Chrome where only https://open.test/ opens. */
async function held() {
  const sessions = ['S-watch', 'S-lease'];
  const connection = Object.assign(new EventEmitter(), {
    closed: null,
    send: async (method: string, params: { url?: string }) => {
      if (method === 'Target.attachToTarget') return { sessionId: sessions.shift() };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'about:blank' } } };
      if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] };
      if (method !== 'Page.navigate') return {};
      if (params.url !== 'https://open.test/') { fails(params.url!); return { frameId: 'main', errorText: 'net::ERR_CONNECTION_REFUSED' }; }
      connection.emit('event', { method: 'Page.frameNavigated', params: { frame: { id: 'main', url: params.url } }, sessionId: 'S-watch' });
      return { frameId: 'main' };
    },
  });
  /** What Chrome reports for an address that did not open (155). */
  const fails = (url: string) => connection.emit('event', { method: 'Page.frameNavigated',
    params: { frame: { id: 'main', url: 'chrome-error://chromewebdata/', unreachableUrl: url } }, sessionId: 'S-watch' });
  const page = new PageTarget(connection as unknown as PipeConnection, 'T1');
  await page.watch();
  return { page, fails, protocol: createPageProtocol(page as unknown as WebContents) };
}

describe('a server page: an address that did not open', () => {
  it('is told as failed, is the address shown, and leaves the tab open for the next one', async () => {
    const { page, protocol } = await held();
    await expect(protocol.send('Page.navigate', { url: 'https://down.test/' })).resolves.toMatchObject({ errorText: 'net::ERR_CONNECTION_REFUSED' });
    expect(page.state().url).toBe('https://down.test/');
    await expect(protocol.send('Page.navigate', { url: 'https://open.test/' })).resolves.toEqual({ frameId: 'main' });
    expect(page.state().url).toBe('https://open.test/');
  });

  it.each(['file:///etc/passwd', 'chrome://settings/'])('still takes the page back when it was %s', async (url) => {
    const { protocol, fails } = await held();
    await protocol.send('Page.navigate', { url: 'https://open.test/' });
    fails(url);
    await expect(protocol.send('Page.navigate', { url: 'https://open.test/' })).rejects.toThrow('unsupported navigation URL');
  });
});
