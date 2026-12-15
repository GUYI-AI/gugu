import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createElectronHostIpc } from '@main/lib/host-ipc';
import { releaseSubscriptionsOf } from '../../sender-subscriptions';
import { registerRPCRouter } from '@shared/lib/ipc/rpc';
import { releaseWorkspaceWatches, workspaceWatches } from './workspace-watches';

const rig = vi.hoisted(() => ({ watch: vi.fn(), emit: vi.fn(), timeline: vi.fn() }));
vi.mock('../../session-timeline/controller', () => ({ releaseSubscriptionsOf: rig.timeline }));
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
  releaseWorkspaceWatches(17);
  expect(replacement).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  opening.resolve(late);
  await pending;
  expect(late).toHaveBeenCalledOnce();
});

it('releases every lease of the local document on navigation, renderer loss or close', async () => {
  const handle = vi.fn();
  const host = createElectronHostIpc({ ipcMain: { handle } } as unknown as Parameters<typeof createElectronHostIpc>[0]);
  const unsubscribe = host.onConnectionClosed!(releaseSubscriptionsOf);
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
    expect(rig.timeline).toHaveBeenLastCalledWith(42);
    expect(untouched).not.toHaveBeenCalled();
  }
  other.emit('destroyed');
  expect(untouched).toHaveBeenCalledOnce();
  unsubscribe();
});
