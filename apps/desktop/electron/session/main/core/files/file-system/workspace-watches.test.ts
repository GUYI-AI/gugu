import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createElectronHostIpc } from '@main/lib/host-ipc';
import { releaseSubscriptionsOf, releaseWatchingSenders } from '../../sender-subscriptions';
import { registerRPCRouter } from '@shared/lib/ipc/rpc';
import { sessionTimelineController } from '../../session-timeline/controller';
import { workspaceWatches } from './workspace-watches';

const rig = vi.hoisted(() => ({ watch: vi.fn(), emit: vi.fn(), timeline: vi.fn(), list: vi.fn() }));
vi.mock('../../session-timeline/service', () => ({
  nativeAttachment: vi.fn(), readToolImage: vi.fn(),
  subscribe: async () => ({ ok: true }),
  subscribeSessions: async () => ({ ok: true }),
  unsubscribe: rig.timeline,
  unsubscribeSessions: rig.list,
}));
vi.mock('../../session-timeline/create-session', () => ({ createSession: vi.fn() }));
vi.mock('../../sessions/session-conversation-read', () => ({}));
vi.mock('../../projects/project-manager', () => ({ projectManager: {} }));
vi.mock('../../projects/utils', () => ({ resolveWorkspace: async () => ({ path: '/workspace', watchPath: rig.watch }) }));
vi.mock('../../runtime/runtime-manager', () => ({ runtimeManager: {} }));
vi.mock('../../workspaces/workspace-worktree-update', () => ({ handleGitWorktreeUpdate: vi.fn() }));
vi.mock('@main/lib/events', () => ({ events: { emit: rig.emit } }));
vi.mock('./workspace-file-policy', () => ({
  resolveWorkspacePath: (_root: string, path: string) => ({ success: true, data: { path } }),
}));

it('limits delivery to the subscribing topic and drops even a pending watch on disconnect', async () => {
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
  registerRPCRouter({ files: workspaceWatches }, { handle: (name, cb) => { handlers.set(name, cb); } });
  const sender = { sender: { id: 17 } };
  const request = { kind: 'file', workspaceId: 'w', path: 'readme.md' };
  const watch = (id: string) => handlers.get('files.watch')!(sender, 'p', request, id);
  const release = vi.fn();
  rig.watch.mockResolvedValueOnce(release);
  await watch('one');
  rig.watch.mock.calls[0]![2]({ kind: 'resync' });
  expect(rig.emit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'files:changes' }),
    { projectId: 'p', workspaceId: 'w', update: { kind: 'resync' } }, 'one');
  handlers.get('files.unwatch')!({ sender: { id: 18 } }, 'p', 'one');
  expect(release).not.toHaveBeenCalled();
  rig.watch.mock.calls[0]![3]();
  expect(release).toHaveBeenCalledOnce();
  expect(rig.emit).toHaveBeenLastCalledWith({ name: 'files:changes' }, { ended: true }, 'one');
  const replacement = vi.fn();
  rig.watch.mockResolvedValueOnce(replacement);
  await watch('one');
  const opening = Promise.withResolvers<() => void>();
  const late = vi.fn();
  rig.watch.mockReturnValueOnce(opening.promise);
  const pending = watch('two');
  await Promise.resolve();
  releaseSubscriptionsOf(17);
  expect(replacement).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  opening.resolve(late);
  await pending;
  expect(late).toHaveBeenCalledOnce();
});

it('releases every lease of the local document on navigation, renderer loss or close', async () => {
  const handle = vi.fn();
  const host = createElectronHostIpc({ ipcMain: { handle } } as unknown as Parameters<typeof createElectronHostIpc>[0]);
  const release = vi.fn(releaseSubscriptionsOf);
  const unsubscribe = host.onConnectionClosed!(release);
  registerRPCRouter({ files: workspaceWatches }, host.ipcMain);
  const watch = handle.mock.calls.find(([name]) => name === 'files.watch')![1];
  const sender = Object.assign(new EventEmitter(), { id: 42 });
  const other = Object.assign(new EventEmitter(), { id: 43 });
  const request = { kind: 'file', workspaceId: 'w', path: 'note.md' };
  const untouched = vi.fn();
  rig.watch.mockResolvedValueOnce(untouched);
  await watch({ sender: other }, 'p', request, 'one');
  for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) {
    const stop = vi.fn();
    rig.watch.mockResolvedValue(stop);
    await watch({ sender }, 'p', request, 'one');
    await watch({ sender }, 'p', request, 'two');
    expect(sender.listenerCount(event)).toBe(1);
    sender.emit(event);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenLastCalledWith(42);
    expect(untouched).not.toHaveBeenCalled();
  }
  other.emit('destroyed');
  expect(untouched).toHaveBeenCalledOnce();
  unsubscribe();
});

it.each([false, true])('drains every sender subscription before reporting errors (multiple=%s)', async multiple => {
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
  registerRPCRouter({ files: workspaceWatches, timeline: sessionTimelineController },
    { handle: (name, handler) => { handlers.set(name, handler); } });
  const call = (name: string, ...args: unknown[]) => handlers.get(name)!({ sender: { id: 70 } }, ...args);
  const fileError = new Error('file stop failed'), timelineError = new Error('timeline stop failed');
  const second = vi.fn();
  rig.watch.mockResolvedValueOnce(() => { throw fileError; }).mockResolvedValueOnce(second);
  rig.timeline.mockReset();
  rig.list.mockReset();
  if (multiple) rig.timeline.mockImplementationOnce(() => { throw timelineError; });
  for (const id of ['one', 'two']) {
    await call('files.watch', 'p', { kind: 'file', workspaceId: 'w', path: id }, id);
  }
  await call('timeline.sessionSubscribe', { conversationId: 'c', subscriptionId: 'thread', cursor: null });
  await call('timeline.sessionsSubscribe', { subscriptionId: 'sessions' });

  let caught: unknown;
  try { releaseSubscriptionsOf(70); } catch (error) { caught = error; }
  releaseSubscriptionsOf(70);
  expect(second).toHaveBeenCalledOnce();
  expect(rig.timeline).toHaveBeenCalledExactlyOnceWith('thread');
  expect(rig.list).toHaveBeenCalledExactlyOnceWith('sessions');
  if (multiple) {
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toEqual([fileError, timelineError]);
  } else expect(caught).toBe(fileError);
});

it('releases the watches of every document that is still open, one being opened too, whichever release fails', async () => {
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
  registerRPCRouter({ files: workspaceWatches }, { handle: (name, cb) => { handlers.set(name, cb); } });
  const watch = (sender: number, id: string) => handlers.get('files.watch')!({ sender: { id: sender } }, 'p', { kind: 'file', workspaceId: 'w', path: 'a.md' }, id);
  const [first, second, late] = [vi.fn(() => { throw new Error('already closed'); }), vi.fn(), vi.fn()];
  const opening = Promise.withResolvers<() => void>();
  rig.watch.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockReturnValueOnce(opening.promise);
  await watch(51, 'one');
  await watch(52, 'two');
  const pending = watch(52, 'three');
  await Promise.resolve();
  expect(() => releaseWatchingSenders()).toThrow('already closed');
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
  opening.resolve(late);
  await pending;
  expect(late).toHaveBeenCalledOnce();
});
