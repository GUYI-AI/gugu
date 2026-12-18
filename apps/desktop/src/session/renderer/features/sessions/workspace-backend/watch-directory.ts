import { onBecomeObserved, onBecomeUnobserved } from 'mobx';
import { fileChangesChannel, type FileChangesEvent, type WorkspaceWatch } from '@shared/core/fs/fsEvents';
import { gitRepoUpdateChannel, gitWorktreeUpdateChannel } from '@shared/core/git/events';
import { projectSettingsChangedChannel } from '@shared/core/projects/projectEvents';
import type { EventDefinition } from '@shared/lib/ipc/events';
import { onMachineEvent } from '@renderer/lib/ipc';
import { findSessionHostBridge } from '@renderer/lib/electron-api';
import { machineClient, machineLink } from '@renderer/lib/machine-clients';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { log } from '@renderer/utils/logger';
import { workspaceEvents, workspaceRpc } from './workspace-backend';

type Stop = () => void;

// One topic per active resource. The transport restores the topic on reconnect. Only its host lease needs reopening.
function listen<T extends object>(projectId: string, request: WorkspaceWatch, event: EventDefinition<T>, changed: (data: T) => void, restored: Stop, refused?: (error: unknown) => void) {
  const machine = machineRegistry.machineOf(projectId);
  // A machine's link across its clients: a new client after the desktop forgot it and took it back reconnects this watch.
  const client = machine ? (machineClient(machine) ? machineLink(machine) : null) : findSessionHostBridge()?.connection;
  const files = workspaceRpc(projectId).files;
  const id = crypto.randomUUID();
  let stopped = false;
  let generation = 0;
  let connected = !client || client.state() === 'open';
  let off: Stop | undefined;
  const open = (reconnected: boolean) => {
    if (stopped || !connected) return;
    const mine = ++generation;
    off ??= onMachineEvent<T | { ended: true }>(machine, { name: event.name + '.' + id }, data => {
      if (stopped) return;
      if ('ended' in data) open(true);
      else changed(data);
    });
    void files.watch(projectId, request, id).then(() => {
      if (!stopped && mine === generation && reconnected) restored();
    }, (error: unknown) => {
      if (stopped || mine !== generation) return;
      off?.();
      off = undefined;
      log.warn('Workspace watch failed', { request, error: String(error) });
      refused?.(error);
    });
  };
  const offBack = client?.onStateChange(state => {
    const reconnect = state === 'open' && !connected;
    connected = state === 'open';
    if (reconnect) open(true);
  });
  const stop = () => {
    stopped = true;
    offBack?.();
    off?.();
    if (off && connected) {
      void files.unwatch(projectId, id).catch((error: unknown) => log.warn('Workspace unwatch failed', { error: String(error) }));
    }
  };
  const ensure = () => { if (!off) open(generation > 0); };
  ensure();
  return { stop, ensure };
}

type FileReader = (data: FileChangesEvent) => void;
type Refused = (error: unknown) => void;
const active = new Map<string, { readers: Set<FileReader>; refused: Set<Refused>; stop: Stop; ensure: Stop }>();

/** `refused`: its machine would not watch it (the workspace is no longer there, say); a reader that names none is not told. */
export function watchWorkspacePath(projectId: string, workspaceId: string, path: string, changed: FileReader, kind: 'file' | 'folder' = 'file', refused?: Refused): Stop {
  const key = JSON.stringify([projectId, workspaceId, path, kind]);
  let held = active.get(key);
  if (!held) {
    const readers = new Set<FileReader>();
    const refusedTo = new Set<Refused>();
    const send = (data: FileChangesEvent) => { for (const read of readers) read(data); };
    const listener = listen(projectId, { kind, workspaceId, path }, fileChangesChannel, send,
      () => send({ projectId, workspaceId, update: { kind: 'resync' } }), (error) => { for (const tell of [...refusedTo]) tell(error); });
    active.set(key, held = { readers, refused: refusedTo, ...listener });
  } else held.ensure();
  const read: FileReader = data => changed(data);
  held.readers.add(read);
  if (refused) held.refused.add(refused);
  return () => {
    if (refused) held.refused.delete(refused);
    if (held.readers.delete(read) && !held.readers.size) {
      active.delete(key);
      held.stop();
    }
  };
}

export function watchProjectConfig(projectId: string, changed: Stop): Stop {
  return listen(projectId, { kind: 'config' }, projectSettingsChangedChannel, changed, changed).stop;
}

export function watchGit(projectId: string, workspaceId: string | undefined, resync: Stop): Stop {
  return workspaceId
    ? listen(projectId, { kind: 'worktree', workspaceId }, gitWorktreeUpdateChannel, data => workspaceEvents.emit(gitWorktreeUpdateChannel, data), resync).stop
    : listen(projectId, { kind: 'repository' }, gitRepoUpdateChannel, data => workspaceEvents.emit(gitRepoUpdateChannel, data), resync).stop;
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
