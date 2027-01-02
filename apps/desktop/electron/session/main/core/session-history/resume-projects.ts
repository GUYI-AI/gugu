import { realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import nodePath, { dirname } from 'node:path';
import { codexRolloutRoot } from '@gugu/core/local/codex-rollout-path';
import { canonicalPath, placeUnder } from '@gugu/session-core/files';
import { appShutdownSignal } from '@main/app/app-shutdown';
import { isAppKeptDirectory } from '@main/core/projects/app-kept-directory';
import { readCodexTasks } from '@main/core/session-import/codex-task-process';
import { getLocalSessionSource, hasLocalSessionSource } from '@main/core/session-import/host-source';
import { log } from '@main/lib/logger';
import {
  SESSION_HOME_SECTION_KEY,
  type ResumeProject,
  type ResumeProjectsPage,
  type SessionHistoryDirectoryPage,
  type SessionHistoryDirectoryParams,
} from '@shared/core/session-history/session-history';
import type { LocalSessionRow } from '@shared/core/session-import/session-import';
import { listSessionHistoryDirectories } from './list-session-history';

/** Folders looked at for one answer: most of a long history is folders that are gone, or never were a project. */
const FOLDERS = 40;
/** Sessions tried in one folder before the folder is passed over. */
const SESSIONS = 3;
/** The first answer is drawn while the person looks at the page: the newest transcripts are read first, the rest on the next ask. */
const HYDRATE_BUDGET_MS = 800;

export type ResumeProjectsDeps = {
  path: Pick<typeof nodePath, 'isAbsolute' | 'basename' | 'dirname'>;
  list(params: SessionHistoryDirectoryParams): Promise<Pick<SessionHistoryDirectoryPage, 'rows' | 'local'>>;
  /** Fails for a transcript that cannot be read. */
  preview(session: LocalSessionRow): Promise<unknown>;
  /** Whether pressing the card could bring this session in. A transcript alone does not say so for Codex. */
  isImportable(session: LocalSessionRow): Promise<boolean>;
  isDirectory(path: string): Promise<boolean>;
  /** A folder nobody calls a project: the home folder, Gugu's own, a temporary one. */
  isPassing(path: string): boolean;
};

/**
 * The folders this computer's Claude Code / Codex last worked in, newest first, each with the session to go on with.
 * It reads, and only that: no project, group or session is made, and nothing leaves the computer.
 */
export async function resumeProjects(
  { limit, mode = 'fresh' }: { limit: number; mode?: 'cached' | 'fresh' },
  deps: ResumeProjectsDeps,
): Promise<ResumeProjectsPage> {
  const page = await deps.list({
    status: 'not-imported', sort: 'updated', limit: FOLDERS, sessionsPerDirectory: SESSIONS, mode, hydrateBudgetMs: HYDRATE_BUDGET_MS,
  });
  const projects: ResumeProject[] = [];
  for (const { directory, sessionCount, sessions } of page.rows) {
    if (projects.length === limit) break;
    if (!directory || directory === SESSION_HOME_SECTION_KEY || !deps.path.isAbsolute(directory)) continue;
    if (deps.path.dirname(directory) === directory || deps.isPassing(directory) || !(await deps.isDirectory(directory))) continue;
    for (const { local } of sessions) {
      // It goes on in its own folder (bind-local-session.ts), which may be gone while the repository is still there.
      if (!local?.cwd || !(await deps.isDirectory(local.cwd))) continue;
      if (!(await canGoOn(local, deps))) continue;
      projects.push({ directory, name: deps.path.basename(directory), sessionCount, session: local });
      break;
    }
  }
  return { projects, pending: page.local?.pending ?? 0 };
}

async function canGoOn(session: LocalSessionRow, deps: Pick<ResumeProjectsDeps, 'preview' | 'isImportable'>): Promise<boolean> {
  try {
    if (!(await deps.isImportable(session))) return false;
    await deps.preview(session);
    return true;
  } catch (error) {
    log.warn('[resume-projects] session passed over: it cannot be read', { filePath: session.filePath, error: String(error) });
    return false;
  }
}

/** Codex goes on only with what its own index lists as the person's (`importCodexSession`): not an archived or scripted run. */
async function isImportable({ engine, filePath, providerSessionId, cwd, title }: LocalSessionRow): Promise<boolean> {
  if (engine !== 'codex' || !cwd) return true;
  const scan = await readCodexTasks(dirname(codexRolloutRoot(filePath)), appShutdownSignal, { id: providerSessionId, cwd, title, filePath });
  return scan.status === 'ready' && scan.rows.length > 0;
}

export async function listResumeProjects(params: { limit: number; mode?: 'cached' | 'fresh' }): Promise<ResumeProjectsPage> {
  // A host with no transcripts of its own (the web build) has nothing to offer.
  if (!hasLocalSessionSource()) return { projects: [], pending: 0 };
  // Both spellings: macOS names its temporary folder by a link (/var → /private/var).
  const temporary = [...new Set([tmpdir(), await realpath(tmpdir()), ...(process.platform === 'win32' ? [] : ['/tmp', '/private/tmp'])])].map((path) => canonicalPath(path));
  return resumeProjects(params, {
    path: nodePath,
    list: listSessionHistoryDirectories,
    preview: ({ filePath, engine }) => getLocalSessionSource().preview({ filePath, engine }),
    isImportable,
    isDirectory: (path) => stat(path).then((entry) => entry.isDirectory(), () => false),
    isPassing: (path) => isAppKeptDirectory(path) || temporary.some((base) => placeUnder(base, canonicalPath(path)) !== null),
  });
}
