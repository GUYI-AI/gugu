import { isAbsolute } from 'node:path';
import { canonicalPathAsync, placeUnder, type CanonicalPath } from '@gugu/session-core/files';
import { isImplicitSessionHomeProjectId } from '@shared/core/projects/session-home-project';
import { SESSION_HOME_SECTION_KEY, isSessionHomeDirectory } from '@shared/core/session-history/session-history';
import { findRepoRoot } from './repo-root';
import { createLogger } from '../../../../foundation/lib/logger';

const log = createLogger('session-history/groups');

/**
 * `failed`: why this folder could not be grouped this time, as its errno (`unreadable` when there is none: no exception's own
 * text leaves this module); it stands by itself, and the next request reads it again.
 */
type LocalSessionGroup = { key: string | null; label: string | null; failed?: string };
/** Folders grouped at once: each reads one entry at a time, so this bounds the descriptors a request holds. */
const GROUPING_READS = 16;
type SessionProject = { projectId: string; projectPath: CanonicalPath; projectName: string };

/**
 * The history list and Apps group native transcripts by the same registered projects and repository boundaries. A
 * transcript's directory is the agent's own record of it: put in its one spelling here (`@@@canonical-path`), where it
 * enters, before it is compared with a project's.
 * @@@groups-off-loop - one request groups thousands of transcripts in a few hundred folders: each folder is read once, off
 * the event loop (every other request of the window waits behind a synchronous read), then rows are grouped by lookup.
 */
export async function localGroupsOf(projects: SessionProject[], directories: Iterable<string | null>): Promise<(directory: string | null) => LocalSessionGroup> {
  const projectPaths = [...new Map(projects.map((project) => [project.projectPath, project])).values()]
    .filter((project) => !isImplicitSessionHomeProjectId(project.projectId))
    .map((project) => ({ key: project.projectPath, label: project.projectName }))
    .sort((a, b) => b.key.length - a.key.length);
  const isAtOrUnder = (path: CanonicalPath, base: CanonicalPath) => placeUnder(base, path) !== null;
  const groupOf = async (named: string): Promise<LocalSessionGroup> => {
    if (isSessionHomeDirectory(named)) return { key: SESSION_HOME_SECTION_KEY, label: null };
    if (!isAbsolute(named)) return { key: named, label: null };
    const directory = await canonicalPathAsync(named);
    const root = await findRepoRoot(directory);
    const boundary = root ? await canonicalPathAsync(root) : directory;
    return projectPaths.find((project) => isAtOrUnder(directory, project.key) && isAtOrUnder(project.key, boundary))
      ?? { key: boundary, label: null };
  };
  const named = [...new Set([...directories].filter((directory): directory is string => !!directory))];
  const groups = new Map<string, LocalSessionGroup>();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(GROUPING_READS, named.length) }, async () => {
    while (next < named.length) {
      const directory = named[next++]!;
      // One folder that could not be read is not the list's failure: its rows stand by themselves, said, never cached.
      groups.set(directory, await groupOf(directory).catch((error: unknown) => {
        const code = (error as NodeJS.ErrnoException)?.code ?? null;
        log.error({ directory, code, error: String(error) }, 'session folder not grouped; listed by itself this time');
        return { key: directory, label: null, failed: typeof code === 'string' ? code : 'unreadable' };
      }));
    }
  }));
  return (directory) => {
    if (!directory) return { key: null, label: null };
    const group = groups.get(directory);
    if (!group) throw new Error(`Session folder was not grouped: ${directory}`);
    return group;
  };
}
