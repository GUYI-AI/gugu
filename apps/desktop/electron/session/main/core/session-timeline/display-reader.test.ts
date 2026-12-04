import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import type { DisplayHead, DisplayIdentity, DisplayLocation, DisplayStore, DisplayTurn } from '@gugu/session-core/session-record/display-contract';
import { OUTLINE_PAGE_TURNS, outlineEntryOfTurn } from '@shared/core/sessions/session-outline';
import {
  attachSessionDisplay, displayOlder, displayOutline, displaySnapshot, displayToolImage, displayTurnIdForSeq,
  displayTurnPages, findDisplayTurn, withDisplayPrefix,
} from './display-reader';
import { createStandInTimeline } from './stand-in-timeline';

function turn(seq: number): TranscriptTurn {
  const id = `turn-${seq}`;
  return { id, seq, initiator: 'user', items: [
    { kind: 'message', id: `${id}:person`, seq: 0, role: 'user', text: `Prompt ${seq}`, revertAnchor: `native-${seq}` },
    { kind: 'message', id: `${id}:reply`, seq: 1, role: 'assistant', text: `Reply ${seq}` },
  ] };
}

function session(loaded: TranscriptTurn[]) {
  const timeline = createStandInTimeline({ sessionId: 'test', firstMessage: null, createdAt: null, recordAvailable: () => false });
  timeline.getSnapshot = vi.fn(({ limit = 20 } = {}) => ({
    cursor: { epoch: timeline.epoch, seq: 1 }, turns: loaded.slice(Math.max(0, loaded.length - limit)),
    settlements: [], hasOlder: limit < loaded.length,
  }));
  timeline.getOlder = ({ beforeTurnId, limit = 20 }) => {
    const at = loaded.findIndex(row => row.id === beforeTurnId);
    const start = Math.max(0, at - limit);
    return { epoch: timeline.epoch, turns: at < 0 ? [] : loaded.slice(start, at), hasOlder: start > 0 };
  };
  return timeline;
}

function displayFiles(turns: TranscriptTurn[]) {
  let generation = 1;
  const rows: DisplayTurn[] = turns.map(turn => ({
    turn, start: null, images: [], published: { metaSeq: 0, orderSeq: 0, touchedSeq: 0, items: [] },
    outline: outlineEntryOfTurn(turn),
  }));
  const lookup = ({ kind, value }: DisplayIdentity) => rows.find(({ turn }) =>
    kind === 'seq' ? turn.seq === value : kind === 'nativeMessage' ? `native-${turn.seq}` === value : turn.id === value);
  const scanRead = vi.fn();
  const store = {
    index: { get: vi.fn(), getMany: vi.fn(), set: vi.fn(), delete: vi.fn(), scan: vi.fn() },
    head: vi.fn(), commit: vi.fn(), segments: vi.fn(), readSegment: vi.fn(), reset: vi.fn(), close: vi.fn(), finishLegacyUpgrade: vi.fn(),
    locate: vi.fn(async (identity: DisplayIdentity) => {
      const one = lookup(identity);
      return one ? { generation, segment: Math.floor(one.turn.seq / 5), turnId: one.turn.id,
        seq: one.turn.seq, offset: one.turn.seq % 5, bytes: 1 } : null;
    }),
    readTurn: vi.fn(async (where: DisplayLocation) => rows.find(row => row.turn.id === where.turnId) ?? null),
    readPage: vi.fn(async ({ beforeTurnId, beforeSeq, limit = 20 }: {
      beforeTurnId?: string; beforeSeq?: number; limit?: number;
    } = {}) => {
      const at = beforeTurnId === undefined ? beforeSeq ?? Infinity : lookup({ kind: 'turn', value: beforeTurnId })?.turn.seq ?? -Infinity;
      const older = rows.filter(row => row.turn.seq < at);
      return { generation, turns: older.slice(-limit), hasOlder: older.length > limit };
    }),
    scan: async function* ({ beforeSeq = Infinity, batchSize = 20 } = {}) {
      const older = rows.filter(row => row.turn.seq < beforeSeq);
      for (let start = 0; start < older.length; start += batchSize) {
        scanRead(start);
        yield older.slice(start, start + batchSize);
      }
    },
    outline: vi.fn(async ({ beforeSeq = Infinity, afterSeq = -Infinity, limit, direction }: Parameters<DisplayStore['outline']>[0]) => {
      const entries = rows.flatMap(row => row.outline && row.outline.seq < beforeSeq && row.outline.seq > afterSeq ? [row.outline] : []);
      return direction === 'newer' ? { generation, entries: entries.slice(0, limit), hasOlder: false, hasNewer: entries.length > limit }
        : { generation, entries: entries.slice(-limit), hasOlder: entries.length > limit };
    }),
  } satisfies DisplayStore;
  return { store, scanRead, nextGeneration: () => { generation += 1; } };
}

const turns = (length: number) => Array.from({ length }, (_, seq) => turn(seq));
const sequences = (page: readonly TranscriptTurn[]) => page.map(one => one.seq);

describe('the session display read path', () => {
  it('merges historical snapshot settlements while keeping a newer live claim', async () => {
    const timeline = session(Array.from({ length: 20 }, (_, at) => turn(at + 10)));
    const initial = timeline.getSnapshot();
    const stored = { itemId: 'question', state: 'pending' as const, optionId: null, resolvedBy: null, resolvedAt: null };
    const live = { ...stored, state: 'resolved' as const, resolvedBy: 'phone', resolvedAt: 97 };
    const historical = { ...live, itemId: 'historical', resolvedBy: null };
    timeline.getSnapshot = () => ({ ...initial, settlements: [live] });
    const { store } = displayFiles([]);
    const detach = attachSessionDisplay(timeline, { ...store,
      readSettlements: () => ({ lineage: 1, settlements: [stored, historical] }) });
    try {
      expect((await displaySnapshot(timeline)).settlements).toEqual([live, historical]);
      const reset = withDisplayPrefix(timeline, { ok: false, reset: 'epoch_changed', snapshot: timeline.getSnapshot() });
      if (reset.ok) throw new Error('Expected a reset snapshot');
      expect(reset.snapshot.settlements).toEqual([live, historical]);
    } finally { await detach(); }
  });

  it('returns the already-warm newest 20 turns without reading older bodies, including on reset', async () => {
    const all = turns(60);
    const timeline = session(all.slice(40));
    const { store } = displayFiles(all.slice(0, 40));
    attachSessionDisplay(timeline, store);
    const snapshot = await displaySnapshot(timeline);
    expect(sequences(snapshot.turns)).toEqual(sequences(all.slice(-20)));
    expect(snapshot.hasOlder).toBe(true);
    expect(store.readPage).not.toHaveBeenCalled();
    expect(store.readTurn).not.toHaveBeenCalled();
    const reset = withDisplayPrefix(timeline, { ok: false, reset: 'epoch_changed', snapshot: timeline.getSnapshot() });
    expect(reset).toMatchObject({ ok: false, snapshot: { hasOlder: true, cursor: { epoch: timeline.epoch } } });
  });

  it('fills only the missing turns across the live-window boundary, then pages an evicted anchor by id', async () => {
    const all = turns(65);
    const timeline = session(all.slice(60));
    const { store } = displayFiles(all.slice(0, 60));
    attachSessionDisplay(timeline, store);
    const snapshot = await displaySnapshot(timeline);
    expect(store.readPage).toHaveBeenLastCalledWith({ beforeSeq: 60, limit: 15 });
    expect(sequences(snapshot.turns)).toEqual(sequences(all.slice(-20)));

    const one = await displayOlder(timeline, { beforeTurnId: 'turn-63' });
    expect(store.readPage).toHaveBeenLastCalledWith({ beforeSeq: 60, limit: 17 });
    expect(sequences(one.turns)).toEqual(sequences(all.slice(43, 63)));
    expect(one.hasOlder).toBe(true);
    const two = await displayOlder(timeline, { beforeTurnId: 'turn-43' });
    expect(store.readPage).toHaveBeenLastCalledWith({ beforeTurnId: 'turn-43', limit: 20 });
    expect(sequences(two.turns)).toEqual(sequences(all.slice(23, 43)));
    expect(await displayOlder(timeline, { beforeTurnId: 'deleted' })).toEqual({ epoch: timeline.epoch, hasOlder: false, turns: [] });
    expect(await displayOlder(timeline, { beforeTurnId: 'turn-0' })).toEqual({ epoch: timeline.epoch, hasOlder: false, turns: [] });
  });

  it('locates a sequence without decoding its body and only retains the three most recently used segments for point reads', async () => {
    const all = turns(41);
    const timeline = session(all.slice(40));
    const { store, nextGeneration } = displayFiles(all.slice(0, 40));
    attachSessionDisplay(timeline, store);
    expect(await displayTurnIdForSeq(timeline, 11)).toBe('turn-11');
    expect(store.readTurn).not.toHaveBeenCalled();
    const find = (seq: number) => findDisplayTurn(timeline, { kind: 'nativeMessage', value: `native-${seq}` }, one => one.seq === seq);
    for (const seq of [0, 5, 10, 0, 15, 5]) expect(await find(seq)).toEqual({ turn: all[seq], hasOlder: seq > 0 });
    expect(store.readTurn.mock.calls.map(([where]) => where.seq)).toEqual([0, 5, 10, 15, 5]);
    nextGeneration();
    await find(5);
    expect(store.readTurn.mock.calls.at(-1)?.[0]).toMatchObject({ generation: 2, seq: 5 });
  });

  it('does not return a prior on-disk body for a turn changed or removed inside the live window', async () => {
    const all = turns(42);
    const timeline = session([{ ...all[40]!, items: [] }]);
    const { store } = displayFiles(all);
    attachSessionDisplay(timeline, store);
    expect(await displayTurnIdForSeq(timeline, 41)).toBeUndefined();
    expect((await displayOlder(timeline, { beforeTurnId: 'turn-41' })).turns).toEqual([]);
    await expect(findDisplayTurn(timeline, { kind: 'nativeMessage', value: 'native-40' }, turn =>
      turn.items.some(item => item.kind === 'message' && item.revertAnchor === 'native-40'))).resolves.toBeNull();
    expect(store.readTurn).not.toHaveBeenCalled();
    expect(store.readPage).not.toHaveBeenCalled();
  });

  it('reattaches after a source reset only when the new display directory has committed', async () => {
    const all = turns(42);
    const timeline = session(all.slice(40));
    const { store } = displayFiles(all);
    const head: DisplayHead = {
      format: 1, generation: 1, epoch: 'old-directory', sourceBytes: 1, resume: null, turnCount: all.length, currentSegment: null,
      source: { harness: 'codex', providerSessionId: 'record', path: '/record', inode: 1, bytes: 1, mtimeMs: 1 },
      state: { data: null, turnIndexBase: 40, seq: 1, lastAt: null, lastBoundaryMessageId: null },
    };
    const refresh = vi.fn(async () => head);
    const detach = attachSessionDisplay(timeline, store, { diskEpoch: head.epoch, refresh });
    Object.defineProperty(timeline, 'epoch', { value: 'replacement' });
    expect((await displayOlder(timeline, { beforeTurnId: 'turn-40' })).turns).toEqual([]);
    expect(store.readPage).not.toHaveBeenCalled();
    refresh.mockResolvedValue({ ...head, epoch: 'replacement-directory', generation: 2 });
    expect(sequences((await displayOlder(timeline, { beforeTurnId: 'turn-40' })).turns)).toEqual(sequences(all.slice(20, 40)));
    expect(store.readPage).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledTimes(2);
    detach();
    expect((await displayOlder(timeline, { beforeTurnId: 'turn-40' })).turns).toEqual([]);
  });

  it('projects the outline from directory rows and the live tail without decoding historical bodies', async () => {
    const all = turns(460);
    const timeline = session(all.slice(456));
    const { store } = displayFiles(all.slice(0, 456));
    attachSessionDisplay(timeline, store);
    const input = { beforeTurnId: 'turn-458' };
    const latest = await displayOutline(timeline, input);
    expect(latest.turns.map(one => one.id)).toEqual(all.slice(426, 458).map(one => one.id));
    expect(latest).toMatchObject({ older: 'turn-426' });
    expect(latest.newer).toBeUndefined();
    const next = await displayOutline(timeline, { ...input, cursor: { direction: 'older', turnId: latest.older! } });
    expect(next.turns.map(one => one.id)).toEqual(all.slice(394, 426).map(one => one.id));
    const returned = await displayOutline(timeline, { ...input, cursor: { direction: 'newer', turnId: next.newer! } });
    expect(returned).toEqual(latest);
    expect(returned.turns.at(0)?.inputs[0]).toMatchObject({ itemId: 'turn-426:person', reply: 'Reply 426' });
    expect(store.outline).toHaveBeenCalledTimes(3);
    expect(store.outline.mock.calls.every(([request]) => request.limit === OUTLINE_PAGE_TURNS)).toBe(true);
    expect(store.readPage).not.toHaveBeenCalled();
    expect(store.readTurn).not.toHaveBeenCalled();
    expect(await displayOutline(timeline, { beforeTurnId: 'deleted' })).toEqual({ turns: [] });
  });

  it('reads ordered batches and stops reading when a record consumer stops', async () => {
    const all = turns(55);
    const timeline = session(all.slice(50));
    const { store, scanRead } = displayFiles(all.slice(0, 50));
    attachSessionDisplay(timeline, store);
    for await (const page of displayTurnPages(timeline)) {
      expect(sequences(page)).toEqual(sequences(all.slice(0, 20)));
      break;
    }
    expect(scanRead.mock.calls).toEqual([[0]]);
    const ordered: number[] = [];
    for await (const page of displayTurnPages(timeline)) ordered.push(...sequences(page));
    expect(ordered).toEqual(sequences(all));
  });

  it('drains in-flight pages and closes suspended scans when the display is detached', async () => {
    const all = turns(25);
    const timeline = session(all.slice(24));
    const { store } = displayFiles(all.slice(0, 24));
    const scanClosed = vi.fn();
    const scan = store.scan;
    store.scan = async function* (input) {
      try { yield* scan(input); }
      finally { scanClosed(); }
    };
    const detached = attachSessionDisplay(timeline, store);
    const pages = displayTurnPages(timeline)[Symbol.asyncIterator]();
    expect((await pages.next()).value).toEqual(all.slice(0, 20));

    const gate = Promise.withResolvers<Awaited<ReturnType<typeof store.readPage>>>();
    store.readPage.mockReturnValueOnce(gate.promise);
    const reading = displaySnapshot(timeline);
    const denied = expect(reading).rejects.toThrow('display files were being read');
    await vi.waitFor(() => expect(store.readPage).toHaveBeenCalledOnce());
    const closed = vi.fn();
    const closing = detached().then(closed);
    try {
      await vi.waitFor(() => expect(scanClosed).toHaveBeenCalledOnce());
      expect(closed).not.toHaveBeenCalled();
      await expect(pages.next()).rejects.toThrow('display files were being read');
    } finally {
      gate.resolve({ generation: 1, turns: [], hasOlder: false });
      await Promise.all([closing, denied]);
    }
    expect(closed).toHaveBeenCalledOnce();
  });

  it('waits for a live tool image file read before releasing the display', async () => {
    const timeline = session([]);
    const { store } = displayFiles([]);
    const gate = Promise.withResolvers<{ mimeType: string; data: string }>();
    timeline.readToolImage = vi.fn(() => gate.promise);
    const detach = attachSessionDisplay(timeline, store);
    const result = displayToolImage(timeline, 'image', 0);
    expect(timeline.readToolImage).toHaveBeenCalledWith('image', 0);
    const finished = vi.fn();
    const closed = detach().then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    gate.resolve({ mimeType: 'image/png', data: 'QUJD' });
    await expect(result).resolves.toBeNull();
    await closed;
    expect(finished).toHaveBeenCalledOnce();
  });

  it('reads an old tool picture from the indexed record bytes and leaves the other turns unread', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'session-display-image-'));
    try {
      const path = join(dir, 'session.jsonl');
      const data = 'QUJD'.repeat(16);
      const prefix = '{"data":"';
      await writeFile(path, prefix + data + '"}\n');
      const all = turns(25);
      const timeline = session(all.slice(23));
      const { store } = displayFiles(all.slice(0, 23));
      const old = all[1]!;
      const itemId = old.id + ':old-tool';
      const location = { generation: 1, segment: 0, turnId: old.id, seq: old.seq, offset: 0, bytes: 1 };
      const mimeType = 'image/png';
      const ref = { path, start: prefix.length, chars: data.length, head: data.slice(0, 32), tail: data.slice(-32) };
      store.locate.mockResolvedValueOnce(location).mockResolvedValueOnce(location);
      store.readTurn.mockResolvedValueOnce({
        turn: { ...old, items: [...old.items, {
          id: itemId, seq: 2, kind: 'unknown-tool-call', toolCallId: 'old-tool', title: 'Screenshot', name: 'screenshot',
          status: 'done', toolKind: 'other', locations: [], imageRefs: [{ mimeType, chars: data.length }],
        }] },
        start: null, published: { metaSeq: 0, orderSeq: 0, touchedSeq: 0, items: [] }, images: [{ itemId, refs: [ref] }],
      });
      attachSessionDisplay(timeline, store);
      expect(await displayToolImage(timeline, itemId, 0)).toEqual({ mimeType, data });
      expect(store.locate).toHaveBeenCalledWith({ kind: 'item', value: itemId });
      expect(store.readTurn).toHaveBeenCalledExactlyOnceWith(location);
      expect(store.readPage).not.toHaveBeenCalled();
      await writeFile(path, prefix + 'REVG'.repeat(16) + '"}\n');
      expect(await displayToolImage(timeline, itemId, 0)).toBeNull();
      expect(store.readTurn).toHaveBeenCalledOnce();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it('preserves oldest-first traversal for a journal-only timeline with multiple pages', async () => {
    const all = turns(56);
    const timeline = session(all);
    const seen: number[][] = [];
    for await (const page of displayTurnPages(timeline)) seen.push(sequences(page));
    expect(seen.map(page => page.length)).toEqual([16, 20, 20]);
    expect(seen.flat()).toEqual(sequences(all));
    expect(timeline.getSnapshot).toHaveBeenCalledExactlyOnceWith();
  });

  it('does not accept a body that resolves after its display is detached', async () => {
    const all = turns(25);
    const timeline = session(all.slice(23));
    const { store } = displayFiles(all.slice(0, 23));
    let resolve!: (row: null) => void;
    store.readTurn.mockImplementationOnce(() => new Promise(complete => { resolve = complete; }));
    const detach = attachSessionDisplay(timeline, store);
    const finding = findDisplayTurn(timeline, { kind: 'seq', value: 3 }, one => one.seq === 3);
    await vi.waitFor(() => expect(store.readTurn).toHaveBeenCalledOnce());
    detach();
    const rejected = expect(finding).rejects.toThrow('session record changed');
    resolve(null);
    await rejected;
  });
});
