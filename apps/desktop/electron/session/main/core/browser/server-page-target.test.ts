import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PageTarget, type PipeConnection } from './server-session-browser';

vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }));

/** A page watched over a Chrome that answers only what watching it asks, with `title` as the page's own. */
async function watched(title: string) {
  const connection = Object.assign(new EventEmitter(), {
    closed: null,
    send: async (method: string) => {
      if (method === 'Target.attachToTarget') return { sessionId: 'S-watch' };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'about:blank' } } };
      if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] };
      if (method === 'Runtime.evaluate') return { result: { value: title } };
      return {};
    },
  });
  const target = new PageTarget(connection as unknown as PipeConnection, 'T1');
  await target.watch();
  return target;
}

describe('a server page: its title', () => {
  it('reads the title of a page whose first load ended before the main frame was known, when no stop event is left to read it', async () => {
    const target = await watched('Loaded');
    await vi.waitFor(() => expect(target.getTitle()).toBe('Loaded'));
  });
});
