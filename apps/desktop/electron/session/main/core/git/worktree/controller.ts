import { gitErrorMessage, type BranchAction, type DiffTarget, type GitObjectRef } from '@gugu/session-core/git';
import { err, ok } from '@gugu/session-shared';
import { tellSessionsInFolder } from '@main/core/sessions/branch-notice';
import { log } from '@main/lib/logger';
import type {
  GitWorktreeCommitResult,
  GitWorktreeMutationResult,
  GitWorktreeSnapshotResult,
} from '@shared/core/git/rpc';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { revertWorktreeFiles, stageWorktreeFiles, unstageWorktreeFiles, worktreeOf } from './mutations';

export const gitWorktreeController = createRPCController({
  getWorktreeSnapshot: async (
    projectId: string,
    workspaceId: string
  ): Promise<GitWorktreeSnapshotResult> => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' });
      return ok(await worktree.getSnapshot());
    } catch (error) {
      log.error('gitCtrl.getWorktreeSnapshot failed', { projectId, workspaceId, error });
      return err({ type: 'git_error', message: gitErrorMessage(error) });
    }
  },

  getChangedFiles: async (projectId: string, workspaceId: string, base: DiffTarget) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      return ok({ changes: await worktree.getChangedFiles(base) });
    } catch (error) {
      log.error('gitCtrl.getChangedFiles failed', { projectId, workspaceId, base, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  getFileAtRef: async (projectId: string, workspaceId: string, filePath: string, ref: string) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      return ok({ content: await worktree.getFileAtRef(filePath, ref) });
    } catch (error) {
      log.error('gitCtrl.getFileAtRef failed', { projectId, workspaceId, filePath, ref, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  getFileAtIndex: async (projectId: string, workspaceId: string, filePath: string) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      return ok({ content: await worktree.getFileAtIndex(filePath) });
    } catch (error) {
      log.error('gitCtrl.getFileAtIndex failed', { projectId, workspaceId, filePath, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  getImageAtRef: async (projectId: string, workspaceId: string, filePath: string, ref: string) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      return ok({ result: await worktree.getImageAtRef(filePath, ref) });
    } catch (error) {
      log.error('gitCtrl.getImageAtRef failed', { projectId, workspaceId, filePath, ref, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  getImageAtIndex: async (projectId: string, workspaceId: string, filePath: string) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      return ok({ result: await worktree.getImageAtIndex(filePath) });
    } catch (error) {
      log.error('gitCtrl.getImageAtIndex failed', { projectId, workspaceId, filePath, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  stageFiles: (
    projectId: string,
    workspaceId: string,
    filePaths: string[]
  ): Promise<GitWorktreeMutationResult> => {
    return stageWorktreeFiles(projectId, workspaceId, filePaths);
  },

  stageAllFiles: async (
    projectId: string,
    workspaceId: string
  ): Promise<GitWorktreeMutationResult> => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      const result = await worktree.stageAll();
      if (!result.success) return err(result.error);
      return ok({ sequences: result.data });
    } catch (error) {
      log.error('gitCtrl.stageAllFiles failed', { projectId, workspaceId, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  unstageFiles: (
    projectId: string,
    workspaceId: string,
    filePaths: string[]
  ): Promise<GitWorktreeMutationResult> => {
    return unstageWorktreeFiles(projectId, workspaceId, filePaths);
  },

  unstageAllFiles: async (
    projectId: string,
    workspaceId: string
  ): Promise<GitWorktreeMutationResult> => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      const result = await worktree.unstageAll();
      if (!result.success) return err(result.error);
      return ok({ sequences: result.data });
    } catch (error) {
      log.error('gitCtrl.unstageAllFiles failed', { projectId, workspaceId, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  revertFiles: (
    projectId: string,
    workspaceId: string,
    filePaths: string[]
  ): Promise<GitWorktreeMutationResult> => {
    return revertWorktreeFiles(projectId, workspaceId, filePaths);
  },

  revertAllFiles: async (
    projectId: string,
    workspaceId: string
  ): Promise<GitWorktreeMutationResult> => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      const result = await worktree.revertAll();
      if (!result.success) return err(result.error);
      return ok({ sequences: result.data });
    } catch (error) {
      log.error('gitCtrl.revertAllFiles failed', { projectId, workspaceId, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  commit: async (
    projectId: string,
    workspaceId: string,
    message: string
  ): Promise<GitWorktreeCommitResult> => {
    const worktree = await worktreeOf(projectId, workspaceId);
    if (!worktree) return err({ type: 'not_found' });
    return worktree.commit(message);
  },

  push: async (projectId: string, workspaceId: string, remote: string) => {
    const worktree = await worktreeOf(projectId, workspaceId);
    if (!worktree) return err({ type: 'not_found' });
    const result = await worktree.push(remote);
    return result;
  },

  pull: async (projectId: string, workspaceId: string) => {
    const worktree = await worktreeOf(projectId, workspaceId);
    if (!worktree) return err({ type: 'not_found' as const });
    const result = await worktree.pull();
    return result;
  },

  getBranchState: async (projectId: string, workspaceId: string, base: string) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      return ok(await worktree.readBranchState(base));
    } catch (error) {
      log.error('gitCtrl.getBranchState failed', { projectId, workspaceId, base, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  /** `notice` is the sentence for the agents in this folder, in the window's language; sent only if the folder moved. */
  changeBranch: async (projectId: string, workspaceId: string, action: BranchAction, notice: string) => {
    const worktree = await worktreeOf(projectId, workspaceId);
    if (!worktree) return err({ type: 'git_error' as const, message: 'This workspace is gone' });
    const result = await worktree.changeBranch(action);
    if (result.success && result.data.switchedTo) {
      try {
        tellSessionsInFolder(worktree.worktree, await worktree.listWorktreeRoots(), notice);
      } catch (error) {
        // The branch has changed all the same: the action is not reported as failed.
        log.error('gitCtrl.changeBranch: agents not told', { projectId, workspaceId, error });
      }
    }
    return result;
  },

  getLog: async (
    projectId: string,
    workspaceId: string,
    maxCount?: number,
    skip?: number,
    knownAheadCount?: number,
    remote?: string,
    base?: GitObjectRef,
    head?: GitObjectRef
  ) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      const result = await worktree.getLog({
        maxCount,
        skip,
        knownAheadCount,
        preferredRemote: remote,
        base,
        head,
      });
      return ok({ commits: result.commits, aheadCount: result.aheadCount });
    } catch (error) {
      log.error('gitCtrl.getLog failed', { projectId, workspaceId, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },

  getCommitFiles: async (projectId: string, workspaceId: string, commitHash: string) => {
    try {
      const worktree = await worktreeOf(projectId, workspaceId);
      if (!worktree) return err({ type: 'not_found' as const });
      return ok({ files: await worktree.getCommitFiles(commitHash) });
    } catch (error) {
      log.error('gitCtrl.getCommitFiles failed', { projectId, workspaceId, commitHash, error });
      return err({ type: 'git_error' as const, message: gitErrorMessage(error) });
    }
  },
});
