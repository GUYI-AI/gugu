import { stat } from 'node:fs/promises';
import { OUTLINE_PAGE_TURNS, outlineEntryOfTurn, outlineInputWithReceipt, type SessionOutlinePage, type SessionOutlineRequest } from '@shared/core/sessions/session-outline';
import type { TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp/client';
import { readElidedPicture } from '@gugu/session-core/session-record/picture-elider';
import type { SessionTimeline, TimelineAfterResult, TimelineOlderResult, TimelineSnapshot } from '@gugu/session-core/session-record/contract';
import {
  DISPLAY_CACHED_SEGMENTS,
  DISPLAY_PAGE_TURNS,
  type DisplayHead,
  type DisplayIdentity,
  type DisplayLocation, type DisplayOutlineEntry,
  type DisplayStore,
  type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';

import { displayReceiptLookup, displayTurnWithReceipts } from './display-receipt-view';

/** The host keeps the live window in the timeline. Its older turns stay in the display files. */
type DisplayBinding = {
  reader: DisplayReader;
  diskEpoch?: string;
  refresh?: () => Promise<DisplayHead>;
  closing: Set<Promise<void>>;
};
const displays = new WeakMap<SessionTimeline, DisplayBinding>();

export function attachSessionDisplay(timeline: SessionTimeline, store: DisplayStore,
  options?: { diskEpoch: string; refresh: () => Promise<DisplayHead> },
): () => Promise<void> {
  const binding: DisplayBinding = { reader: new DisplayReader(timeline, store), ...options, closing: new Set() };
  const previous = displays.get(timeline);
  if (previous) closeReader(previous);
  displays.set(timeline, binding);
  return async () => {
    if (displays.get(timeline) === binding) displays.delete(timeline);
    closeReader(binding);
    await Promise.all(binding.closing);
  };
}

function closeReader(binding: DisplayBinding): void {
  const closed = binding.reader.close();
  binding.closing.add(closed);
  void closed.then(() => binding.closing.delete(closed));
}

class DisplayReader {
  private readonly segments = new Map<string, Map<number, Promise<DisplayTurn | null>>>();
  private readonly reads = new Set<Promise<unknown>>();
  private readonly scans = new Set<AsyncIterator<readonly DisplayTurn[]>>();
  private readonly nativeLineage: number | null | undefined;
  readonly epoch: string;

  constructor(private readonly timeline: SessionTimeline, readonly store: DisplayStore) {
    this.epoch = timeline.epoch;
    this.nativeLineage = store.readSettlements?.().lineage;
  }

  settlements() {
    const state = this.store.readSettlements?.();
    // Journal reordering changes the public epoch without replacing native history.
    // Native reset hides the old lineage before replacement commits, and a new
    // lineage stays hidden until the display reader is refreshed.
    return state?.lineage != null && state.lineage === this.nativeLineage ? state.settlements : [];
  }

  checkEpoch(): void {
    if (displays.get(this.timeline)?.reader !== this || this.timeline.epoch !== this.epoch) {
      throw new Error('The session record changed while its display files were being read.');
    }
  }

  async close(): Promise<void> {
    this.segments.clear();
    await Promise.allSettled([...this.reads, ...[...this.scans].map(scan => scan.return?.())]);
  }

  private read<T>(call: () => Promise<T>): Promise<T> {
    this.checkEpoch();
    return this.track(call);
  }

  withReadLease<T>(work: () => Promise<T>): Promise<T> {
    const read = () => { this.checkEpoch(); return work(); };
    return this.read(() => this.store.withReadLease?.(read) ?? read());
  }

  /** Hold file-backed images as well as turns open until their reads settle. */
  track<T>(call: () => Promise<T>): Promise<T> {
    const pending = call();
    this.reads.add(pending);
    return pending.finally(() => this.reads.delete(pending));
  }

  async readPage(input: Parameters<DisplayStore['readPage']>[0]) {
    const page = await this.read(() => this.store.readPage(input));
    this.checkEpoch();
    const lookup = displayReceiptLookup(this.store);
    return { ...page, turns: page.turns.map(row => displayTurnWithReceipts(row, lookup)) };
  }

  outline(input: Parameters<DisplayStore['outline']>[0]) {
    return this.read(() => this.store.outline(input));
  }

  async *scan(input: Parameters<DisplayStore['scan']>[0]): AsyncIterable<readonly DisplayTurn[]> {
    this.checkEpoch();
    const scan = this.store.scan(input)[Symbol.asyncIterator]();
    this.scans.add(scan);
    try {
      for (;;) {
        const step = await scan.next();
        if (step.done) return;
        this.checkEpoch();
        const lookup = displayReceiptLookup(this.store);
        yield step.value.map(row => displayTurnWithReceipts(row, lookup));
      }
    } finally {
      this.scans.delete(scan);
      await scan.return?.();
    }
  }

  /** Only point reads stay cached. Page and scan bodies are released when their consumers are done. */
  async readTurn(location: DisplayLocation): Promise<DisplayTurn | null> {
    const key = `${location.generation}:${location.segment}`;
    const rows = this.segments.get(key) ?? new Map<number, Promise<DisplayTurn | null>>();
    this.segments.delete(key);
    this.segments.set(key, rows);
    const oldest = this.segments.keys().next();
    if (this.segments.size > DISPLAY_CACHED_SEGMENTS && !oldest.done) this.segments.delete(oldest.value);
    let row = rows.get(location.offset);
    if (!row) {
      row = this.read(() => this.store.readTurn(location));
      rows.set(location.offset, row);
    }
    try {
      const turn = await row;
      this.checkEpoch();
      if (!turn) rows.delete(location.offset);
      return turn && displayTurnWithReceipts(turn, displayReceiptLookup(this.store));
    } catch (error) {
      rows.delete(location.offset);
      throw error;
    }
  }

  async locate(identity: DisplayIdentity): Promise<DisplayLocation | null> {
    const location = await this.read(() => this.store.locate(identity));
    this.checkEpoch();
    return location;
  }
}

async function display(timeline: SessionTimeline): Promise<DisplayReader | undefined> {
  const binding = displays.get(timeline);
  if (!binding || binding.reader.epoch === timeline.epoch) return binding?.reader;
  // A reset may publish before the replacement directory commits. Never mix turns from the two histories.
  if (!binding.refresh) return undefined;
  const epoch = timeline.epoch;
  const head = await binding.refresh();
  if (displays.get(timeline) !== binding || timeline.epoch !== epoch) return undefined;
  if (binding.reader.epoch === epoch) return binding.reader;
  if (head.epoch === binding.diskEpoch) return undefined;
  closeReader(binding);
  binding.reader = new DisplayReader(timeline, binding.reader.store);
  binding.diskEpoch = head.epoch;
  return binding.reader;
}

function hasStoredPrefix(turn: TranscriptTurn | undefined): boolean {
  return turn !== undefined && turn.seq > 0;
}

export function withDisplayPrefix(timeline: SessionTimeline, result: TimelineAfterResult): TimelineAfterResult {
  if (result.ok) return result;
  const snapshot = withStoredSettlements(timeline, result.snapshot);
  const prefix = !snapshot.hasOlder && displays.has(timeline) && hasStoredPrefix(snapshot.turns[0]);
  return snapshot === result.snapshot && !prefix ? result
    : { ...result, snapshot: prefix ? { ...snapshot, hasOlder: true } : snapshot };
}

function withStoredSettlements(timeline: SessionTimeline, snapshot: TimelineSnapshot): TimelineSnapshot {
  const reader = displays.get(timeline)?.reader;
  if (!reader || !reader.store.readSettlements) return snapshot;
  const settlements = new Map(reader.settlements().map(one => [one.itemId, one]));
  // Live claims and pending requests win over their last committed projection.
  for (const one of snapshot.settlements) settlements.set(one.itemId, one);
  return { ...snapshot, settlements: [...settlements.values()] };
}

export async function displaySnapshot(timeline: SessionTimeline, limit = DISPLAY_PAGE_TURNS): Promise<TimelineSnapshot> {
  const reader = await display(timeline);
  const snapshot = withStoredSettlements(timeline, timeline.getSnapshot({ limit }));
  if (!reader || limit <= 0) return snapshot;
  const first = snapshot.turns[0];
  if (first?.seq === 0) return snapshot;
  if (snapshot.turns.length >= limit) return snapshot.hasOlder ? snapshot : { ...snapshot, hasOlder: true };
  const page = await reader.readPage({ beforeSeq: first?.seq, limit: limit - snapshot.turns.length });
  reader.checkEpoch();
  return { ...snapshot, turns: [...page.turns.map(row => row.turn), ...snapshot.turns], hasOlder: page.hasOlder };
}

export async function displayOlder(
  timeline: SessionTimeline,
  input: { beforeTurnId: string; limit?: number },
): Promise<TimelineOlderResult> {
  const reader = await display(timeline);
  const window = timeline.getOlder(input);
  if (!reader) return window;
  const limit = input.limit ?? DISPLAY_PAGE_TURNS;
  if (window.turns.length >= limit) {
    return window.hasOlder || !hasStoredPrefix(window.turns[0]) ? window : { ...window, hasOlder: true };
  }
  const { turns: live } = timeline.getSnapshot();
  const first = window.turns[0] ?? live.find(turn => turn.id === input.beforeTurnId);
  if (first?.seq === 0) return window;
  if (!first && live[0]) {
    const anchor = await reader.locate({ kind: 'turn', value: input.beforeTurnId });
    if (!anchor || anchor.seq >= live[0].seq) return window;
  }
  const page = await reader.readPage({
    limit: limit - window.turns.length,
    ...(first ? { beforeSeq: first.seq } : { beforeTurnId: input.beforeTurnId }),
  });
  reader.checkEpoch();
  return { epoch: window.epoch, turns: [...page.turns.map(row => row.turn), ...window.turns], hasOlder: page.hasOlder };
}

export async function displayTurnIdForSeq(timeline: SessionTimeline, seq: number): Promise<string | undefined> {
  const reader = await display(timeline);
  if (reader) {
    const { turns } = timeline.getSnapshot();
    const first = turns[0];
    if (first && seq >= first.seq) return turns.find(turn => turn.seq === seq)?.id;
    return (await reader.locate({ kind: 'seq', value: seq }))?.turnId;
  }
  for await (const page of displayTurnPages(timeline)) {
    const turn = page.find(one => one.seq === seq);
    if (turn) return turn.id;
  }
}

export type LocatedDisplayTurn = { turn: TranscriptTurn; hasOlder: boolean };

export async function findDisplayTurn(
  timeline: SessionTimeline,
  identity: DisplayIdentity,
  matches: (turn: TranscriptTurn) => boolean,
): Promise<LocatedDisplayTurn | null> {
  const reader = await display(timeline);
  if (reader) {
    return reader.withReadLease(async () => {
      const { turns } = timeline.getSnapshot();
      const live = turns.find(matches);
      const first = turns[0];
      const location = await reader.locate(identity);
      if (!location || (first && first.seq <= location.seq)) return live ? { turn: live, hasOlder: hasStoredPrefix(live) } : null;
      const stored = await reader.readTurn(location);
      return stored && matches(stored.turn) ? { turn: stored.turn, hasOlder: hasStoredPrefix(stored.turn) } : null;
    });
  }
  for await (const page of displayTurnPages(timeline)) {
    const turn = page.find(matches);
    if (turn) return { turn, hasOlder: turn.seq > 0 };
  }
  return null;
}

/** Read old to new, with only one body page held by the caller at a time. */
export async function* displayTurnPages(timeline: SessionTimeline): AsyncIterable<readonly TranscriptTurn[]> {
  const reader = await display(timeline);
  const newest = timeline.getSnapshot();
  const first = newest.turns[0];
  if (reader) {
    if (first?.seq !== 0) {
      for await (const page of reader.scan({ beforeSeq: first?.seq, batchSize: DISPLAY_PAGE_TURNS })) {
        yield page.map(row => row.turn);
      }
    }
  } else if (newest.hasOlder && first) {
    // The in-memory journal/stand-in timeline has no display directory. Keep only its page anchors for the reverse walk.
    const anchors: string[] = [];
    let before = first.id;
    let older = timeline.getOlder({ beforeTurnId: before, limit: DISPLAY_PAGE_TURNS });
    while (older.turns.length > 0) {
      anchors.push(before);
      if (!older.hasOlder) break;
      before = older.turns[0]!.id;
      older = timeline.getOlder({ beforeTurnId: before, limit: DISPLAY_PAGE_TURNS });
    }
    for (let index = anchors.length - 1; index >= 0; index -= 1) {
      yield timeline.getOlder({ beforeTurnId: anchors[index]!, limit: DISPLAY_PAGE_TURNS }).turns;
    }
  }
  reader?.checkEpoch();
  if (newest.turns.length > 0) yield newest.turns;
}

/** A rail page reads directory rows only. Its cursors use turn IDs so removed turns cannot shift a page. */
export async function displayOutline(timeline: SessionTimeline, input: SessionOutlineRequest): Promise<SessionOutlinePage> {
  const reader = await display(timeline);
  if (!reader) return outlineFromMemory(timeline, input);

  const { turns: live } = timeline.getSnapshot({ limit: DISPLAY_PAGE_TURNS });
  const pos = async (id: string) => {
    const loaded = live.find(turn => turn.id === id);
    if (loaded) return loaded.seq;
    const stored = await reader.locate({ kind: 'turn', value: id });
    if (stored && (!live[0] || stored.seq < live[0].seq)) return stored.seq;
  };
  const upper = await pos(input.beforeTurnId);
  if (upper === undefined || upper === 0) return { turns: [] };
  const cursor = input.cursor && await pos(input.cursor.turnId);
  const edge = cursor !== undefined && cursor < upper ? cursor : undefined;
  const newer = edge !== undefined && input.cursor?.direction === 'newer';
  const beforeSeq = newer ? upper : edge ?? upper;
  const afterSeq = newer ? edge : undefined;
  const page = await reader.outline({ beforeSeq: Math.min(beforeSeq, live[0]?.seq ?? beforeSeq), afterSeq,
    limit: OUTLINE_PAGE_TURNS, ...(newer ? { direction: 'newer' } : {}) });
  reader.checkEpoch();
  const recent = live.filter(turn => turn.seq < beforeSeq && (afterSeq === undefined || turn.seq > afterSeq));
  const entries = [...page.entries, ...recent.map(turn => outlineEntryOfTurn(turn))];
  const overflow = entries.length > OUTLINE_PAGE_TURNS;
  const selected = newer ? entries.slice(0, OUTLINE_PAGE_TURNS) : entries.slice(-OUTLINE_PAGE_TURNS);
  return finishOutlinePage(selected, newer || overflow || page.hasOlder,
    newer ? overflow || page.hasNewer === true : edge !== undefined, displayReceiptLookup(reader.store));
}

function finishOutlinePage(
  entries: readonly DisplayOutlineEntry[], older: boolean, newer: boolean,
  lookup: Parameters<typeof outlineInputWithReceipt>[1],
): SessionOutlinePage {
  if (!entries.length) return { turns: [] };
  const turns = entries.flatMap(({ turnId, seq, inputs }) => {
    const visible = inputs.flatMap(input => outlineInputWithReceipt(input, lookup) ?? []);
    return visible.length ? [{ id: turnId, seq, inputs: visible }] : [];
  });
  return { turns, ...(older ? { older: entries[0]!.turnId } : {}), ...(newer ? { newer: entries.at(-1)!.turnId } : {}) };
}

function outlineFromMemory(timeline: SessionTimeline, input: SessionOutlineRequest): SessionOutlinePage {
  let page = timeline.getOlder({ beforeTurnId: input.beforeTurnId, limit: OUTLINE_PAGE_TURNS });
  const newest = page;
  let newerWindow: readonly TranscriptTurn[] = [];
  while (input.cursor && page.turns.length) {
    const at = page.turns.findIndex(turn => turn.id === input.cursor?.turnId);
    if (at !== -1) {
      if (input.cursor.direction === 'older') {
        const previous = timeline.getOlder({ beforeTurnId: input.cursor.turnId, limit: OUTLINE_PAGE_TURNS });
        return finishOutlinePage(previous.turns.map(turn => outlineEntryOfTurn(turn)), previous.hasOlder, true, () => null);
      }
      const turns = [...page.turns.slice(at + 1), ...newerWindow];
      return finishOutlinePage(turns.slice(0, OUTLINE_PAGE_TURNS).map(turn => outlineEntryOfTurn(turn)),
        true, turns.length > OUTLINE_PAGE_TURNS || (newerWindow.length > 0 && newerWindow.at(-1)?.id !== newest.turns.at(-1)?.id), () => null);
    }
    if (!page.hasOlder) break;
    newerWindow = page.turns;
    page = timeline.getOlder({ beforeTurnId: page.turns[0]!.id, limit: OUTLINE_PAGE_TURNS });
  }
  return finishOutlinePage(newest.turns.map(turn => outlineEntryOfTurn(turn)), newest.hasOlder, false, () => null);
}

function itemWithId(items: readonly TranscriptItem[], id: string): TranscriptItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.kind === 'tool-group') {
      const nested = itemWithId(item.children, id);
      if (nested) return nested;
    }
  }
}

export async function displayToolImage(timeline: SessionTimeline, itemId: string, index: number) {
  if (typeof itemId !== 'string' || !Number.isSafeInteger(index) || index < 0) return null;
  const binding = displays.get(timeline);
  const epoch = timeline.epoch;
  const readLive = async () => timeline.readToolImage?.(itemId, index);
  const live = await (binding ? binding.reader.track(readLive) : readLive());
  if (binding && (displays.get(timeline) !== binding || timeline.epoch !== epoch)) return null;
  if (live) return live;
  const reader = await display(timeline);
  const { turns } = timeline.getSnapshot();
  if (!reader || turns.some(turn => itemWithId(turn.items, itemId))) return null;
  return reader.withReadLease(async () => {
    const location = await reader.locate({ kind: 'item', value: itemId });
    if (location && turns[0] && location.seq >= turns[0].seq) return null;
    const stored = location && await reader.readTurn(location);
    if (!stored) return null;
    reader.checkEpoch();
    const result = await readStoredToolImage(stored, itemId, index);
    reader.checkEpoch();
    return result;
  });
}

export type ToolOutputDetail = { outputText?: string; rawOutput?: string };

/**
 * A tool's whole output (`sessionToolDetail`): inline, or read back from the session record its large output stayed in.
 * That record must still be the file the display directory was folded from (path and inode in its head), and the line
 * must still give the same text; otherwise `record-gone`, never a read of the file that replaced it. Null: no such tool.
 */
export async function displayToolOutput(timeline: SessionTimeline, itemId: string): Promise<ToolOutputDetail | 'record-gone' | null> {
  if (typeof itemId !== 'string') return null;
  const reader = await display(timeline);
  let item = timeline.getSnapshot().turns.map(turn => itemWithId(turn.items, itemId)).find(Boolean);
  if (!item && reader) {
    item = await reader.withReadLease(async () => {
      const location = await reader.locate({ kind: 'item', value: itemId });
      const stored = location && await reader.readTurn(location);
      reader.checkEpoch();
      return stored ? itemWithId(stored.turn.items, itemId) : undefined;
    });
  }
  if (!item || !('toolCallId' in item)) return null;
  const inline: ToolOutputDetail = { ...(item.outputText !== undefined ? { outputText: item.outputText } : {}),
    ...(item.rawOutput !== undefined ? { rawOutput: item.rawOutput } : {}) };
  const held = item.outputRecord;
  if (!held) return inline;
  if (!reader) return null;
  const { toolCallId } = item;
  const read = await reader.track(async () => {
    const head = await reader.store.head();
    if (!head) return null;
    const { path, inode, harness, providerSessionId } = head.source;
    if ((await stat(path).catch(() => null))?.ino !== inode) return null;
    const records = await import('@gugu/session-core/session-record');
    const decode = harness === 'claude' ? records.claudeToolOutputs
      : harness === 'codex' ? (line: Record<string, unknown>) => records.codexToolOutputs(line, { harness, providerSessionId, recordPath: path, roots: [] })
        : null;
    return decode && records.readToolOutput(path, held, toolCallId, decode);
  });
  reader.checkEpoch();
  return read ? { ...inline, ...read } : 'record-gone';
}

async function readStoredToolImage(stored: DisplayTurn, itemId: string, index: number) {
  const item = itemWithId(stored.turn.items, itemId);
  if (!item || !('toolCallId' in item)) return null;
  const inline = 'images' in item ? item.images?.[index] : undefined;
  if (inline && !readElidedPicture(inline.data)) return inline.data.length <= 8 * 1024 * 1024 ? inline : null;
  const image = inline ?? ('imageRefs' in item ? item.imageRefs?.[index] : undefined);
  const ref = stored.images.find(row => row.itemId === itemId)?.refs[index];
  if (!image || !ref) return null;
  const { readRecordImage } = await import('@gugu/session-core/session-record');
  const data = await readRecordImage(ref);
  return data === null ? null : { mimeType: image.mimeType, data };
}
