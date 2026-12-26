import { join } from 'node:path';
import { withSender } from '@shared/lib/ipc/rpc';
import { fileChangesChannel, type WorkspaceWatch } from '@shared/core/fs/fsEvents';
import { gitRepoUpdateChannel, gitWorktreeUpdateChannel } from '@shared/core/git/events';
import { PROJECT_CONFIG_FILE_NAMES } from '@shared/core/project-settings/project-settings';
import { projectSettingsChangedChannel } from '@shared/core/projects/projectEvents';
import { events } from '@main/lib/events';
import { resolveWorkspace } from '../../projects/utils';
import { resolveWorkspacePath } from './workspace-file-policy';
import { watchPath } from '../watch-path';

type Stop = () => void;
const subscriptions = new Map<number, Map<string, Stop>>();

export const watchingSenders = (): number[] => [...subscriptions.keys()];

export function takeWorkspaceWatches(sender: number): Iterable<Stop> {
  const watches = subscriptions.get(sender);
  subscriptions.delete(sender);
  return watches?.values() ?? [];
}

async function openWatch(projectId: string, request: WorkspaceWatch, topic: string, ended: Stop): Promise<Stop> {
  if (request.kind === 'repository' || request.kind === 'config') {
    const { projectManager } = await import('../../projects/project-manager');
    const project = projectManager.getProject(projectId);
    if (!project) throw new Error('Project is not open');
    if (request.kind === 'repository') {
      const git = await project.git.open();
      if (!git) throw new Error('Project has no repository');
      return git.repository.subscribe(update => events.emit(gitRepoUpdateChannel, { projectId, update }, topic));
    }
    const { runtimeManager } = await import('../../runtime/runtime-manager');
    const runtime = await runtimeManager.acquire();
    const stops: Stop[] = [];
    const close = () => { for (const stop of stops) stop(); void runtime.release(); };
    try {
      for (const name of PROJECT_CONFIG_FILE_NAMES) {
        stops.push(await watchPath(runtime.value.files, project.repoPath, join(project.repoPath, name), 'file',
          () => events.emit(projectSettingsChangedChannel, { projectId }, topic)));
      }
      return close;
    } catch (error) {
      close();
      throw error;
    }
  }
  const { workspaceId } = request;
  const workspace = await resolveWorkspace(projectId, workspaceId);
  if (!workspace) throw new Error('Workspace is unavailable');
  if (request.kind === 'worktree') {
    const { handleGitWorktreeUpdate } = await import('../../workspaces/workspace-worktree-update');
    return workspace.watchGit(update => handleGitWorktreeUpdate(workspaceId, update, emitted =>
      events.emit(gitWorktreeUpdateChannel, { projectId, workspaceId, update: emitted }, topic)), ended);
  }
  const resolved = resolveWorkspacePath(workspace.path, request.path, { allowEmpty: request.kind === 'folder' });
  if (!resolved.success) throw new Error(resolved.error.message);
  return workspace.watchPath(resolved.data.path, request.kind, update =>
    events.emit(fileChangesChannel, { projectId, workspaceId, update }, topic), ended);
}

function release(sender: number, id: string): void {
  const watches = subscriptions.get(sender);
  watches?.get(id)?.();
  watches?.delete(id);
  if (!watches?.size) subscriptions.delete(sender);
}

export const workspaceWatches = {
  // Record ownership before opening. A disconnect or unmount can win the race with watch readiness.
  watch: withSender(async (sender, projectId: string, request: WorkspaceWatch, id: string) => {
    let watches = subscriptions.get(sender);
    if (!watches) subscriptions.set(sender, watches = new Map());
    if (watches.has(id)) throw new Error('Duplicate workspace subscription');
    let closed = false;
    let stop: Stop | undefined;
    watches.set(id, () => { closed = true; stop?.(); });
    const ended = () => {
      if (closed) return;
      release(sender, id);
      const channel = request.kind === 'worktree' ? gitWorktreeUpdateChannel : fileChangesChannel;
      events.emit<{ ended: true }>({ name: channel.name }, { ended: true }, id);
    };
    try {
      stop = await openWatch(projectId, request, id, ended);
      if (closed) stop();
    } catch (error) {
      if (!closed) release(sender, id);
      throw error;
    }
  }),
  unwatch: withSender((sender, _projectId: string, id: string) => release(sender, id)),
};
