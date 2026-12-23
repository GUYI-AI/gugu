import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PageTarget, type PipeConnection } from './server-session-browser';

vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }));

const entries = [{ id: 1, url: 'https://one.test/' }, { id: 2, url: 'https://two.test/' }];

describe('a server page: back and forward', () => {
  it('reads the history again when the load ends, after Chrome refused the read at the commit', async () => {
    let index = 1;
    let handingOver = false;
    const connection = Object.assign(new EventEmitter(), {
      closed: null,
      send: async (method: string) => {
        if (method === 'Target.attachToTarget') return { sessionId: 'S-watch' };
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: entries[1]!.url } } };
        if (method === 'Page.getNavigationHistory') {
          if (handingOver) throw new Error('Not attached to an active page');
          return { currentIndex: index, entries };
        }
        return {};
      },
    });
    const page = new PageTarget(connection as unknown as PipeConnection, 'T1');
    await page.watch();
    expect(page.state()).toMatchObject({ canGoBack: true, canGoForward: false });
    const event = (method: string, params: object) => connection.emit('event', { method, params, sessionId: 'S-watch' });

    // Back: Chrome reports the new document while it still refuses commands, then the end of the load.
    index = 0;
    handingOver = true;
    event('Page.frameNavigated', { frame: { id: 'main', url: entries[0]!.url } });
    await new Promise(resolve => setTimeout(resolve, 0));
    handingOver = false;
    event('Page.frameStoppedLoading', { frameId: 'main' });

    await vi.waitFor(() => expect(page.state()).toMatchObject({ url: entries[0]!.url, canGoBack: false, canGoForward: true }));
  });
});
