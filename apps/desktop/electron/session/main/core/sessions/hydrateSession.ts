import { eq } from 'drizzle-orm';
import { isProviderSessionMissingError } from '@gugu/session-core/acp';
import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { sessionRowInProject } from './session-row-in-project';
import { getPlugin } from '../agents/plugin-registry';
import { resolveSession } from '../projects/utils';
import { mapSessionRowToSession } from './utils';
import { clearProviderSessionMissing, markProviderSessionMissing } from './mark-provider-session-missing';
import { setProviderSessionId } from './set-session-id';
import { sessionLife } from './session-life';
import { recordState } from '../session-timeline/session-rows';
import { sessionHasRecordedTurn } from '../session-timeline/recorded-turn';
import { sessionEngine } from './session-process';

/**
 * Bring a session up for whoever asked (a page opening it, a restart, a delivery waking it). Life owns the start of a
 * session it owns: this asks Life and waits for the run to come up or fail; ACP never waits here (its page reads Life).
 */
export async function hydrateSession(
  projectId: string,
  sessionId: string,
  origin?: 'retry'
): Promise<void> {
  const row = await sessionRowInProject(projectId, sessionId);
  if (row.runtime === 'acp') return;
  try {
    await sessionLife().startAndAwait(sessionId, origin === 'retry' ? 'retry' : 'user-open');
  } catch (error) {
    // A remounted page lost its Stop receipt. The hold still blocks launch; only the host can say the pane is gone.
    if (!origin && error instanceof Error && error.message === guguCatalogReasonCode('previous-terminal')
      && await sessionEngine(sessionId) === 'gone') {
      throw new Error(guguCatalogReasonCode('previous-terminal-stopped'));
    }
    throw error;
  }
}

/**
 * Does the engine have this session's conversation? Every first-start-or-resume decision of a terminal is this answer.
 * An id of the engine's own was reported by it. Otherwise an engine that does not take Gugu's id has none; one that does
 * is asked through its record; one whose record cannot be asked is known by the column, written once its run was up.
 */
export async function engineHasConversation(sessionId: string): Promise<boolean> {
  const row = db.select({ provider: sessions.provider, providerSessionId: sessions.providerSessionId })
    .from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row) throw new Error(`Session ${sessionId} not found`);
  if (row.providerSessionId && row.providerSessionId !== sessionId) return true;
  if (!takesGuguSessionId(row.provider, sessionId)) return false;
  switch (await recordState(sessionId, { providerSessionId: sessionId })) {
    case 'present':
    case 'unreadable': return true;
    // No record, yet it was started and said something: the record was lost, and the resume says so.
    case 'absent': return row.providerSessionId !== null && await keptATurn(sessionId);
    case 'unasked': return row.providerSessionId !== null;
  }
}

/** Asked when the record is known to be absent: with no turn kept either, asking for one ends in that record not being found. */
async function keptATurn(sessionId: string): Promise<boolean> {
  try {
    return await sessionHasRecordedTurn(sessionId);
  } catch (error) {
    if ((error as Error).name === 'SessionRecordNotFoundError') return false;
    throw error;
  }
}

function takesGuguSessionId(provider: string | null, sessionId: string): boolean {
  if (!provider) return true;
  const plugin = getPlugin(provider);
  if (plugin.capabilities.sessions.resumeNeedsProviderId) return false;
  return plugin.behavior.sessions?.validateProviderSessionId?.(sessionId) ?? true;
}

/**
 * The terminal's run is up: an engine that takes Gugu's id has this conversation under it (one that names its own has
 * reported that by now, or has none), and a fork it was started with has been made.
 */
export async function recordStartedConversation(sessionId: string): Promise<void> {
  const row = db.select({ provider: sessions.provider, config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row) return;
  if (takesGuguSessionId(row.provider, sessionId)) await setProviderSessionId(sessionId, sessionId, null);
  if (row.config?.type === 'pty' && row.config.forkFromProviderSessionId) {
    const { forkFromProviderSessionId: _forked, ...rest } = row.config;
    db.update(sessions).set({ config: rest }).where(eq(sessions.id, sessionId)).run();
  }
}

/**
 * A resume whose engine ended by itself, with no record where a resume reads one (deleted, or only an archive is left).
 * A terminal only shows the engine's words, so the absent record is how the host learns the conversation is gone.
 */
export async function markLostRecord(sessionId: string, resumedId: string): Promise<void> {
  if (await recordState(sessionId, { archived: false }) === 'absent') await markProviderSessionMissing(sessionId, resumedId);
}

/**
 * The terminal leg's process mechanism: spawn (or reattach) this session's PTY. Returns false when there is nothing to
 * spawn because the engine no longer has the session's record.
 */
export async function spawnPtySession(
  projectId: string,
  sessionId: string
): Promise<boolean> {
  let row = await sessionRowInProject(projectId, sessionId);
  // A session marked missing is still tried: session-life starts it again only on new input to check whether the
  // record is back, and a failed resume below marks it missing again.
  const mount = resolveSession(projectId, sessionId);
  if (!mount) throw new Error('Session not found');

  const config = row.config;
  const isResuming = await engineHasConversation(sessionId);
  // Found by its record alone (the run that wrote it never came up): the resume names it as any other does.
  if (isResuming && row.providerSessionId === null) {
    await setProviderSessionId(sessionId, sessionId, null);
    row = { ...row, providerSessionId: sessionId };
  }
  // A fork is made from its source until the engine has the conversation it made.
  const forkSource = !isResuming && config?.type === 'pty' ? config.forkFromProviderSessionId : undefined;

  try {
    await mount.sessions.startSession(
      mapSessionRowToSession(row, isResuming),
      undefined,
      isResuming,
      isResuming ? undefined : config?.initialPrompt,
      forkSource
    );
    // It resumed, so the record is there: a "missing" mark from an earlier start no longer holds (the ACP host does the
    // same once its session id comes back).
    if (isResuming && row.providerSessionId) await clearProviderSessionMissing(sessionId, row.providerSessionId);
  } catch (error) {
    if (
      isResuming && row.providerSessionId &&
      isProviderSessionMissingError(error, { resumingProviderSessionId: row.providerSessionId }) &&
      (await markProviderSessionMissing(sessionId, row.providerSessionId))
    ) {
      return false;
    }
    throw error;
  }
  return true;
}
