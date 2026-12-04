import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { TailDeliveryError } from '@gugu/session-core/session-record';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import { createStandInTimeline } from './stand-in-timeline';

const state = vi.hoisted(() => ({
  fold: vi.fn(), source: vi.fn(), open: vi.fn(), drainIndex: vi.fn(async (_id: string) => {}),
  deleted: new Set<string>(), archived: new Set<string>(), userData: '/display',
}));
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }));
vi.mock('@main/db/client', () => ({ sqlite: { name: '/host.db' } }));
vi.mock('../sessions/pty-turn-ends', () => ({}));
vi.mock('../sessions/session-process', () => ({}));
vi.mock('../sessions/native-prompt-receipts', () => ({}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./display-timeline', () => ({ openDisplayTimeline: state.open }));
vi.mock('./fold-client', () => ({ createFoldClient: () => ({ fold: state.fold }) }));
vi.mock('./session-rows', () => ({
  readSessionRow: (id: string) => state.deleted.has(id) ? undefined
    : { id, runtime: 'acp', archivedAt: state.archived.has(id) ? '2026-12-04T00:00:00.000Z' : null },
  remoteAnswerFor: () => false,
}));
vi.mock('../session-index/session-index', () => ({ waitForSessionIndexDisplayReaders: state.drainIndex }));
vi.mock('./turn-handovers', () => ({}));
vi.mock('@gugu/session-core/session-record', async importOriginal => ({
  TailDeliveryError: (await importOriginal<typeof import('@gugu/session-core/session-record')>()).TailDeliveryError,
  createSessionRecordSource: state.source, readRecordImage: vi.fn(),
}));

import { dropArchivedSessionDisplay, dropSessionDisplay, prepareSessionDisplayForIndex, resetSessionDisplayWriters,
  timelineFactory } from './record-timeline';

const locator = { harness: 'claude' as const, providerSessionId: 'record', roots: [] };
const head: DisplayHead = {
  format: 1, generation: 2, epoch: 'test', turnCount: 45, currentSegment: null, sourceBytes: 45, resume: null,
  source: { harness: 'claude', providerSessionId: 'record', path: '/record', inode: 1, bytes: 45, mtimeMs: 1 },
  state: { data: null, turnIndexBase: 45, seq: 1, lastAt: null, lastBoundaryMessageId: null },
};

it('propagates the worker OOM error without trying to fold the same record on the main thread', async () => {
  const error = Object.assign(new Error('Worker out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' });
  state.fold.mockRejectedValueOnce(error);
  await expect(timelineFactory!({ conversationId: 'large', locator: { harness: 'claude', providerSessionId: 'large', roots: [] } }))
    .rejects.toBe(error);
  expect(state.source).not.toHaveBeenCalled();
  expect(state.open).not.toHaveBeenCalled();
});

it('also propagates other fold errors instead of rerunning the read on the main thread', async () => {
  const error = new Error('display directory permission denied');
  state.fold.mockRejectedValueOnce(error);
  await expect(timelineFactory!({ conversationId: 'failed', locator: { harness: 'claude', providerSessionId: 'failed', roots: [] } })).rejects.toBe(error);
  expect(state.source).not.toHaveBeenCalled();
  expect(state.open).not.toHaveBeenCalled();
});

it('shares the in-flight preparation and keeps the writer until its last reader closes', async () => {
  state.fold.mockClear();
  state.open.mockClear();
  const timeline = createStandInTimeline({ sessionId: 'shared', firstMessage: null, createdAt: null, recordAvailable: () => false });
  const catchUp = vi.spyOn(timeline, 'catchUp');
  const close = vi.fn(async () => timeline.dispose());
  const flush = vi.fn(async () => head);
  state.open.mockResolvedValueOnce({ timeline, store: {}, close, flush });
  let commit!: (head: DisplayHead) => void;
  state.fold.mockImplementationOnce(() => new Promise<DisplayHead>(resolve => { commit = resolve; }));
  const conversation = timelineFactory!({ conversationId: 'shared', locator });
  const search = prepareSessionDisplayForIndex({ sessionId: 'shared', locator });
  const settling = timelineFactory!({ conversationId: 'shared', locator, settling: true });
  await vi.waitFor(() => expect(state.fold).toHaveBeenCalledOnce());
  expect(state.open).not.toHaveBeenCalled();
  commit(head);

  const [view, prepared, watch] = await Promise.all([conversation, search, settling]);
  expect(prepared).toEqual({ userData: '/display', head });
  expect(state.fold).toHaveBeenCalledOnce();
  expect(state.open).toHaveBeenCalledOnce();
  expect(catchUp).toHaveBeenCalledOnce();
  expect(flush).toHaveBeenCalledOnce();
  expect(view.epoch).toBe(watch.epoch);

  watch.dispose();
  watch.dispose();
  const stale = await prepareSessionDisplayForIndex({ sessionId: 'shared', locator: { ...locator, providerSessionId: 'old-record' } });
  expect(stale).toBeNull();
  expect(close).not.toHaveBeenCalled();
  view.dispose();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it.each(['page', 'index'] as const)('drains a failed writer before reopening through %s', async entry => {
  const sessionId = `failed-live-writer-${entry}`;
  const input = { conversationId: sessionId, locator };
  const old = createStandInTimeline({ sessionId, firstMessage: 'committed', createdAt: Date.now(), recordAvailable: () => false });
  const current = createStandInTimeline({ sessionId, firstMessage: 'replayed', createdAt: Date.now(), recordAvailable: () => false });
  const recovered = { ...head, generation: head.generation + 1 };
  const cause = new Error('delivery failed');
  const failure = new TailDeliveryError(cause);
  const closing = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const close = vi.fn(async () => {
    closing.resolve();
    await closed.promise;
    old.dispose();
    throw entry === 'page' ? failure : cause;
  });
  let notify!: (error: unknown) => void;
  state.fold.mockReset().mockResolvedValueOnce(head).mockResolvedValueOnce(recovered);
  state.open.mockReset().mockImplementationOnce(async (_request, deps) => {
    notify = deps.onError;
    return { timeline: old, store: {}, close };
  }).mockResolvedValueOnce({ timeline: current, store: {}, close: async () => current.dispose() });
  const settling = await timelineFactory!({ ...input, settling: true });
  const view = await timelineFactory!({ ...input, onError: error => { if (error === failure) view.dispose(); } });
  let next: Promise<unknown> | undefined;
  try {
    notify(new Error('ordinary observation error'));
    const shared = await timelineFactory!({ ...input, settling: true });
    shared.dispose();
    expect(state.open).toHaveBeenCalledOnce();

    notify(failure);
    const page = entry === 'page' ? timelineFactory!(input) : undefined;
    const reopening = page ?? prepareSessionDisplayForIndex({ sessionId, locator });
    next = reopening;
    await Promise.race([closing.promise, reopening.catch(() => undefined)]);
    expect(close).toHaveBeenCalledOnce();
    expect(() => settling.getSnapshot()).toThrow(expect.objectContaining({ name: 'SessionRecordNotFoundError' }));
    expect(state.fold).toHaveBeenCalledOnce();
    expect(state.open).toHaveBeenCalledOnce();

    closed.resolve();
    if (page) {
      expect((await page).getSnapshot()).toEqual(current.getSnapshot());
      expect(state.open).toHaveBeenCalledTimes(2);
    } else {
      await expect(reopening).resolves.toEqual({ userData: '/display', head: recovered });
      expect(state.open).toHaveBeenCalledOnce();
    }
    expect(state.fold).toHaveBeenCalledTimes(2);
  } finally {
    closed.resolve();
    await Promise.allSettled([next]);
    settling.dispose();
    view.dispose();
    await resetSessionDisplayWriters();
    state.fold.mockReset();
    state.open.mockReset();
  }
});

it('prepares a journal-only record once, as the primary source', async () => {
  const journal = { harness: 'gugu' as const, providerSessionId: 'journal', roots: ['/journals'] };
  state.fold.mockClear().mockResolvedValueOnce(head);
  await expect(prepareSessionDisplayForIndex({ sessionId: 'journal', locator: null, journal })).resolves.toEqual({ userData: '/display', head });
  expect(state.fold).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'journal', locator: journal, journal: undefined,
    hostDatabase: '/host.db' }));
});

it('waits for active display and search readers before permanent deletion and rejects new requests', async () => {
  const sessionId = 'remove';
  const root = await mkdtemp(join(tmpdir(), 'gugu-remove-display-'));
  const directory = join(root, 'session-display', sessionId);
  const writerGate = Promise.withResolvers<void>();
  const searchGate = Promise.withResolvers<void>();
  const timeline = createStandInTimeline({ sessionId, firstMessage: null, createdAt: null, recordAvailable: () => false });
  const close = vi.fn(async () => { await writerGate.promise; timeline.dispose(); });
  const open = () => timelineFactory!({ conversationId: sessionId, locator });
  const prepare = () => prepareSessionDisplayForIndex({ sessionId, locator });
  state.userData = root;
  state.fold.mockClear().mockResolvedValueOnce(head);
  state.open.mockResolvedValueOnce({ timeline, store: {}, close });
  state.drainIndex.mockClear().mockImplementationOnce(() => searchGate.promise);
  let removing: Promise<void> | undefined;
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'directory.sqlite'), 'display');
    const view = await open();
    expect(view.getSnapshot().turns).toEqual([]);

    state.deleted.add(sessionId);
    removing = dropSessionDisplay(sessionId);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(() => view.getSnapshot()).toThrow(expect.objectContaining({ name: 'SessionRecordNotFoundError' }));
    await expect(open()).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
    await expect(access(directory)).resolves.toBeUndefined();

    writerGate.resolve();
    await vi.waitFor(() => expect(state.drainIndex).toHaveBeenCalledWith(sessionId));
    await expect(prepare()).resolves.toBeNull();
    await expect(access(directory)).resolves.toBeUndefined();

    searchGate.resolve();
    await removing;
    await expect(access(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(open()).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
    await expect(prepare()).resolves.toBeNull();
    expect(state.fold).toHaveBeenCalledOnce();
    await expect(access(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    writerGate.resolve();
    searchGate.resolve();
    await removing;
    state.deleted.delete(sessionId);
    state.userData = '/display';
    await rm(root, { recursive: true, force: true });
  }
});

it('removes the files published by a preparation that was in flight when the row was deleted', async () => {
  const sessionId = 'remove-during-prepare';
  const root = await mkdtemp(join(tmpdir(), 'gugu-remove-preparing-display-'));
  const directory = join(root, 'session-display', sessionId);
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  state.userData = root;
  state.open.mockClear();
  state.fold.mockImplementationOnce(async () => {
    started.resolve();
    await gate.promise;
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'directory.sqlite'), 'display');
    return head;
  });
  const opening = timelineFactory!({ conversationId: sessionId, locator });
  let removing: Promise<void> | undefined;
  try {
    await started.promise;
    state.deleted.add(sessionId);
    removing = dropSessionDisplay(sessionId);
    gate.resolve();
    await expect(opening).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
    await removing;
    expect(state.open).not.toHaveBeenCalled();
    await expect(access(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    gate.resolve();
    await Promise.allSettled([opening, removing]);
    state.deleted.delete(sessionId);
    state.userData = '/display';
    await rm(root, { recursive: true, force: true });
  }
});


it('revokes active leases and waits for their old display before reopening the same conversation', async () => {
  const sessionId = 'service-reset';
  const closing = Promise.withResolvers<void>();
  const old = createStandInTimeline({ sessionId, firstMessage: 'previous', createdAt: Date.now(), recordAvailable: () => false });
  const current = createStandInTimeline({ sessionId, firstMessage: 'replacement', createdAt: Date.now(), recordAvailable: () => false });
  const close = vi.fn(async () => { await closing.promise; old.dispose(); });
  const open = (settling = false) => timelineFactory!({ conversationId: sessionId, locator, settling });
  state.fold.mockClear().mockResolvedValueOnce(head).mockResolvedValueOnce({ ...head, epoch: 'replacement' });
  state.open.mockClear().mockResolvedValueOnce({ timeline: old, store: {}, close })
    .mockResolvedValueOnce({ timeline: current, store: {}, close: async () => current.dispose() });
  const first = await open();
  const second = await open(true);
  const drained = resetSessionDisplayWriters();
  const next = open();
  try {
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(() => first.getSnapshot()).toThrow();
    expect(() => second.getSnapshot()).toThrow();
    expect(state.open).toHaveBeenCalledOnce();
    closing.resolve();
    await drained;
    expect((await next).getSnapshot()).toEqual(current.getSnapshot());
    expect(state.open).toHaveBeenCalledTimes(2);
  } finally {
    closing.resolve();
    await Promise.allSettled([drained, next]);
    await resetSessionDisplayWriters();
  }
});


it('rejects a pre-reset open in the middle of preparation before leasing the new display', async () => {
  const sessionId = 'reset-while-opening';
  const preparing = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<DisplayHead>();
  const current = createStandInTimeline({ sessionId, firstMessage: 'replacement', createdAt: Date.now(), recordAvailable: () => false });
  const open = () => timelineFactory!({ conversationId: sessionId, locator });
  state.fold.mockClear().mockImplementationOnce(() => { preparing.resolve(); return prepared.promise; }).mockResolvedValueOnce(head);
  state.open.mockClear().mockResolvedValueOnce({ timeline: current, store: {}, close: async () => current.dispose() });
  const prior = open();
  const rejected = expect(prior).rejects.toThrow('被重置了');
  let next: ReturnType<typeof open> | undefined;
  try {
    await preparing.promise;
    const drained = resetSessionDisplayWriters();
    next = open();
    prepared.resolve(head);
    await rejected;
    await drained;
    expect((await next).getSnapshot()).toEqual(current.getSnapshot());
    expect(state.open).toHaveBeenCalledOnce();
  } finally {
    prepared.resolve(head);
    await Promise.allSettled([prior, next, rejected]);
    await resetSessionDisplayWriters();
  }
});

it('drops an archived session\'s display once nobody reads it, and keeps an unarchived one', async () => {
  const sessionId = 'archived';
  const root = await mkdtemp(join(tmpdir(), 'gugu-archived-display-'));
  const directory = join(root, 'session-display', sessionId);
  const legacy = join(root, 'session-timeline-archive', `${sessionId}.json`);
  const timeline = createStandInTimeline({ sessionId, firstMessage: null, createdAt: null, recordAvailable: () => false });
  const close = vi.fn(async () => timeline.dispose());
  state.userData = root;
  state.fold.mockClear().mockResolvedValueOnce(head);
  state.open.mockResolvedValueOnce({ timeline, store: {}, close });
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'directory.sqlite'), 'display');
    await mkdir(join(root, 'session-timeline-archive'), { recursive: true });
    await writeFile(legacy, '{}');
    await expect(dropArchivedSessionDisplay(sessionId)).resolves.toBe(false);
    await expect(access(directory)).resolves.toBeUndefined();

    const view = await timelineFactory!({ conversationId: sessionId, locator });
    state.archived.add(sessionId);
    await expect(dropArchivedSessionDisplay(sessionId)).resolves.toBe(false);
    await expect(access(directory)).resolves.toBeUndefined();

    view.dispose();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(access(directory)).rejects.toMatchObject({ code: 'ENOENT' }));
    await expect(access(legacy)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await resetSessionDisplayWriters();
    state.archived.delete(sessionId);
    state.userData = '/display';
    await rm(root, { recursive: true, force: true });
  }
});
