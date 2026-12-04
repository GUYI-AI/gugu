import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  createSessionRecordSource, createSessionTimeline, eventOwnerIds, projectLateToolImages,
  type HostPromptReceipts, type RecordEntry, type SessionRecordResume, type SessionRecordSource, type SessionTimeline, type SessionTimelineDeps,
} from '@gugu/session-core/session-record';
import { AcpTranscriptParser } from '@gugu/session-core/acp/transcript-parser';
import type { DisplayTurnControl } from '@gugu/session-core/session-record/display-state';
import {
  DISPLAY_INDEX_BATCH_KEYS, DISPLAY_SEGMENT_BYTES, type DisplayHead, type DisplayRestartPoint, type DisplaySegmentWrite,
  type DisplaySourceIdentity, type DisplayStore, type DisplayTailState, type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';
import { DECODER_ROOT, openDecoderWriterPins } from './display-decoder-pins';
import { DisplayJournal, projectDisplayTurn } from './display-journal';
import { repairSessionDisplay, type DisplayRepairPosition } from './display-repair';
import { openDisplayPromptReceipts } from './display-prompt-receipts';
import { bindDisplayReceipts, displayTurnWithReceipts } from './display-receipt-view';
import { DisplaySegmentReadError, displayTurnLogicalBytes } from './display-segment-disk';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';
import type { FoldRequest } from './fold';

type OpenDeps = Omit<SessionTimelineDeps, 'sessionId' | 'display' | 'archive' | 'journal'> & {
  repair?: (position: DisplayRepairPosition) => Promise<DisplayHead>;
  maintenance?: () => void;
};
type JournalHooks = NonNullable<NonNullable<SessionTimelineDeps['display']>['journal']>;
type CheckpointCursor = { resume: Promise<SessionRecordResume | null | undefined>; budget: { remainingBytes: number } };
export type OpenDisplayTimeline = {
  timeline: SessionTimeline;
  store: DisplayStore;
  flush(): Promise<DisplayHead>;
  repair(position: DisplayRepairPosition): Promise<DisplayHead | null>;
  close(): Promise<void>;
};

/** One bounded current segment and the visible window; the directory owns every older body. */
class DisplayWriter {
  private current = new Map<string, DisplayTurn>();
  private captured = new Map<string, DisplayTurn>();
  private restored = new Set<string>();
  private changed = new Set<string>();
  private sizes = new Map<string, number>();
  private state!: DisplayTailState;
  private segment = 0;
  private from?: DisplayRestartPoint;
  private lastCommitAt = 0;
  private resetting: Promise<void> = Promise.resolve();
  private sourceBytes = 0;
  private head: DisplayHead | null;
  private turnCount = 0;

  constructor(readonly store: Awaited<ReturnType<typeof openDisplayStore>>, readonly source: SessionRecordSource,
    private readonly request: FoldRequest, head: DisplayHead | null, private readonly hostPrompts?: HostPromptReceipts) {
    this.head = head;
    this.turnCount = head?.turnCount ?? 0;
  }

  async initialize(): Promise<void> {
    if (!this.head) return;
    this.state = this.head.state;
    this.sourceBytes = this.head.sourceBytes;
    if (this.head.currentSegment !== null) {
      this.segment = this.head.currentSegment;
      for (const row of await this.store.readSegment(this.segment)) {
        this.keep(row, false);
        this.restored.add(row.turn.id);
      }
      const [segment] = await this.store.segments({ before: this.segment + 1, limit: 1 });
      this.from = segment?.from ?? this.restart(this.head);
    } else this.from = this.restart(this.head);
  }

  private restart(head: DisplayHead): DisplayRestartPoint {
    return { source: head.source, resume: head.resume, state: head.state, sourceBytes: head.sourceBytes };
  }

  adoptRepairedHead(head: DisplayHead): void { this.head = head; }

  async reset(): Promise<void> {
    this.resetting = this.store.reset();
    await this.resetting;
    this.head = null; this.current.clear(); this.captured.clear(); this.restored.clear(); this.sizes.clear(); this.changed.clear();
    this.segment = 0; this.turnCount = 0; this.sourceBytes = 0; this.from = undefined;
  }

  private keep(row: DisplayTurn, dirty = true): void {
    const old = this.captured.get(row.turn.id);
    const restored = this.restored.delete(row.turn.id);
    if (old && sameRow(old, row, restored)) {
      // The first window is decoded independently from the current segment. Compare its values once,
      // then keep the restored object references for subsequent incremental comparisons.
      this.captured.set(row.turn.id, row);
      return;
    }
    row = projectDisplayTurn(row);
    this.current.set(row.turn.id, row);
    this.captured.set(row.turn.id, row);
    this.sizes.set(row.turn.id, displayTurnLogicalBytes(row));
    if (dirty) this.changed.add(row.turn.id);
    this.turnCount = Math.max(this.turnCount, row.turn.seq + 1);
  }

  capture(timeline: SessionTimeline): void {
    const slice = timeline.displaySlice!();
    this.state = slice.state;
    for (const row of slice.turns) this.keep(row);
    // Comparison references are only for the window, not a second historical body collection.
    const alive = new Set(slice.turns.map(row => row.turn.id));
    for (const id of this.captured.keys()) if (!alive.has(id)) this.captured.delete(id);
  }

  hasJoinedNativeTurns(): boolean { return this.state?.joinedNativeTurns === true; }

  async beforeEntries(timeline: SessionTimeline, entries: RecordEntry[]): Promise<RecordEntry[]> {
    await this.resetting;
    const ready: RecordEntry[] = [];
    const index = this.store.index;
    for (let at = 0; at < entries.length;) {
      const batch = entries.slice(at, at + DISPLAY_INDEX_BATCH_KEYS).map(entry => {
        const event = entry.event && !timeline.ownsDisplayEvent?.(entry.event) ? entry.event : null;
        return { entry, event, ownerKeys: event ? eventOwnerIds(event) : [] };
      });
      const seen = new Set(index.getMany('seenEntries', batch.flatMap(({ entry, event }) => event ? [entry.key] : [])).keys());
      const owners = index.getMany('owners', batch.flatMap(({ entry, ownerKeys }) => seen.has(entry.key) ? [] : ownerKeys));
      for (const { entry, event, ownerKeys } of batch) {
        at++;
        if (!event) { ready.push(entry); continue; }
        if (seen.has(entry.key)) continue;
        const id = ownerKeys.map(key => owners.get(key)).find(Boolean);
        if (!id) { ready.push(entry); continue; }
        let row = this.current.get(id);
        const generation = this.head?.generation;
        if (!row) {
          const epoch = timeline.epoch;
          const diskEpoch = this.head?.epoch;
          row = (await this.store.withReadLease(async () => {
            const location = await this.store.locate({ kind: 'turn', value: id });
            return location && this.store.readTurn(location);
          })) ?? undefined;
          if (timeline.epoch !== epoch || this.head?.epoch !== diskEpoch) {
            throw new Error('The session record changed while reading a historical event owner');
          }
        }
        if (!row) throw new Error('A historical event owner is missing from its display segment');
        this.reviseHistoricalTurn(timeline, entry, event, row);
        seen.add(entry.key);
        // An inline repair can republish during the await. Requery only the unprocessed entries.
        if (this.head?.generation !== generation) break;
      }
    }
    return ready;
  }

  private reviseHistoricalTurn(timeline: SessionTimeline, entry: RecordEntry, event: NonNullable<RecordEntry['event']>, row: DisplayTurn): void {
    const id = row.turn.id;
    const parser = new AcpTranscriptParser({ sessionId: this.request.sessionId, turnIndexBase: row.turn.seq });
    const control = row.control as DisplayTurnControl;
    const data = this.state.data as { parser: Parameters<AcpTranscriptParser['restoreState']>[0] };
    parser.restoreState({ ...data.parser, ...control, transcript: { committed: [row.turn], active: null } });
    parser.pushRecordEvent(event, entry.at ?? Date.now(), null, { key: entry.turn ?? entry.key, opens: false });
    const state = parser.snapshotState();
    const updated = state.transcript.committed.find(turn => turn.id === id) ?? state.transcript.active;
    if (!updated || updated.id !== id) throw new Error('A historical event changed its owning turn');
    const revised = projectLateToolImages({
      ...row, turn: updated, control: { agents: state.agents, plan: state.plan, active: false },
    }, entry);
    this.keep(revised);
    this.store.index.set('seenEntries', entry.key, '1');
    timeline.publishDisplayRevision?.(this.hostPrompts ? displayTurnWithReceipts(revised, this.hostPrompts) : revised);
  }

  async checkpoint(force = false, captured?: CheckpointCursor): Promise<DisplayHead> {
    await this.resetting;
    const bytes = [...this.sizes.values()].reduce((sum, size) => sum + size, 0);
    if (!force && bytes < DISPLAY_SEGMENT_BYTES && Date.now() - this.lastCommitAt < 1000 && this.head) return this.head;
    if (!force && !this.changed.size && this.head) return this.head;
    const to = await this.checkpointCursor(captured);
    const from = this.from ??= { ...to, resume: null, sourceBytes: 0, state: { ...this.state, turnIndexBase: 0 } };
    if (this.head && !this.changed.size && this.sourceBytes === this.head.sourceBytes
      && JSON.stringify(to.resume) === JSON.stringify(this.head.resume)) return this.head;
    const { writes, group } = this.groupSegments(from, to);
    // One completed native block owns one atomic cursor. An oversized turn can sit between two
    // ordinary groups, so all of those segments must publish together before that cursor advances.
    this.head = await this.store.commit({ expectedGeneration: this.head?.generation ?? null,
      head: { epoch: this.head?.epoch ?? `display-${randomUUID()}`, ...to,
        turnCount: this.turnCount, currentSegment: group.length ? this.segment : null }, segments: writes });
    this.current = new Map(group.map(row => [row.turn.id, row]));
    this.sizes = new Map(group.map(row => [row.turn.id, this.sizes.get(row.turn.id)!]));
    if (writes.some(segment => segment.sealed)) this.from = to;
    this.changed.clear(); this.lastCommitAt = Date.now();
    return this.head;
  }

  private async checkpointCursor(captured?: CheckpointCursor): Promise<DisplayRestartPoint> {
    const budget = captured?.budget ?? { remainingBytes: Number.MAX_SAFE_INTEGER };
    const resume = await (captured?.resume ?? this.source.resumePoint?.(budget)) ?? null;
    const { harness, providerSessionId, recordPath, roots } = this.request.locator;
    const path = await this.source.recordPath?.() ?? recordPath ?? roots[0] ?? '';
    const info = await stat(path).catch(() => null);
    const source: DisplaySourceIdentity = { harness, providerSessionId, path,
      inode: info?.ino ?? 0, bytes: info?.size ?? 0, mtimeMs: info?.mtimeMs ?? 0 };
    this.sourceBytes = Number.MAX_SAFE_INTEGER - budget.remainingBytes;
    return { source, resume, state: this.state, sourceBytes: this.sourceBytes };
  }

  private groupSegments(from: DisplayRestartPoint, to: DisplayRestartPoint): { writes: DisplaySegmentWrite[]; group: DisplayTurn[] } {
    const writes: DisplaySegmentWrite[] = [];
    const all = [...this.current.values()].sort((a, b) => a.turn.seq - b.turn.seq);
    let group: DisplayTurn[] = [], size = 0;
    for (const row of all) {
      const length = this.sizes.get(row.turn.id)!;
      if (group.length && size + length > DISPLAY_SEGMENT_BYTES) {
        writes.push({ number: this.segment++, sealed: true, turns: group, from, to });
        group = []; size = 0;
      }
      group.push(row); size += length;
    }
    if (group.length) writes.push({ number: this.segment, sealed: false, turns: group, from, to });
    return { writes, group };
  }
}

function sameRow(a: DisplayTurn, b: DisplayTurn, restored: boolean): boolean {
  const { items: _a, ...left } = a.turn, { items: _b, ...right } = b.turn;
  const x = a.control as DisplayTurnControl | undefined, y = b.control as DisplayTurnControl | undefined;
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  return (a.turn.items === b.turn.items || (restored && same(a.turn.items, b.turn.items)))
    && same(left, right) && same(a.images, b.images) && same(a.settlements, b.settlements)
    && (x === y || (x?.active === y?.active && (x?.plan === y?.plan || (restored && same(x?.plan, y?.plan)))
      && x?.agents.length === y?.agents.length
      && (x?.agents.every((one, index) => one === y?.agents[index] || (restored && same(one, y?.agents[index]))) ?? true)));
}

function journalHooks(journal: DisplayJournal | undefined, checkpoint: JournalHooks['checkpoint']): JournalHooks | undefined {
  if (!journal) return;
  return { entries: entries => journal.entries(entries), reset: () => journal.reset(), resume: () => journal.resume(), checkpoint };
}

function observeJournalReset(source: SessionRecordSource, afterReset: () => Promise<void>,
  serialize: (apply: () => Promise<void>) => Promise<void>,
): void {
  const start = source.start.bind(source);
  const read = source.catchUp?.bind(source);
  let reset = Promise.resolve();
  source.start = (events, resume) => start({ ...events, onReset(reason) {
    reset = serialize(async () => {
      events.onReset(reason);
      await afterReset();
    });
    void reset.catch(error => events.onError?.(error));
  } }, resume);
  source.catchUp = async () => {
    await read?.();
    await reset;
  };
}

/** Opens only the last visible page plus the current write segment, never a whole historical JSON. */
export async function openDisplayTimeline(request: FoldRequest, deps: OpenDeps = {}): Promise<OpenDisplayTimeline> {
  if (deps.hostPrompts || !request.hostDatabase) return openTimeline(request, deps);
  const receipts = openDisplayPromptReceipts(request.hostDatabase, request.sessionId);
  try {
    const opened = await openTimeline(request, { ...deps, hostPrompts: receipts.hostPrompts, promptTurns: receipts.promptTurns });
    let closed: Promise<void> | undefined;
    return { ...opened, close: () => closed ??= opened.close().finally(receipts.close) };
  } catch (error) {
    receipts.close();
    throw error;
  }
}

async function openTimeline(request: FoldRequest, { repair: repairInWorker, maintenance, ...deps }: OpenDeps): Promise<OpenDisplayTimeline> {
  const directory = sessionDisplayDirectory(request.userData, request.sessionId);
  let queue = Promise.resolve();
  const applying = new AsyncLocalStorage<boolean>();
  const serialize = <T>(apply: () => Promise<T>): Promise<T> => {
    const own = queue.then(() => store.withReadLease(() => applying.run(true, apply)));
    queue = own.then(() => undefined, () => undefined);
    return own;
  };
  let adoptRepair: ((head: DisplayHead) => void) | undefined;
  const publishedRepair = async (position: DisplayRepairPosition) => {
    if (!store.repairedFile(position)) return null;
    const head = await store.head();
    if (head) adoptRepair?.(head);
    return head;
  };
  const repair = async (position: DisplayRepairPosition) => {
    const published = await publishedRepair(position);
    if (published) return published;
    try {
      const head = await (repairInWorker ? repairInWorker(position) : repairSessionDisplay(request, deps, position));
      if (head) adoptRepair?.(head);
      return head;
    } catch (cause) {
      // The worker can exit after committing but before replying. Adopt only an already
      // published replacement, so the live writer can commit its pending keys at the new head.
      const committed = await publishedRepair(position);
      if (committed) return committed;
      if (cause instanceof DisplaySegmentReadError) throw cause;
      throw new DisplaySegmentReadError(position.segment, position.generation, cause, position.upgrade);
    }
  };
  const store = await openDisplayStore(request.userData, request.sessionId, { maintenance, recovery: async ({ segment, generation, upgrade }) => {
    const apply = () => repair({ segment, generation, ...(upgrade ? { upgrade } : {}) });
    await (applying.getStore() ? apply() : serialize(apply));
  } });
  const pins = await store.withReadLease(async () => openDecoderWriterPins(directory, work => store.withReadLease(work), maintenance))
    .catch(async error => { await store.close(); throw error; });
  const closePins = () => store.withReadLease(async () => pins.close()).finally(maintenance);
  const tail = request.worker ? { tailDriver: 'external' as const } : {};
  const source = createSessionRecordSource(request.locator, { parentLineage: request.parentLineage,
    applyBlock: serialize,
    indexFile: join(directory, DECODER_ROOT), indexWorkDir: pins.workDirectory, repairIndex: true, decoderPins: pins,
    fill: true, ...tail });
  const secondary = request.journal ? createSessionRecordSource(request.journal, { applyBlock: serialize, ...tail }) : undefined;
  let journal: DisplayJournal | undefined;
  let timeline: SessionTimeline | undefined;
  try {
    const before = await store.head();
    if (before && !before.resume && before.turnCount > 0) await store.reset();
    const page = await store.readPage({ limit: 20 });
    const head = await store.head();
    const writer = new DisplayWriter(store, source, request, head, deps.hostPrompts);
    adoptRepair = next => writer.adoptRepairedHead(next);
    const primaryJournal = request.locator.harness === 'gugu';
    if (secondary || primaryJournal || request.hostDatabase) {
      journal = new DisplayJournal(directory, store);
      if (!primaryJournal && !secondary) journal.reset();
    }
    let opening = true;
    const checkpointDisplay = async (one: SessionTimeline, force = false, captured?: Parameters<DisplayWriter['checkpoint']>[1]) => {
      const updateProjection = !opening && journal && (journal.needsMerge() || writer.hasJoinedNativeTurns());
      const nativeHead = await writer.checkpoint(force || Boolean(updateProjection), captured);
      if (!journal || opening) return nativeHead;
      const resume = await secondary?.resumePoint?.({ remainingBytes: Number.MAX_SAFE_INTEGER });
      const view = await journal.refresh(nativeHead, resume);
      const lookup = deps.hostPrompts;
      const turns = lookup && view.turns ? view.turns.map(row => displayTurnWithReceipts(row, lookup)) : view.turns;
      one.publishDisplayJournal?.(turns, view.reset);
      return view.head;
    };
    if (secondary) observeJournalReset(secondary, async () => {
      if (timeline && !opening) await checkpointDisplay(timeline, true);
    }, serialize);
    await writer.initialize();
    const reset = source.start.bind(source);
    source.start = (events, resume) => store.withReadLease(() => reset({ ...events, onReset(reason) {
      if (applying.getStore()) {
        void writer.reset();
        events.onReset(reason);
      } else {
        void serialize(async () => { await writer.reset(); events.onReset(reason); }).catch(error => events.onError?.(error));
      }
    } }, resume));
    timeline = await createSessionTimeline(source, { ...deps, journal: secondary, sessionId: request.sessionId,
      ...(request.answerableQuestions ? { answerableQuestions: true } : {}),
      display: { index: store.index, ...(head ? { initial: { head, turns: page.turns } } : {}),
        beforeEntries: (one, entries) => writer.beforeEntries(one, entries), applied: one => writer.capture(one),
        checkpoint: async one => { await checkpointDisplay(one); },
        journal: journalHooks(journal, async one => { await checkpointDisplay(one, true); }),
      } });
    const own = timeline;
    await serialize(async () => {
      opening = false;
      writer.capture(own);
      await checkpointDisplay(own, true);
    });
    await store.finishLegacyUpgrade();
    let closed: Promise<void> | undefined;
    const readable = journal?.store ?? store;
    if (deps.hostPrompts) bindDisplayReceipts(readable, deps.hostPrompts);
    return { timeline: own, store: readable, repair: position => serialize(() => repair(position)), flush: () => serialize(async () => {
      writer.capture(own);
      return checkpointDisplay(own, true);
    }), close() {
      return closed ??= (async () => {
        try {
          await own.catchUp();
          await serialize(async () => {
            writer.capture(own);
            const budget = { remainingBytes: Number.MAX_SAFE_INTEGER };
            const resume = Promise.resolve(source.resumePoint?.(budget));
            await checkpointDisplay(own, true, { resume, budget });
            own.dispose();
          });
        } finally { own.dispose(); await closePins().finally(() => readable.close()); }
      })();
    } };
  } catch (error) {
    timeline?.dispose(); source.stop(); secondary?.stop();
    await closePins().finally(() => (journal?.store ?? store).close());
    throw error;
  }
}
