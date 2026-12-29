import { basename, dirname, join, resolve } from 'node:path';
import { appendAgentHomeHistory, ensureAgentHome, planAgentHomeHistory } from '@gugu/session-core/agents/plugins/helpers';
import { appShutdownSignal } from '@main/app/app-shutdown';
import { resolveAgentHomeRoot } from '@main/core/agents/agent-home';
import { managedAgentHome } from '@main/core/agents/agent-homes';
import { log } from '@main/lib/logger';
import { importError } from '@shared/core/session-import/import-error-code';

type ManagedHome = NonNullable<ReturnType<typeof managedAgentHome>>;

/**
 * Claude Code runs in Gugu's own root and resumes only what it finds there, so a conversation imported from the person's
 * root is copied over before it is bound (Codex: `importCodexSession`). Left where it was, the first start opens an empty
 * session. The original is never written. Returns the transcript the session goes on with.
 */
export async function bringClaudeRecord(filePath: string, home: ManagedHome, signal: AbortSignal): Promise<string> {
  // `<root>/projects/<folder>/<session>.jsonl`; the host has checked the file against the roots it scans (`preview`).
  const folder = dirname(filePath);
  const userConfigRoot = dirname(dirname(folder));
  if (resolve(userConfigRoot) === resolve(home.configRoot)) return filePath;
  const id = basename(filePath, '.jsonl');
  const transcript = `projects/${basename(folder)}/${id}.jsonl`;
  // This session's files only: walking every project of a long history takes seconds.
  const source = { ...home, userConfigRoot, upgradeHistory: [transcript, `projects/${basename(folder)}/${id}`, `file-history/${id}`, 'todos'] };
  await ensureAgentHome(home);
  const plan = await planAgentHomeHistory(source, Number.POSITIVE_INFINITY, { sessionIds: new Set([id.toLowerCase()]), includeShared: false });
  if (!plan.paths.includes(transcript)) throw new Error(`Claude transcript is not a session file: ${basename(filePath)}`);
  // A copy Gugu already went on with is kept; one the person has since added to is brought up to date.
  await appendAgentHomeHistory(source, plan.paths, { signal, validate: async () => {}, extend: true });
  return join(home.configRoot, transcript);
}

export async function managedClaudeRecord(filePath: string): Promise<string> {
  try {
    // Finish the one-time carry of Gugu's own chats first: both write the same folder.
    await resolveAgentHomeRoot('claude');
    const home = managedAgentHome('claude');
    if (!home) throw new Error('Claude Code has no managed configuration root');
    return await bringClaudeRecord(filePath, home, appShutdownSignal);
  } catch (error) {
    appShutdownSignal.throwIfAborted();
    // ❌ Bound without its record: it would open as an empty session under the old one's name.
    log.warn('[session-import] Claude conversation could not be copied', { error, filePath });
    throw importError('session-create-failed', basename(filePath));
  }
}
