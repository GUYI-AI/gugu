import { isFileNotFoundError, type IFileSystem } from '@gugu/session-core/files';
import type { GitWorktreeUpdate, IGitRepository, IGitRuntime, IGitWorktree } from '@gugu/session-core/git';
import type { Lease } from '@gugu/session-shared';
import type { ProjectSettingsProvider } from '@main/core/projects/settings/provider';
import { sandboxRunsIn } from '../../../../../foundation/session-sandbox';
import { GitRepositoryFetchService } from './fetch-service';
import { GitRepositoryService } from './service';

export type GitUnit = { readonly repository: GitRepositoryService; readonly fetch: GitRepositoryFetchService };
export type WorkspaceGit = GitUnit & { readonly worktree: IGitWorktree };

/**
 * @@@disk-decides-git - "Is this directory a Git repository" is read from the disk each time someone asks, never decided
 * once: a folder that becomes a repository while a session runs (`git init`) has Git on the next read, and one whose
 * `.git` goes away stops having it. While `.git` is there, the repository (lease, service, fetch, update feed) is opened
 * once and kept — the three always appear and go together.
 */
export class DirectoryGit {
  private held: { unit: GitUnit; release: () => Promise<void> } | undefined;
  private pending: Promise<GitUnit | undefined> | undefined;

  constructor(
    private readonly path: string,
    private readonly gitDir: string,
    private readonly git: Pick<IGitRuntime, 'openRepository'>,
    private readonly files: Pick<IFileSystem, 'stat' | 'readDirectory'>,
    private readonly settings: ProjectSettingsProvider,
    /** Runs when the repository opens; what it returns runs when it closes. */
    private readonly onOpen: (repository: IGitRepository) => (() => void) | void = () => {}
  ) {}

  /** The repository, or undefined when the directory is not one right now. */
  open(): Promise<GitUnit | undefined> {
    this.pending ??= this.read().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async read(): Promise<GitUnit | undefined> {
    if (!(await directoryHasGit(this.path, this.gitDir, this.files))) {
      await this.close();
      return undefined;
    }
    if (this.held) return this.held.unit;
    // git does not see an empty `.git`; a sandbox has one in the project while it runs (`@@@stand-ins`).
    const entries = await this.files.readDirectory(this.gitDir);
    if (entries.success && !entries.data.length) return undefined;
    const lease = await this.git.openRepository(this.path);
    const repository = new GitRepositoryService(lease.value, this.settings);
    const fetch = new GitRepositoryFetchService(repository, () => repository.getBaseRemote(), () => sandboxRunsIn(this.path));
    fetch.start();
    const stopUpdates = this.onOpen(lease.value);
    this.held = {
      unit: { repository, fetch },
      release: async () => {
        stopUpdates?.();
        fetch.stop();
        await lease.release();
      },
    };
    return this.held.unit;
  }

  async close(): Promise<void> {
    const held = this.held;
    this.held = undefined;
    await held?.release();
  }
}

/** Opening a worktree for a query does not subscribe to its changes. */
export function workspaceGit(
  directory: DirectoryGit,
  workDir: string,
  git: Pick<IGitRuntime, 'openWorktree'>
) {
  let worktree: Promise<Lease<IGitWorktree>> | undefined;
  const observers = new Set<(update: GitWorktreeUpdate) => void>();
  let stop: (() => void) | undefined;
  const follow = (tree: IGitWorktree) => {
    if (observers.size) stop ??= tree.subscribe(update => { for (const observer of observers) observer(update); });
  };
  const close = async () => {
    stop?.();
    stop = undefined;
    const opened = worktree;
    worktree = undefined;
    const held = await opened?.catch(() => undefined);
    await held?.release();
  };
  return {
    async subscribe(notify: (update: GitWorktreeUpdate) => void) {
      observers.add(notify);
      const release = () => {
        observers.delete(notify);
        if (!observers.size) { stop?.(); stop = undefined; }
      };
      try {
        await this.read();
        return release;
      } catch (error) {
        release();
        throw error;
      }
    },
    async read(): Promise<WorkspaceGit | undefined> {
      const unit = await directory.open();
      if (!unit) {
        await close();
        return undefined;
      }
      worktree ??= git.openWorktree(workDir);
      // A failed open is not kept: the next read tries again, and this one reports git's own error.
      const held = await worktree.catch((error: unknown) => {
        worktree = undefined;
        throw error;
      });
      follow(held.value);
      return { ...unit, worktree: held.value };
    },
    close,
  };
}

async function directoryHasGit(path: string, gitDir: string, files: Pick<IFileSystem, 'stat'>): Promise<boolean> {
  const metadata = await files.stat(gitDir);
  // A .git file is valid for linked worktrees. Existing but damaged metadata still goes through Git and reports its
  // error instead of silently degrading.
  if (metadata.success) return true;
  if (!isFileNotFoundError(metadata.error)) throw new Error(metadata.error.message);
  const directory = await files.stat(path);
  if (!directory.success) throw new Error(directory.error.message);
  if (directory.data.type !== 'directory') throw new Error(`Not a directory: ${path}`);
  return false;
}
