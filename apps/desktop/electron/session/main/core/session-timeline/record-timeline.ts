import { app } from 'electron';
import { rm, stat } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import type { RecordLineageNode, SessionRecordLocator, SessionTimeline, TailDeliveryError } from '@gugu/session-core/session-record';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import type { HostTurnEnd } from '@gugu/session-core/session-record/host-turn-end';
import { sqlite } from '@main/db/client';
import { log } from '@main/lib/logger';
import { nativePromptReceipt, promptTurnByNativeId, promptTurnsByReceipt } from '../sessions/native-prompt-receipts';
import { ptyTurnEnds, recordPtyEngineEnd } from '../sessions/pty-turn-ends';
import { sessionEngine, sessionProcess } from '../sessions/session-process';
import { dropTimelineArchive } from './archive-store';
import { initializeDisplayLease, tryWithDisplayGcLease } from './display-lease';
import { attachSessionDisplay } from './display-reader';
import { sessionDisplayDirectory } from './display-store';
import type { openDisplayTimeline } from './display-timeline';
import { createFoldClient, type FoldClient } from './fold-client';
import type { FoldJob, FoldPriority, FoldRequest } from './fold';
import { readSessionRow, remoteAnswerFor } from './session-rows';
import { countTurnHandover } from './turn-handovers';

type RecordSelection = {
  sessionId: string;
  locator: SessionRecordLocator | null;
  journal?: SessionRecordLocator | null;
  parentLineage?: readonly RecordLineageNode[];
  answerableQuestions?: boolean;
  hostEnds?: readonly HostTurnEnd[];
};

type TimelineReader = Omit<RecordSelection, 'sessionId' | 'hostEnds'> & {
  conversationId: string;
  onError?: (error: unknown) => void;
  /** A settling watcher reads the last committed native turn. It holds no interactive state of its own. */
  settling?: boolean;
};

/** A null factory is an explicit unavailable state (used by host setup and tests). */
export type SessionTimelineFactory = (input: TimelineReader) => Promise<SessionTimeline>;

type OpenDisplay = Awaited<ReturnType<typeof openDisplayTimeline>>;
type Writer = {
  request: FoldRequest;
  head: DisplayHead;
  open: OpenDisplay;
  errors: Set<(error: unknown) => void>;
  readers: Set<() => Promise<void>>;
  health: { failure?: TailDeliveryError };
};

const writers = new Map<string, Writer>();
const pending = new Map<string, Promise<void>>();
let foldClient: FoldClient | null = null;
let displayResetGeneration = 0;

/** Serialize preparation, writer creation and shutdown for each display directory. */
function coordinate<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  const result = (pending.get(sessionId) ?? Promise.resolve()).then(work);
  const done = result.then(() => undefined, () => undefined).finally(() => {
    if (pending.get(sessionId) === done) pending.delete(sessionId);
  });
  pending.set(sessionId, done);
  return result;
}

function foldRequest(input: RecordSelection): FoldRequest | null {
  const locator = input.locator ?? input.journal;
  if (!locator) return null;
  return {
    locator, sessionId: input.sessionId, userData: app.getPath('userData'), hostDatabase: sqlite.name,
    journal: input.locator && input.journal ? input.journal : undefined,
    parentLineage: input.parentLineage, answerableQuestions: input.answerableQuestions, hostEnds: input.hostEnds,
  };
}

export function missingRecord(id: string): Error {
  return Object.assign(new Error(`The session record ${id} is no longer available`), { name: 'SessionRecordNotFoundError' });
}

const existingSession = (id: string) => readSessionRow(id, { includeArchived: true });

function serves(writer: Writer, request: FoldRequest): boolean {
  const { locator } = request;
  const held = writer.request.locator;
  return writer.request.userData === request.userData && held.harness === locator.harness
    && held.providerSessionId === locator.providerSessionId && held.agentId === locator.agentId
    && (!locator.recordPath || locator.recordPath === held.recordPath || locator.recordPath === writer.head.source.path);
}

/** A failed fold stays a read failure: repeating the raw read on the main thread can take down every session. */
async function prepare(request: FoldRequest, priority: FoldPriority, repair?: FoldJob['repair']): Promise<DisplayHead> {
  try {
    const client = foldClient ??= createFoldClient((message, detail) => log.warn(message, detail), undefined,
      (message, detail) => log.info(message, detail));
    return await (repair ? client.fold({ ...request, priority }, repair) : client.fold({ ...request, priority }));
  } catch (error) {
    log.warn('sessionTimeline: fold thread failed', { sessionId: request.sessionId, error: String(error) });
    throw error;
  }
}

/** Search and the recorded-turn check enter through the same writer coordinator as an open conversation. */
export async function prepareSessionDisplayForIndex(input: RecordSelection,
  repair?: FoldJob['repair']): Promise<{ userData: string; head: DisplayHead } | null> {
  return coordinate(input.sessionId, async () => {
    const row = existingSession(input.sessionId);
    if (!row) return null;
    const request = foldRequest({ ...input, answerableQuestions: input.answerableQuestions ?? remoteAnswerFor(row) });
    if (!request) return null;
    let writer = writers.get(request.sessionId);
    // A queued index request can still name the source of a conversation that has since forked.
    if (writer && !serves(writer, request)) return null;
    if (writer?.health.failure) {
      await stopWriter(writer);
      if (!existingSession(request.sessionId)) return null;
      writer = undefined;
    }
    const head = await displayForIndex(request, writer, repair);
    return head && existingSession(request.sessionId) ? { userData: request.userData, head } : null;
  });
}

function displayForIndex(request: FoldRequest, writer: Writer | undefined, repair?: FoldJob['repair']): Promise<DisplayHead | null> {
  if (!writer) return prepare(request, 'background', repair);
  return repair ? writer.open.repair(repair) : flushWriter(writer);
}

async function flushWriter(writer: Writer): Promise<DisplayHead> {
  await writer.open.timeline.catchUp();
  return writer.head = await writer.open.flush();
}

async function stopWriter(writer: Writer): Promise<void> {
  writers.delete(writer.request.sessionId);
  const releases = await Promise.allSettled([...writer.readers].map(release => release()));
  try { await writer.open.close(); }
  catch (error) {
    // Close still tries to catch up before releasing the native source and the display store.
    const failure = writer.health.failure;
    if (!failure || (error !== failure && error !== failure.cause)) throw error;
  }
  for (const release of releases) if (release.status === 'rejected') throw release.reason;
}

/** Drain the old service instances before the next request can lease the same conversation. */
export function resetSessionDisplayWriters(): Promise<void> {
  displayResetGeneration += 1;
  const ids = new Set([...writers.keys(), ...pending.keys()]);
  return Promise.all([...ids].map(sessionId => coordinate(sessionId, async () => {
    const writer = writers.get(sessionId);
    if (writer) await stopWriter(writer);
  }).catch(error => log.warn('sessionTimeline: display reset close failed', { sessionId, error: String(error) })))).then(() => {});
}

/** Called after the permanent delete removes the session row, so no later prepare can recreate its display. */
export async function dropSessionDisplay(sessionId: string): Promise<void> {
  const [stopped] = await Promise.allSettled([coordinate(sessionId, async () => {
    const writer = writers.get(sessionId);
    if (writer) await stopWriter(writer);
  })]);
  // The index worker closes its read handle before replying. Wait outside the write coordinator.
  const { waitForSessionIndexDisplayReaders } = await import('../session-index/session-index');
  await waitForSessionIndexDisplayReaders(sessionId);
  if (stopped.status === 'rejected') log.warn('sessionTimeline: display close failed', { sessionId, error: String(stopped.reason) });
  const session = { userData: app.getPath('userData'), sessionId };
  const directory = sessionDisplayDirectory(session.userData, sessionId);
  try { await stat(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await initializeDisplayLease(session);
  // Drain application owners first. The exclusive lease covers independent readers across processes.
  const remove = () => rm(directory, { recursive: true, force: true });
  while (!(await tryWithDisplayGcLease(session, remove)).acquired) await setTimeout(10);
}

/**
 * An archived session keeps no display (owner 12-04): its record stays, and unarchiving folds a new display on the next
 * open. A display that is open or read right now stays; closing its last reader, or the boot sweep, drops it later.
 */
export function dropArchivedSessionDisplay(sessionId: string): Promise<boolean> {
  return coordinate(sessionId, async () => {
    if (writers.has(sessionId) || !existingSession(sessionId)?.archivedAt) return false;
    await dropTimelineArchive(sessionId);
    const session = { userData: app.getPath('userData'), sessionId };
    const directory = sessionDisplayDirectory(session.userData, sessionId);
    try { await stat(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    await initializeDisplayLease(session);
    return (await tryWithDisplayGcLease(session, () => rm(directory, { recursive: true, force: true }))).acquired;
  });
}

function lease(writer: Writer, { onError, settling }: TimelineReader): SessionTimeline {
  const { sessionId } = writer.request;
  if (onError) writer.errors.add(onError);
  let released: Promise<void> | undefined;
  let revoked = false;
  const release = () => {
    revoked = true;
    return released ??= detach().finally(() => {
      if (onError) writer.errors.delete(onError);
      writer.readers.delete(release);
      if (writer.readers.size || writers.get(sessionId) !== writer) return;
      void coordinate(sessionId, async () => {
        if (!writer.readers.size && writers.get(sessionId) === writer) await stopWriter(writer);
      }).then(() => dropArchivedSessionDisplay(sessionId))
        .catch(error => log.warn('sessionTimeline: display close failed', { sessionId, error: String(error) }));
    });
  };
  const timeline = new Proxy(writer.open.timeline, {
    get(target, key) {
      if (key === 'dispose') return () => { void release(); };
      if (revoked) throw missingRecord(sessionId);
      const member = Reflect.get(target, key, target);
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
  const detach = settling ? async () => {} : attachSessionDisplay(timeline, writer.open.store, {
    diskEpoch: writer.head.epoch,
    refresh: () => coordinate(sessionId, () => {
      if (writers.get(sessionId) !== writer) throw new Error('The session display writer has closed');
      return flushWriter(writer);
    }),
  });
  writer.readers.add(release);
  return timeline;
}

const defaultTimelineFactory: SessionTimelineFactory = async input => {
  const { locator, conversationId: sessionId } = input;
  const row = existingSession(sessionId);
  if (!row) throw missingRecord(sessionId);
  const hostTurnEnds = row.runtime !== 'acp' && locator ? ptyTurnEnds(sessionId, locator.providerSessionId) : undefined;
  const request = foldRequest({ ...input, sessionId, hostEnds: hostTurnEnds?.read(),
    answerableQuestions: input.answerableQuestions ?? remoteAnswerFor(row) });
  if (!request) throw new Error(`session ${sessionId}: neither a record nor a journal to read`);

  const generation = displayResetGeneration;
  const checkReset = () => {
    if (generation !== displayResetGeneration) throw new Error('会话时间线服务在这份记录打开的过程中被重置了');
  };
  const timeline = await coordinate(sessionId, async () => {
    checkReset();
    if (!existingSession(sessionId)) throw missingRecord(sessionId);
    const prior = writers.get(sessionId);
    if (prior && !prior.health.failure && serves(prior, request)) return lease(prior, input);
    if (prior) {
      await stopWriter(prior);
      checkReset();
      if (!existingSession(sessionId)) throw missingRecord(sessionId);
    }
    // A settling watcher reads in the background; anything else is a person opening the conversation.
    const head = await prepare(request, input.settling ? 'background' : 'opened');
    checkReset();
    if (!existingSession(sessionId)) throw missingRecord(sessionId);
    const { readRecordImage, TailDeliveryError } = await import('@gugu/session-core/session-record');
    const { openDisplayTimeline } = await import('./display-timeline');
    const errors = new Set<(error: unknown) => void>();
    const health: Writer['health'] = {};
    const open = await openDisplayTimeline(request, {
      onError: error => {
        if (error instanceof TailDeliveryError) health.failure ??= error;
        for (const report of errors) report(error);
      },
      readRecordImage,
      maintenance: () => foldClient?.maintain({ userData: request.userData, sessionId }),
      hostTurnEnds,
      repair: position => prepare({ ...request, hostEnds: hostTurnEnds?.read() }, 'viewing', position),
      answerableQuestions: request.answerableQuestions,
      hostPrompts: digest => nativePromptReceipt(sessionId, digest),
      promptTurns: { byReceipt: digest => promptTurnsByReceipt(sessionId, digest), byNativeId: id => promptTurnByNativeId(sessionId, id) },
      // @@@turn-identity: record every handover so we can see where the record kept a different id.
      onTurnHandedOver: outcome => {
        countTurnHandover(request.locator.harness, outcome);
        if (outcome !== 'kept') log.warn('turn identity: record turn kept its own id', { sessionId, harness: request.locator.harness, reason: outcome });
      },
    });
    try {
      checkReset();
      if (health.failure) throw health.failure;
      if (!existingSession(sessionId)) throw missingRecord(sessionId);
    } catch (error) { await open.close(); throw error; }
    const writer = { request, head, open, errors, health, readers: new Set<() => Promise<void>>() };
    writers.set(sessionId, writer);
    return lease(writer, input);
  });
  try {
    // Observe only an uncovered native turn. Reopening an ended record must not create new end facts.
    const last = timeline.getSnapshot().turns.at(-1);
    if (hostTurnEnds && locator && last && !last.outcome && last.startedAt !== undefined
      && row.agentStatus !== 'working' && row.agentStatus !== 'needs_user' && await sessionEngine(sessionId) === 'gone') {
      const latest = readSessionRow(sessionId, { includeArchived: true });
      if (latest?.providerSessionId === locator.providerSessionId && latest.runtime !== 'acp'
        && latest.agentStatus !== 'working' && latest.agentStatus !== 'needs_user' && !sessionProcess(sessionId)) {
        recordPtyEngineEnd(sessionId, Date.now(), true, last.startedAt);
      }
    }
    return timeline;
  } catch (error) {
    timeline.dispose();
    throw error;
  }
};

export let timelineFactory: SessionTimelineFactory | null = defaultTimelineFactory;

export function setSessionTimelineFactory(next: SessionTimelineFactory | null): void {
  timelineFactory = next;
}
