import type { GitWorktreeUpdate } from '@gugu/session-core/git';
import type { FileChangeUpdate, IFileSystem } from '@gugu/session-core/files';
import type { CanonicalPath } from '@gugu/session-core/files';
import type { WorkspaceGit } from '@main/core/git/repository/directory-git';
import type { ProjectSettingsProvider } from '@main/core/projects/settings/provider';
import type { LifecycleScriptService } from './workspace-lifecycle-service';

export interface Workspace {
  readonly id: string;
  /** The working copy, in its one spelling on this machine (`@@@canonical-path`). */
  readonly path: CanonicalPath;
  readonly configPath: string;
  readonly fileSystem: IFileSystem;
  /** This workspace's Git (worktree, repository, fetch), or undefined while its directory is not a repository (@@@disk-decides-git). */
  git(): Promise<WorkspaceGit | undefined>;
  watchGit(notify: (update: GitWorktreeUpdate) => void, ended: () => void): Promise<() => void>;
  watchPath(target: string, kind: 'file' | 'folder', notify: (update: FileChangeUpdate) => void, ended: () => void): Promise<() => void>;
  readonly settings: ProjectSettingsProvider;
  readonly lifecycleService: LifecycleScriptService;
  /**
   * 「这个工作区下面可能变过」:git status、App 这些粗粒度的整棵树订阅各重算一次(见 IWatchService.nudge)。
   * 返回有没有兑现:没有(一个根就看得到整棵树的平台)= 什么都不缺,调用方别跟着做重活。
   */
  nudge(): Promise<boolean>;
  dispose(): void | Promise<void>;
}
