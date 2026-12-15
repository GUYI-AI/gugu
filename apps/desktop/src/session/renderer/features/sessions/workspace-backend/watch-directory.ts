import { onBecomeObserved, onBecomeUnobserved } from 'mobx';
import { fileChangesChannel, type WorkspaceWatch } from '@shared/core/fs/fsEvents';
import { gitRepoUpdateChannel, gitWorktreeUpdateChannel } from '@shared/core/git/events';
import { projectSettingsChangedChannel } from '@shared/core/projects/projectEvents';
import type { EventDefinition } from '@shared/lib/ipc/events';
import { onMachineEvent } from '@renderer/lib/ipc';
import { findSessionHostBridge } from '@renderer/lib/electron-api';
import { machineClient } from '@renderer/lib/machine-clients';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { log } from '@renderer/utils/logger';
import { workspaceEvents, workspaceRpc } from './workspace-backend';

type Stop = () => void;

// One topic per active resource. The transport restores the topic on reconnect. Only its host lease needs reopening.
function listen<T>(projectId: string, request: WorkspaceWatch, event: EventDefinition<T>, changed: (data: T) => void, restored: Stop): Stop {
  const machine = machineRegistry.machineOf(projectId);
  const client = machine ? machineClient(machine) : findSessionHostBridge()?.connection;
  const files = workspaceRpc(projectId).files;
  const id = crypto.randomUUID();
  const off = onMachineEvent<T>(machine, { name: event.name + '.' + id }, changed);
  let stopped = false;
  let generation = 0;
  const open = (reconnected: boolean) => {
    const mine = ++generation;
    void files.watch(projectId, request, id).then(() => {
      if (!stopped && mine === generation && reconnected) restored();
    }).catch((error: unknown) => {
      if (!stopped && mine === generation) log.warn('Workspace watch failed', { request, error: String(error) });
    });
  };
  let connected = !client || client.state() === 'open';
  const offBack = client?.onStateChange(state => {
    if (state === 'open' && !connected) open(true);
    connected = state === 'open';
  });
  if (connected) open(false);
  return () => {
    stopped = true;
    offBack?.();
    off();
    if (generation && connected) {
      void files.unwatch(projectId, id).catch((error: unknown) => log.warn('Workspace unwatch failed', { error: String(error) }));
    }
  };
}

const active = new Map<string, { users: number; stop: Stop }>();

export function watchWorkspacePath(projectId: string, workspaceId: string, path: string, kind: 'file' | 'folder' = 'file'): Stop {
  const key = JSON.stringify([projectId, workspaceId, path, kind]);
  let held = active.get(key);
  if (!held) {
    const stop = listen(projectId, { kind, workspaceId, path }, fileChangesChannel,
      data => workspaceEvents.emit(fileChangesChannel, data),
      () => workspaceEvents.emit(fileChangesChannel, { projectId, workspaceId, update: { kind: 'resync' } }));
    active.set(key, held = { users: 0, stop });
  }
  held.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--held.users === 0) {
      active.delete(key);
      held.stop();
    }
  };
}

export function watchProjectConfig(projectId: string, changed: Stop): Stop {
  return listen(projectId, { kind: 'config' }, projectSettingsChangedChannel, changed, changed);
}

export function watchGit(projectId: string, workspaceId: string | undefined, resync: Stop): Stop {
  return workspaceId
    ? listen(projectId, { kind: 'worktree', workspaceId }, gitWorktreeUpdateChannel, data => workspaceEvents.emit(gitWorktreeUpdateChannel, data), resync)
    : listen(projectId, { kind: 'repository' }, gitRepoUpdateChannel, data => workspaceEvents.emit(gitRepoUpdateChannel, data), resync);
}

/** A one-off read has no MobX observer and owns no ongoing watch. */
export function whileObserved<T extends object>(sources: T[], property: keyof T, start: () => Stop): Stop {
  let users = 0;
  let stop: Stop | undefined;
  const offs = sources.flatMap(source => [
    onBecomeObserved(source, property, () => { if (++users === 1) stop = start(); }),
    onBecomeUnobserved(source, property, () => { if (--users === 0) { stop?.(); stop = undefined; } }),
  ]);
  return () => { for (const off of offs) off(); stop?.(); };
}
