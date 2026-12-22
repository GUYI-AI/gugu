import { nativePublicationResult, onNativePublicationState } from '../sessions/native-publication-host';
import {
  type RecordCursor,
  type SessionpageSessionEvent,
  type SessionpageSessionSubscribeRequest,
} from '@gugu/session-core/session-record';
import { tapMainEvents } from '@main/lib/events';
import { onNativeMessagePreviewChanged } from './native-preview-events';
import { log } from '@main/lib/logger';
import {
  sessionChangedChannel,
  sessionLifeViewChannel,
} from '@shared/core/sessions/sessionEvents';
import { opensOnJournal, readSessionRow, recordReadable } from './session-rows';
import { stopRecordWait, waitForRecord } from './record-arrival';
import { sessionLife } from '@main/core/sessions/session-life';
import { acquireForReader, entries, evict, fail, foldProcessEnd, onRecordSourceFailed, release, standInOutdated, type FoldProcessEnd, type SessionTimelineFailure, type SessionTimelineResult, type TimelineEntry } from './timeline-entries';

/** 正文订阅:接上、跟着行换记录、记录源失败时的出口。 */

type ActiveSubscription = {
  conversationId: string;
  stop: () => void;
  fail?: (error: { code: string; message: string }) => void;
  /** The fold process ended under this timeline: one reading it opens the session again (@@@fold-process-ended). */
  processEnded?: (entry: TimelineEntry, error: { code: string; message: string }, ended: FoldProcessEnd) => void;
};

const subscriptions = new Map<string, ActiveSubscription>();

/** A cursor of no timeline's epoch: the one it is given to answers with a reset and a whole snapshot. */
const NO_EPOCH: RecordCursor = { epoch: 'record-moved', seq: 0 };

/** A session in one of these life kinds runs no agent: no record is coming from it (session-life `terminal`). */
const SESSION_STOPPED: ReadonlySet<string> = new Set(['dormant', 'failed', 'archived']);

/**
 * @@@fold-process-ended - one process folds every open session, so one session it cannot hold ends the others' folds
 * with it. Those have nothing wrong with them: each subscription opens its session again (a new process, on from its
 * checkpoint) and goes on with a reset, as when a row moves to another record. Bounded for the session that may be why
 * (`foldProcessEnd`): one that ends each process it is read in would go round for good, so past this many within this
 * long its subscription fails as for a record. The others are not counted: they would be ended with it.
 */
const REOPENS = 5;
const REOPENS_WITHIN_MS = 10 * 60_000;

function recordSourceFailed(conversationId: string, error: unknown, failed: TimelineEntry | undefined): void {
  const failure = { code: 'record_watch_failed', message: (error as Error)?.message ?? String(error) };
  const reading = [...subscriptions.values()].filter((subscription) => subscription.conversationId === conversationId);
  const ended = foldProcessEnd(conversationId, error);
  if (ended) {
    if (!failed) return;
    // Out of the cache first: what they open is the next one.
    if (!failed.evicted) evict(failed);
    for (const subscription of reading) subscription.processEnded?.(failed, failure, ended);
    return;
  }
  for (const subscription of reading) subscription.fail?.(failure);
  const entry = entries.get(conversationId);
  if (entry) evict(entry);
}
onRecordSourceFailed(recordSourceFailed);

/** Native card subscriptions observe identity-only invalidations, never a full timeline/live model. */
export async function subscribePreview(
  input: SessionpageSessionSubscribeRequest,
  changed: () => void,
): Promise<SessionTimelineResult<{ subscriptionId: string }>> {
  const row = readSessionRow(input.conversationId);
  if (!row || row.runtime !== 'acp') return subscribe(input, changed);
  const subscriptionId = input.subscriptionId?.trim();
  if (!subscriptionId) return fail('invalid_subscription', 'subscriptionId 是必填的');
  unsubscribe(subscriptionId);
  let stopped = false;
  const notify = () => { if (!stopped) changed(); };
  const stops = [
    onNativeMessagePreviewChanged(id => { if (id === undefined || id === input.conversationId) notify(); }),
    tapMainEvents((channel, data) => {
      if (channel === sessionChangedChannel.name && (data as { sessionId?: string }).sessionId === input.conversationId) notify();
    }),
  ];
  subscriptions.set(subscriptionId, { conversationId: input.conversationId, stop: () => {
    stopped = true;
    for (const stop of stops) stop();
  } });
  return { ok: true, value: { subscriptionId } };
}

/** 订阅正文；同一个 subscriptionId 重连会替换前一条。预览使用上面的独立入口。 */
export async function subscribe(
  input: SessionpageSessionSubscribeRequest,
  emit: (event: SessionpageSessionEvent) => void,
  status?: (event: import('@gugu/session-core/session-record/contract').SessionpageRecordStatusEvent) => void
): Promise<SessionTimelineResult<{ subscriptionId: string; current: boolean }>> {
  const subscriptionId = input.subscriptionId?.trim();
  if (!subscriptionId) return fail('invalid_subscription', 'subscriptionId 是必填的');

  // 先登记再等时间线:等的那一会儿里线断了 / 退订了,拆的就是这一条,回来时不再接上(❌ 给死掉的线留一条孤儿)。
  unsubscribe(subscriptionId);
  let stopped = false;
  let teardown: (() => void) | null = null;
  // Widened by hand: TypeScript keeps a plain `null` initializer narrowed across the awaits below.
  let attached = null as { entry: TimelineEntry; cursor: RecordCursor } | null;
  let stopFollow = () => {};
  let stopPublication = () => {};
  let leaveRecordWait: (() => void) | null = null;
  // Arrivals followed that still found no record to read: past a few, the record is there but cannot be read. Say so.
  let arrivalsUnread = 0;
  let reopened: number[] = [];
  // Moves to a next timeline under way, and the failure of the one it is still on, met meanwhile.
  let attaching = 0;
  let lost = null as { code: string; message: string } | null;
  const mine = {
    conversationId: input.conversationId,
    stop: () => {
      if (stopped) return;
      stopped = true;
      stopFollow();
      stopPublication();
      leaveRecordWait?.();
      teardown?.();
    },
    fail: (error: { code: string; message: string }) => {
      if (stopped) return;
      status?.({ subscriptionId, error });
      mine.stop();
      forget();
    },
    processEnded: (entry: TimelineEntry, error: { code: string; message: string }, ended: FoldProcessEnd): void => {
      // Said again by every read the old timeline still tries until this left it: it is on its way already.
      if (attaching > 0) {
        if (attached?.entry === entry) lost = error;
        // The next one, gone before this was on it: `attach` reads the one after, and it counts as any other.
        else if (attached && spent(ended)) mine.fail(error);
        return;
      }
      if (attached?.entry === entry) reopen(error, ended);
    },
  };
  subscriptions.set(subscriptionId, mine);
  const forget = () => { if (subscriptions.get(subscriptionId) === mine) subscriptions.delete(subscriptionId); };

  const attach = async (cursor: RecordCursor | null): Promise<SessionTimelineResult<null>> => {
    const acquired = await acquireForReader(input.conversationId);
    if (!acquired.ok) return acquired;
    const entry = acquired.value;
    // The record is not written yet and a stand-in is held: keep it and wait. ❌ a stand-in made now: once the first
    // message has left its pending row, one made now says it as a finished turn, and the page would take the row still
    // showing the turn's progress over to that (the progress gone until the record lands, as if the turn had ended).
    if (acquired.notWritten && attached?.entry.standIn) {
      release(entry);
      if (acquired.waiting) awaitRecord(acquired.waiting);
      return stopped ? fail('unsubscribed', '订阅在建好之前就被退掉了') : { ok: true, value: null };
    }
    // Following, so the reader is shown something already: keep it until the new timeline has the live runtime's first
    // reading. ❌ attached at once: its first push would say no turn is running (a frame with the turn's progress gone,
    // 1–17 ms before the reading arrives). ❌ on a first attach: a stuck runtime must not keep a reader from the record.
    if (attached && entry !== attached.entry) await entry.liveRead;
    // Its fold failed, or the row moved on, meanwhile: the next one is read.
    if (entry.evicted && !stopped) {
      release(entry);
      return attach(cursor);
    }
    if (stopped || entry === attached?.entry) {
      release(entry);
      return stopped ? fail('unsubscribed', '订阅在建好之前就被退掉了') : { ok: true, value: null };
    }
    const attachment = { entry, cursor: cursor ?? entry.timeline.getCursor() };
    let unsubscribeTimeline: () => void;
    try {
      unsubscribeTimeline = entry.timeline.subscribe(cursor, (result) => {
        if (stopped) return;
        attachment.cursor = result.ok ? result.batch.cursor : result.snapshot.cursor;
        emit({ subscriptionId, result: nativePublicationResult(input.conversationId, result) });
      }, { terminalPatch: input.terminalPatch === true });
    } catch (error) {
      release(entry);
      return fail('subscribe_failed', (error as Error)?.message ?? String(error));
    }
    const previous = teardown;
    attached = attachment;
    teardown = () => {
      try {
        unsubscribeTimeline();
      } finally {
        release(entry);
      }
    };
    previous?.();
    if (!entry.standIn) arrivalsUnread = 0;
    if (acquired.waiting) awaitRecord(acquired.waiting);
    return { ok: true, value: null };
  };

  // @@@record-arrival - on a stand-in because its record is not written yet: follow the record the moment it is
  // (`waitForRecord`), through this subscription, a reset with the whole snapshot (desktop and phone read it alike).
  // A wait that ends without the record says so to the viewer: not written in the window, or its session stopped, is a
  // record that is not there (`record_not_found`); watching that failed is `record_watch_failed`. ❌ no clock, ❌ no
  // falling back to asking again.
  const awaitRecord = (file: string) => {
    if (leaveRecordWait || stopped) return;
    leaveRecordWait = waitForRecord(input.conversationId, file, (end) => {
      leaveRecordWait = null;
      if (stopped) return;
      if (end.kind === 'arrived') {
        if (++arrivalsUnread > 3) return mine.fail({ code: 'record_watch_failed', message: `The record was written but could not be read: ${end.path}` });
        return follow();
      }
      if (end.kind === 'stopped' && end.reason === 'reset') return;
      mine.fail(end.kind === 'failed'
        ? { code: 'record_watch_failed', message: end.error.message }
        : { code: 'record_not_found', message: end.kind === 'timeout' ? 'The agent did not write its record in time.' : 'The session stopped before its agent wrote a record.' });
    });
  };

  stopPublication = onNativePublicationState(event => {
    if (!attached || stopped || event.sessionId !== input.conversationId) return;
    const cursor = attached.cursor;
    emit({ subscriptionId, result: { ok: true, batch: { from: cursor.seq, cursor, turns: [], removedTurnIds: [], settlements: [], nativePublicationFailures: event.failures } } });
  });
  // The row moved to another agent record (see @@@record-moved), or got its first one while a stand-in was read, or a
  // stand-in no longer says what one made now would (its first message became a pending row: `standInOutdated`):
  // follow it. A cursor from no epoch of the new timeline makes it answer with a reset and a whole snapshot, which the
  // viewer swaps in for what it holds.
  const follow = () => {
    move((error) => log.warn('sessionTimeline: following the moved record failed', { conversationId: input.conversationId, error }));
  };
  /** On to the session's next timeline; `failed`: it did not open, and the one this is on is still read. */
  const move = (failed: (error: SessionTimelineFailure) => void) => {
    attaching += 1;
    void attach(NO_EPOCH).finally(() => { attaching -= 1; }).then((result) => {
      const gone = lost;
      if (attaching === 0) lost = null;
      if (result.ok || stopped) return;
      const { foldProcess, message } = result.error;
      // The process ended while this session waited in it.
      if (foldProcess) reopen({ code: 'record_watch_failed', message }, foldProcess);
      else if (gone) mine.fail(gone);
      else failed(result.error);
    });
  };
  /** Counts an end this session may be why of; true once there were too many. */
  const spent = ({ mayBeWhy }: FoldProcessEnd): boolean => {
    if (!mayBeWhy) return false;
    const now = Date.now();
    reopened = [...reopened.filter((at) => now - at < REOPENS_WITHIN_MS), now];
    return reopened.length > REOPENS;
  };
  const reopen = (error: { code: string; message: string }, ended: FoldProcessEnd) => {
    if (spent(ended)) return mine.fail(error);
    move(({ message }) => mine.fail({ code: 'record_watch_failed', message }));
  };
  const standInMoved = (entry: TimelineEntry) => {
    const row = entry.standIn ? readSessionRow(input.conversationId) : null;
    return !!row && (opensOnJournal(row) || standInOutdated(entry, row));
  };
  stopFollow = tapMainEvents((channel, data) => {
    if (!attached) return;
    if (channel === sessionLifeViewChannel.name) {
      if ((data as { sessionId?: string }).sessionId !== input.conversationId) return;
      // Its session stopped: no record is coming from it, and the wait ends (with its watches).
      if (leaveRecordWait && SESSION_STOPPED.has(sessionLife().read(input.conversationId).kind)) return stopRecordWait(input.conversationId);
      if (standInMoved(attached.entry)) follow();
      return;
    }
    if (channel !== sessionChangedChannel.name) return;
    const { sessionId, changes } = data as { sessionId?: string; changes?: { providerSessionId?: unknown; nativeRecordPath?: true } };
    if (sessionId !== input.conversationId) return;
    // Its timeline was closed under it (`closeEntry`): the next one is opened.
    if (attached.entry.disposed) return follow();
    const next = changes?.providerSessionId;
    const { standIn, row } = attached.entry;
    const moved = standIn ? changes?.nativeRecordPath === true || recordReadable(input.conversationId)
      : !!row && (changes?.nativeRecordPath === true || (next !== undefined && next !== row.providerSessionId));
    if (moved) follow();
  });

  const first = await attach(input.cursor);
  if (!first.ok) {
    stopFollow();
    stopPublication();
    forget();
    return first;
  }
  // A life change between reading the stand-in and attaching it found nothing attached to follow: read it once now.
  if (attached && standInMoved(attached.entry)) follow();
  // A reset can still be reading its snapshot when the subscription is acknowledged. Only a matching
  // cursor tells the reader it can display the copy it brought without waiting for the first push.
  const head = attached?.entry.timeline.getCursor();
  const current = !!head && input.cursor?.epoch === head.epoch && input.cursor.seq === head.seq;
  return { ok: true, value: { subscriptionId, current } };
}

export function unsubscribe(subscriptionId: string): void {
  const active = subscriptions.get(subscriptionId);
  if (!active) return;
  subscriptions.delete(subscriptionId);
  active.stop();
}

/** 频道断了：那一头的订阅一个都不再可达 —— 全清，❌ 不留着「以为还有人在看」的引用。 */
export function unsubscribeAll(): void {
  for (const subscriptionId of [...subscriptions.keys()]) unsubscribe(subscriptionId);
}
