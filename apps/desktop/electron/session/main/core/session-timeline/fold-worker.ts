import { rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { resolveParentPort } from '@gugu/session-wire/util/process-runtime';
import type { TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp';
import { JournalUnreachableError, ReadBounds, type FoldChange, type TurnFold } from '@gugu/session-core/session-record';
import type { HostTurnEnd } from '@gugu/session-core/session-record/host-turn-end';
import { prepareFoldReceipts } from '../sessions/native-prompt-receipt-keys';
import { openFold, type FoldRequest, type OpenedFold } from './fold';
import { convertJournal, verifyConversion, type Conversion } from './journal-convert';
import type { FeedCall, FeedPush, FoldError, FoldMessage, FoldReply } from './fold-protocol';
import { startable, type FoldJob, type FoldLane } from './fold-schedule';
import { FOLD_DATABASE_ENV } from './fold-protocol';

// @@@fold-process - the fold runs in a process of its own (`fold-client.ts`): one that runs out of memory ends alone.
// A parent that can no longer be told anything has gone: this process goes too.
const port = resolveParentPort((error) => {
  process.stderr.write(`session timeline fold: parent unreachable: ${error.stack ?? error.message}\n`);
  process.exit(1);
});
port.onDisconnect(() => process.exit(0));
const send = (reply: FoldReply) => port.send(reply);

/** The host's prompt receipts (`native-prompt-receipt-keys.ts`), read here through a connection of this process's own. */
const database = process.env[FOLD_DATABASE_ENV] || null;
const receipts = database
  ? prepareFoldReceipts(new Database(database, { readonly: true, fileMustExist: true, timeout: 1000 }))
  : () => ({});

/** How long a live fold's checkpoint waits after a change before it is written; a fold closing writes it at once. */
const CHECKPOINT_DELAY_MS = 30_000;

/**
 * A session's fold kept live for the main process's readers (`FoldMessage.open`): one per session, however many read it.
 * Each reader is a feed: it was sent the tail as it was at its last push (`sent`, by turn id), and is sent what changed.
 */
type Live = {
  key: string;
  /** What the fold reads: its sources are opened from it anew each time it folds again (`followRecord`). */
  request: FoldRequest;
  opened: OpenedFold;
  hostEnds: readonly HostTurnEnd[];
  feeds: Map<number, { sent: Map<string, TranscriptTurn>; keys: string }>;
  queued: FoldChange | null;
  timer: ReturnType<typeof setTimeout> | null;
  stop: () => void;
};
const sessions = new Map<string, Live | Promise<Live>>();
/** Live folds closing, by key, until all they were writing is written: a drop of the archive waits for them (`dropArchive`). */
const closing = new Map<string, Promise<void>>();
const feeds = new Map<number, Live>();
let nextFeed = 0;

/**
 * The folds asked for, started as `startable` allows (`fold-schedule.ts`): a fold's first read is the heavy part, so a
 * live fold is a job until it is open. One session's jobs run one at a time, each going on from the checkpoint the
 * one before wrote: two at once would each read the record whole, and each write would keep only its own generation
 * of stored turns, removing the other's.
 */
type Job = FoldJob & { run: () => Promise<void> };
const queued: Job[] = [];
const running: Job[] = [];

function enqueue(session: string, lane: FoldLane, run: () => Promise<void>): void {
  queued.push({ session, lane, run });
  startReady();
}

function startReady(): void {
  for (const job of startable(queued, running)) {
    queued.splice(queued.indexOf(job), 1);
    running.push(job);
    // A job that throws past its own reply (its port gone) still frees its place, then rejects loudly.
    void job.run().finally(() => {
      running.splice(running.indexOf(job), 1);
      startReady();
    });
  }
}

port.onMessage((received) => {
  const message = received as FoldMessage;
  if ('fold' in message) enqueue(message.fold.checkpoint, message.lane, () => foldOnce(message.id, message.fold));
  else if ('convert' in message) enqueue(message.convert.checkpoint, 'index', () => convertOnce(message.id, message.convert, message.conversion));
  else if ('open' in message) {
    const known = sessions.get(message.open.checkpoint);
    if (known) void Promise.resolve(known).then((live) => { followRecord(live, message.open); attach(message.id, live); }, (error: unknown) => fail(message.id, error));
    else enqueue(message.open.checkpoint, 'open', () => openLive(message.id, message.open));
  } else if ('drop' in message) enqueue(message.drop, 'open', () => dropArchive(message.id, message.drop));
  else if ('close' in message) void close(message.feed).then(() => send({ id: message.id, result: null }), (error: unknown) => fail(message.id, error));
  else if ('hostEnds' in message) {
    const live = feeds.get(message.feed);
    if (live) { live.hostEnds = message.hostEnds; live.opened.fold.hostEndsChanged(); }
  } else if ('learn' in message) feeds.get(message.feed)?.opened.fold.learn(message.learn);
  else void call(message.id, message.feed, message.call);
});

const errorOf = (error: unknown): FoldError => ({ name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error),
  ...(error instanceof JournalUnreachableError ? { link: error.link } : {}) });

function fail(id: number, error: unknown): void {
  send({ id, error: errorOf(error) });
}

const warnFor = (request: FoldRequest) => (warning: string) => send({ warning: `${request.sessionId}: ${warning}` });

/** Both sources read to now and the checkpoint written, for the index; a live fold of the session writes its own. */
async function foldOnce(id: number, request: FoldRequest): Promise<void> {
  send({ id, began: true });
  try {
    const known = sessions.get(request.checkpoint);
    let withheld: string | null;
    if (known) {
      const { opened } = await known;
      withheld = await opened.write();
      await opened.cover();
    } else {
      const opened = await openFold(request, { live: false, receipts: receipts(request.sessionId), warn: warnFor(request),
        started: (fileBytes, at) => send({ id, started: { fileBytes, at } }) });
      try { withheld = await opened.write(); await opened.cover(); } finally { opened.fold.dispose(); }
    }
    // The index reads the checkpoint this fold was asked for: none written is said with its reason, where it happened.
    if (withheld) warnFor(request)(`the fold wrote no checkpoint: ${withheld}`);
    send({ id, folded: true });
  } catch (error) {
    fail(id, error);
  }
}

/** The session's v1 journal converted, then checked against it: the verdict is the answer (`journal-convert.ts`). */
async function convertOnce(id: number, request: FoldRequest, conversion: Conversion): Promise<void> {
  send({ id, began: true });
  try {
    // One set of bounds for both: the check folds the session's files exactly as far as the conversion did.
    const options = { receipts: receipts(request.sessionId), warn: warnFor(request), readBounds: new ReadBounds() };
    await convertJournal(request, conversion, options);
    send({ id, result: await verifyConversion(request, conversion, options) });
  } catch (error) {
    fail(id, error);
  }
}

async function openLive(id: number, request: FoldRequest): Promise<void> {
  send({ id, began: true });
  const opening = (async (): Promise<Live> => {
    const live: Live = { key: request.checkpoint, request: { ...request }, opened: undefined!, hostEnds: request.hostEnds ?? [], feeds: new Map(), queued: null, timer: null, stop: () => {} };
    live.opened = await openFold(live.request, { live: true, receipts: receipts(request.sessionId), warn: warnFor(request),
      hostEnds: () => live.hostEnds, started: (fileBytes, at) => send({ id, started: { fileBytes, at } }),
      onError: (error) => { for (const feed of live.feeds.keys()) send({ feed, failed: errorOf(error) }); } });
    live.stop = live.opened.fold.subscribe((change) => changed(live, change));
    // The first read is folded now: a checkpoint that goes on from here.
    void live.opened.write().catch((error: unknown) => send({ warning: `${request.sessionId}: checkpoint not written: ${String(error)}` }));
    return live;
  })();
  sessions.set(request.checkpoint, opening);
  try {
    const live = await opening;
    sessions.set(request.checkpoint, live);
    attach(id, live);
  } catch (error) {
    sessions.delete(request.checkpoint);
    fail(id, error);
  }
}

/** The record a request names: where its roots are looked in is not the record (an index read looks in fewer). */
const recordOf = ({ locator }: FoldRequest) => locator
  ? JSON.stringify([locator.harness, locator.providerSessionId, locator.recordPath ?? null]) : null;

/**
 * @@@follow-record - an open of a pty session folded live names its record as the session's row does now: once that is
 * another (the agent forked onto a new one, a model switch), the live fold folds again from it. An ACP session's open
 * names none (`locator` null): its journal names its records, and the fold goes on to the next itself (`fold.ts`).
 * Deleted once every session's journal names its records, with the rest of the pty-only path: `followRecord` and
 * `TurnFold.recordRenamed`, `recordMoved` and `knownRecordPath` (`timeline-entries.ts`), `TimelineEntry.row`, the row-id
 * branch in `subscriptions.ts`, the pty locator from `locateRow`, the ACP/pty forks in `indexSource` and `acquire`, and
 * the `!providerSessionId && journalHasTurns` clause in `opensOnJournal`. ❌ A new ACP/pty fork beside these: an ACP
 * session follows its journal's `source` lines only. ❌ Attached as it is: a
 * reader following the move (`subscriptions.ts`) opens while the old reader still holds the fold, and both would go on
 * reading the record it was opened on for as long as it lives. ❌ Followed from an index fold: an entry held past its
 * eviction (`journal-fill.ts`) still folds with the locator it was opened on, and would move the fold back.
 */
function followRecord(live: Live, request: FoldRequest): void {
  if (recordOf(request) === recordOf(live.request)) return;
  live.request.locator = request.locator;
  live.opened.fold.recordRenamed();
}

function attach(id: number, live: Live): void {
  const feed = ++nextFeed;
  live.feeds.set(feed, { sent: new Map(), keys: '' });
  feeds.set(feed, live);
  send({ id, opened: pushOf(live, feed, {}, true) });
}

/** Settles once the feed is closed: when it was the fold's last, its checkpoint and stored turns are written by then. */
async function close(feed: number): Promise<void> {
  const live = feeds.get(feed);
  if (!live) return;
  feeds.delete(feed);
  live.feeds.delete(feed);
  if (live.feeds.size > 0) return;
  await closeLive(live);
}

/** The live fold closed, with every feed still reading it; settles once all it was writing (`write` chains on) is written. */
function closeLive(live: Live): Promise<void> {
  sessions.delete(live.key);
  for (const feed of live.feeds.keys()) feeds.delete(feed);
  if (live.timer) clearTimeout(live.timer);
  live.stop();
  const closed = (async () => {
    await live.opened.write().catch(() => {});
    await live.opened.fold.dispose();
  })();
  // A last feed's close is not one of the session's jobs: a drop that comes meanwhile finds no live fold, only this.
  const all = Promise.all([closing.get(live.key), closed]).then(() => {});
  closing.set(live.key, all);
  void all.then(() => { if (closing.get(live.key) === all) closing.delete(live.key); });
  return closed;
}

/**
 * The session's archive removed (a restart), as one of the session's jobs: no fold of it runs meanwhile, and none run
 * before writes after. A live fold is closed first; a reader still on it is failed, and opens the next one.
 */
async function dropArchive(id: number, checkpoint: string): Promise<void> {
  try {
    const known = sessions.get(checkpoint);
    if (known) {
      const live = await known;
      const readers = [...live.feeds.keys()];
      await closeLive(live);
      for (const feed of readers) send({ feed, failed: { name: 'Error', message: 'the session\'s archive was removed' } });
    }
    await closing.get(checkpoint);
    await rm(dirname(checkpoint), { recursive: true, force: true });
    send({ id, result: null });
  } catch (error) {
    fail(id, error);
  }
}

/** A change is pushed once this turn of the event loop is done: a batch of record lines is one push. */
function changed(live: Live, change: FoldChange): void {
  const first = live.queued === null;
  live.queued = { ...live.queued, ...change, ...(live.queued?.questions || change.questions ? { questions: [...live.queued?.questions ?? [], ...change.questions ?? []] } : {}),
    ...(live.queued?.left || change.left ? { left: [...live.queued?.left ?? [], ...change.left ?? []] } : {}),
    ...(live.queued?.said || change.said ? { said: [...live.queued?.said ?? [], ...change.said ?? []] } : {}),
    ...(live.queued?.unsaid || change.unsaid ? { unsaid: [...live.queued?.unsaid ?? [], ...change.unsaid ?? []] } : {}) };
  if (first) setImmediate(() => flush(live));
  live.timer ??= setTimeout(() => {
    live.timer = null;
    void live.opened.write().catch((error: unknown) => send({ warning: `checkpoint not written: ${String(error)}` }));
  }, CHECKPOINT_DELAY_MS);
}

function flush(live: Live): void {
  const next = live.queued;
  if (!next) return;
  live.queued = null;
  for (const feed of live.feeds.keys()) send({ feed, push: pushOf(live, feed, next, !!next.reset) });
}

function pushOf(live: Live, feed: number, change: FoldChange, whole: boolean): FeedPush {
  const fold = live.opened.fold;
  const own = live.feeds.get(feed)!;
  const sent = new Map<string, TranscriptTurn>();
  const order: string[] = [];
  const turns: TranscriptTurn[] = [];
  for (const turn of fold.tail()) {
    order.push(turn.id);
    sent.set(turn.id, turn);
    if (whole || own.sent.get(turn.id) !== turn) turns.push(transportable(turn, fold));
  }
  own.sent = sent;
  const questions = fold.questions();
  const lines = fold.journalLines();
  const keys = lines.join('\n');
  const keysChanged = whole || keys !== own.keys;
  own.keys = keys;
  return {
    feed,
    change: change.left ? { ...change, left: change.left.map((turn) => transportable(turn, fold)) } : change,
    epoch: fold.epoch,
    storedCount: fold.storedCount,
    lostCount: fold.lostCount,
    segmentEnds: fold.segmentEnds(),
    order,
    turns,
    questions: whole ? [...questions.values()] : (change.questions ?? []).flatMap((itemId) => questions.get(itemId) ?? []),
    recentActions: fold.recentActions(),
    agents: fold.agents,
    awaiting: fold.awaiting(),
    ...(keysChanged ? { journalKeys: lines } : {}),
    missing: fold.missingRefs(),
    partial: fold.partialLines(),
  };
}

const transported = new WeakMap<TranscriptTurn, TranscriptTurn>();

/**
 * A tail turn as the main thread holds it: each picture as its ref (its type and size, read from here when shown), and
 * a ref this fold cannot read back left out (`holdsPictures`), as a page drops one.
 */
function transportable(turn: TranscriptTurn, fold: TurnFold): TranscriptTurn {
  const kept = transported.get(turn);
  if (kept) return kept;
  const items = withRefs(turn.items, fold);
  const value = items ? { ...turn, items } : turn;
  transported.set(turn, value);
  return value;
}

function withRefs(items: readonly TranscriptItem[], fold: TurnFold): TranscriptItem[] | null {
  let changed = false;
  const next = items.map((item) => {
    let out = item;
    if (item.kind === 'tool-group') {
      const children = withRefs(item.children, fold);
      if (children) out = { ...item, children } as TranscriptItem;
    } else if ('images' in item && item.images?.length) {
      const { images, ...rest } = item;
      out = { ...rest, imageRefs: images.map(({ mimeType, data }) => ({ mimeType, chars: data.length })) } as TranscriptItem;
    } else if ('imageRefs' in item && item.imageRefs?.length && !fold.holdsPictures(item)) {
      const { imageRefs: _refs, ...rest } = item;
      out = rest as TranscriptItem;
    }
    if (out !== item) changed = true;
    return out;
  });
  return changed ? next : null;
}

async function call(id: number, feed: number, asked: FeedCall): Promise<void> {
  const live = feeds.get(feed);
  if (!live) { fail(id, new Error(`fold feed ${feed} is closed`)); return; }
  const fold = live.opened.fold;
  try {
    let result: unknown;
    if ('turns' in asked) result = await fold.turns(asked.turns.from, asked.turns.to);
    else if ('outline' in asked) result = await fold.outline(asked.outline.from, asked.outline.to);
    else if ('place' in asked) result = await fold.place(asked.place.name, asked.place.below) ?? null;
    else if ('began' in asked) result = await fold.began(asked.began);
    else if ('hear' in asked) result = await fold.hear(asked.hear);
    else if ('toolImage' in asked) result = await fold.readToolImage(asked.toolImage.itemId, asked.toolImage.index);
    else if ('recordedPicture' in asked) {
      const { toolCallId, index } = asked.recordedPicture;
      result = await fold.readRecordedPicture({ kind: 'execute-tool-call', id: '', seq: 0, toolCallId } as unknown as TranscriptItem, index);
    } else {
      await fold.catchUp();
      // What this read found goes first: a caller answered reads the feed as of the catch-up (`journal-fill.ts`).
      flush(live);
      result = null;
    }
    send({ id, result });
  } catch (error) {
    fail(id, error);
  }
}
