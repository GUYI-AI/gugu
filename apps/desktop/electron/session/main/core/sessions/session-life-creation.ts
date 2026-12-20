import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { Session } from '@shared/core/sessions/sessions';
import { creationMessageId } from '@shared/core/sessions/session-life';
import { log } from '@main/lib/logger';
import { sessionLife } from './session-life';
import { mapSessionRowToSession } from './utils';
import { nativePublicationContext } from './native-publication-host';
import type { NativePublicationContext } from './native-publication-journal';
import { sessionName } from '@main/core/sessions/session-name';

/**
 * A new ACP session's creation turns are admitted at its launch, once per creation entry: the launch of a session made
 * elsewhere (another machine, the phone, an Agent card, an automation: launchCreatedSession), a spawn (startSpawnedSession),
 * agent.create, and for the desktop task page its own create-and-provision request (admitFirstMessages). Mounting a workspace never
 * admits them. Their message ids are stable, so a turn reached again (a replayed launch, a page opening a child its
 * launch already admitted) is the same single row.
 *
 * They become its first pending rows, so the first start carries no queue of its own. The first turn of a chat-page / dispatched task is typed so its gugu message lands before it is sent.
 * Without any turn the person opened an empty task: that is an explicit start.
 */
export async function admitCreationTurns(session: CreationTurns): Promise<void> {
  const personal = session.initialQueue?.some(turn => !turn.kind && (!turn.origin || turn.origin === 'manual'));
  const context = personal ? await nativePublicationContext(session.id) : null;
  if (!enqueueCreationTurns(session, context)) sessionLife().start(session.id, 'user-open');
}

type CreationTurns = Pick<Session, 'id' | 'initialQueue' | 'initialMessageId' | 'startupOrigin' | 'taskChatId'>;

/**
 * The desktop task page's launch: it creates its own session, then asks for its workspace; once that exists (a fresh
 * profile's first workspace is only registered then), the session's creation turns are admitted (their enqueue starts
 * it) in that same host call, before anything else can start it. Opening the page never starts it. `initialQueue` is only read
 * while it never ran: that is what keeps a reprovision of an old task from sending its first message again.
 */
export async function admitFirstMessages(sessionId: string, start = false): Promise<void> {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!row) throw new Error(`Session not found: ${sessionId}`);
  const session = mapSessionRowToSession(row, false, sessionName(row));
  // `start`: createAndProvision starts it now, before its workspace is awaited, so a stop pressed meanwhile holds it.
  if (session.runtime === 'acp' && (start || session.initialQueue?.length)) await admitCreationTurns(session);
  else if (start) sessionLife().start(session.id, 'user-open');
}

/** The task page mounted the workspace: a start that failed for want of it is tried again with the rows it holds (the page's Retry). */
export function startAfterWorkspace(sessionId: string): void {
  sessionLife().startAfterRepair(sessionId, 'workspace');
}

/**
 * The creation turns as the session's first pending rows (idempotent: stable message ids). Returns how many there are;
 * a desktop task page that creates its own session starts an empty one itself (lifeStart on open).
 */
export function enqueueCreationTurns(session: CreationTurns, context: NativePublicationContext | null = null): number {
  const queue = session.initialQueue ?? [];
  const life = sessionLife();
  const landsFirst = Boolean(session.initialMessageId && (session.startupOrigin === 'chat-page' || session.taskChatId));
  queue.forEach((turn, index) => {
    const messageId = creationMessageId(session, index);
    life.enqueue({
      sessionId: session.id, messageId, text: turn.text, kind: turn.kind ?? 'ordinary',
      ...(context && !landsFirst && !turn.kind && (!turn.origin || turn.origin === 'manual') ? { personalPublication: context } : {}),
      turn: index === 0 && landsFirst ? { kind: 'chat-page-first-turn' }
        : { kind: 'prompt', origin: turn.origin, ...(turn.hiddenContext ? { hiddenContext: turn.hiddenContext } : {}) },
    });
  });
  return queue.length;
}

/**
 * A creation that already needs the session's identity (agent.create, an App spawn) binds it first: identity is
 * its own persistent fact and the identity stage later reads it as bound. No half state: a binding whose row could
 * not be written is removed in the same step and the failure is raised; a failed binding creates nothing.
 */
export async function bindIdentityThenCreate<T>(bind: () => Promise<void>, create: () => Promise<T>, unbind: () => Promise<void>): Promise<T> {
  await bind();
  try {
    return await create();
  } catch (error) {
    await unbind();
    throw error;
  }
}

const creating = new Set<string>();

/**
 * One create per existing identity at a time: its binding is unique, so a concurrent second create for the same
 * agent is refused loudly instead of racing to rebind it. Returns the release for when the create settles.
 */
export function claimIdentityCreation(agentUserId: string): () => void {
  if (creating.has(agentUserId)) throw new Error(`agent ${agentUserId} is already being created on this device; its binding is unique`);
  creating.add(agentUserId);
  return () => { creating.delete(agentUserId); };
}

/** @@@one-provision - Opened before a creation's start; answering waits 15 s from then for its identity, else unregisters. */
export function bindAtCreation(sessionId: string): (answering: boolean) => Promise<string | null> {
  const begun = Date.now();
  const { outcome, cancel } = sessionLife().awaitStartIdentity(sessionId);
  const failed = outcome.catch((error: unknown) => `failed: ${String(error)}`);
  return async (answering) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = answering ? await Promise.race([failed, new Promise<string>((resolve) => { timer = setTimeout(resolve, 15_000, 'timeout'); })]) : 'ended';
    clearTimeout(timer);
    if (result === 'timeout' || !answering) cancel();
    log.info('[one-provision] creation answered', { sessionId, outcome: result, ms: Date.now() - begun });
    return result === 'bound' || result === 'ended' ? null
      : result === 'timeout' ? `Session ${sessionId}: its start is still binding its identity after 15 s` : result;
  };
}

/** A session asked for its address before any start bound one (an import's first files): started now, answered once
 *  that start bound it. A start that ended (Stop, sign-out, delete) or a refused start fails the read. */
export async function startToBind(sessionId: string): Promise<void> {
  const { outcome, cancel } = sessionLife().awaitStartIdentity(sessionId);
  try { sessionLife().startIfNeverHeld(sessionId); } catch (error) { cancel(); throw error; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([outcome, new Promise<'timeout'>((resolve) => { timer = setTimeout(resolve, 15_000, 'timeout'); })])
    .finally(() => clearTimeout(timer));
  if (result === 'timeout') cancel();
  if (result !== 'bound') throw new Error(`Session ${sessionId}: ${result === 'timeout' ? 'its start is still binding its identity after 15 s' : 'its start ended before binding an identity'}`);
}
