import { isAbsolute, resolve } from 'node:path';
import { canonicalPath } from '@gugu/session-core/files';
import { gitErrorMessage, isNotRepositoryInspectionError } from '@gugu/session-core/git';
import type { ManagedSessions } from '@gugu/core';
import { engineIdForAgentType } from '@gugu/core/shared/agentModelSelection';
import { TRANSCRIPT_SOURCE_IDS, type TranscriptSource } from '@gugu/core/shared/types/transcripts';
import * as sessionServices from '../session-extension-services';
import { parseRepositoryRef } from '@shared/repository-ref';
import { sessionPageNumber, type AppSessionGroup, type AppSessionIndex } from '@shared/extensions/app-sessions';
import { createLogger } from '../../../../foundation/lib/logger';

const log = createLogger('apps/sessions');

const invalid = (message: string): never => { throw Object.assign(new Error(message), { code: 'invalid' }); };
function sourceOf(value: unknown): TranscriptSource | undefined {
  if (value === undefined) return undefined;
  if (!TRANSCRIPT_SOURCE_IDS.includes(value as TranscriptSource)) return invalid(`source is ${TRANSCRIPT_SOURCE_IDS.join(' or ')}`);
  return value as TranscriptSource;
}

type SessionFacts = Awaited<ReturnType<typeof sessionServices.sessionIndexFacts>>[0][number];

/**
 * Gugu's own sessions by the id their engine records them under, each with the record file the engine itself reported:
 * what an App may see outside the person's own homes. A wrapper keeps its records in a folder only that file names.
 */
const guguSessions = (rows: readonly Pick<SessionFacts, 'id' | 'providerSessionId' | 'provider' | 'config'>[]): ManagedSessions =>
  new Map(rows.map(({ id, providerSessionId, provider, config }) => {
    const source = TRANSCRIPT_SOURCE_IDS.find((candidate) => engineIdForAgentType(candidate) === provider);
    const record = config?.nativeRecord;
    return [providerSessionId ?? id, source && record?.providerSessionId === providerSessionId ? { source, path: record.path } : null];
  }));

export async function indexSessionsForApp(args: Record<string, unknown>): Promise<AppSessionIndex> {
  const source = sourceOf(args.source);
  const offset = sessionPageNumber(args.offset, 'offset', 0);
  const limit = sessionPageNumber(args.limit, 'limit', 100);
  if (args.groupPaths !== undefined && (!Array.isArray(args.groupPaths)
    || !args.groupPaths.every((path) => typeof path === 'string' && isAbsolute(path)))) {
    return invalid('groupPaths is an array of absolute directories');
  }
  const groupPaths = (args.groupPaths as string[] | undefined) ?? [];
  let cwd: string | undefined;
  if (args.project !== undefined) {
    if (typeof args.project !== 'string' || !isAbsolute(args.project)) return invalid('project is an absolute directory');
    cwd = canonicalPath(args.project);
  }
  const [sessionProjects, registeredRemotes] = await sessionServices.sessionIndexFacts();
  const [page, [{ localGroupsOf }, { findRepoRoot }]] = await Promise.all([
    sessionServices.getLocalSessionSource().then(reader => reader.list({ engine: source, cwd, offset, limit, managed: guguSessions(sessionProjects) })),
    sessionServices.sessionHistoryGrouping(),
  ]);
  const localGroupOf = await localGroupsOf(sessionProjects, [...page.rows.map((row) => row.cwd), ...groupPaths.map((path) => resolve(path))]);
  const remotes = new Map<string, string | null>(registeredRemotes.map(({ path, url }) => [path, url]));
  const repositories = new Map<string | null, Promise<Pick<AppSessionGroup, 'repositoryUrl' | 'repositoryError'>>>();
  // @@@group-repository - `findRepoRoot` only reads the disk (a `.git` there), so git has the last word: a folder git calls
  // "not a repository" (an empty `.git`) is a plain folder; any other failure is this group's, said on it, never the index's.
  const repositoryOf = async (key: string): Promise<Pick<AppSessionGroup, 'repositoryUrl' | 'repositoryError'>> => {
    if (remotes.has(key)) return { repositoryUrl: parseRepositoryRef(remotes.get(key))?.repositoryUrl };
    if (!isAbsolute(key)) return {};
    let root: string | null;
    try {
      root = await findRepoRoot(key);
    } catch (error) {
      // Its disk could not be read this time: said on this group, never the index's failure, and read again next time.
      log.error({ directory: key, code: (error as NodeJS.ErrnoException)?.code ?? null, error: String(error) }, 'repository root not read');
      return { repositoryError: 'This folder could not be read just now; it is read again on the next request.' };
    }
    if (root !== key) return {};
    try {
      return { repositoryUrl: await (await sessionServices.fileRuntime()).repositoryOrigin(key) };
    } catch (error) {
      return isNotRepositoryInspectionError(error) ? {} : { repositoryError: gitErrorMessage(error) };
    }
  };
  const groupOf = async (directory: string | null): Promise<AppSessionGroup> => {
    const { failed, ...group } = localGroupOf(directory);
    if (failed) return { ...group, groupError: failed };
    if (!group.key) return group;
    if (!repositories.has(group.key)) repositories.set(group.key, repositoryOf(group.key));
    const { repositoryUrl, repositoryError } = await repositories.get(group.key)!;
    return { ...group, ...(repositoryUrl ? { repositoryUrl } : {}), ...(repositoryError ? { repositoryError } : {}) };
  };
  const next = offset + page.rows.length;
  return {
    rows: await Promise.all(page.rows.map(async ({ engine, ...row }) => ({ source: engine, ...row, group: await groupOf(row.cwd) }))),
    groups: await Promise.all(groupPaths.map(async (path) => ({ path, group: await groupOf(resolve(path)) }))),
    total: page.matched, pending: page.pending, stale: page.stale,
    nextOffset: next < page.matched ? next : null,
  };
}

export async function readSessionForApp(args: Record<string, unknown>) {
  const source = sourceOf(args.source);
  if (!source || typeof args.filePath !== 'string' || !args.filePath) return invalid('read names a source and an indexed filePath');
  if (args.view !== undefined && args.view !== 'conversation' && args.view !== 'context') return invalid('view is conversation or context');
  const [sessions] = await sessionServices.sessionIndexFacts();
  return (await sessionServices.getLocalSessionSource()).read({ filePath: args.filePath, source, managed: guguSessions(sessions), view: args.view, offset: sessionPageNumber(args.offset, 'offset', 0), limit: sessionPageNumber(args.limit, 'limit', 50) });
}
