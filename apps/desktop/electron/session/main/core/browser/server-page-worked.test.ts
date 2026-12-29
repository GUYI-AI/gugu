import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { computerPageView } from './computer-page-view';
import { PageTarget, type PipeConnection } from './server-session-browser';

vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }));
vi.mock('electron', () => ({ nativeImage: {} }));

describe('a server page: worked by an agent', () => {
  it('types and presses keys by the lease\'s own session, on a real PageTarget', async () => {
    const sent: { method: string; params: Record<string, unknown>; session?: string }[] = [];
    let sessions = 0;
    const connection = Object.assign(new EventEmitter(), {
      closed: null,
      send: async (method: string, params: Record<string, unknown> = {}, session?: string) => {
        sent.push({ method, params, session });
        if (method === 'Target.attachToTarget') return { sessionId: `S${++sessions}` };
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'about:blank' } } };
        if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] };
        return {};
      },
    });
    const target = new PageTarget(connection as unknown as PipeConnection, 'T1');
    await target.watch();
    const view = computerPageView(target, { ready: Promise.resolve(), capture: async () => ({}) });
    const signal = new AbortController().signal;
    await view.act({ kind: 'type', index: null, text: 'hello' }, signal);
    await view.act({ kind: 'key', index: null, key: 'Enter' }, signal);
    const input = sent.filter(({ method }) => method.startsWith('Input.'));
    expect(input.map(({ method, params }) => [method, params.text ?? params.key])).toEqual([
      ['Input.insertText', 'hello'], ['Input.dispatchKeyEvent', '\r'], ['Input.dispatchKeyEvent', 'Enter']]);
    expect(new Set(input.map(({ session }) => session))).toEqual(new Set(['S2']));
    await view.release();
  });
});
