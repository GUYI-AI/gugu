import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import type { RecordArchiveBudget, RecordEntry, SessionRecordResume, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { pollInterval, readSlices, type SessionRecordSourceOptions } from './shared';
import { RecordDiskIndex } from './record-disk-index';
import { TailDeliveryError } from './tail-reader';

type NativeChildResume = { nativeChildren?: number; root?: SessionRecordResume;
  children?: Record<string, SessionRecordResume>; known?: string[]; generation?: string };

function projectChildEntry(id: string, entry: RecordEntry): RecordEntry | [] {
  const { key, at, boundary, event } = entry;
  if (boundary) return { key, at, event: childState(id,
    boundary.kind === 'turn_failed' ? 'failed' : boundary.kind === 'turn_aborted' ? 'stopped' : 'completed') };
  // Nested children settle from their own streams. Their positions do not belong to the root.
  if (!event || event.kind === 'subagent_done') return [];
  if (event.kind === 'subagent_update' || event.kind === 'subagent_stream') return { ...entry, position: undefined };
  if (event.kind === 'message' && event.role === 'user') return { key, at, event: childState(id, 'in_progress') };
  return { ...entry, position: undefined, event: { kind: 'subagent_stream', subagentSessionId: id, event } };
}

export function withSubagentSources(
  root: SessionRecordSource,
  createChild: (id: string) => SessionRecordSource,
  recreate: () => SessionRecordSource,
  options?: SessionRecordSourceOptions,
): SessionRecordSource {
  if (options?.indexFile) return new IndexedChildSources(root, createChild, recreate, options.indexFile, options).source();
  const children = new Map<string, SessionRecordSource>();
  const starting = new Map<string, Promise<void>>();
  const childIds = new Set<string>();
  let stopped = false;
  let initializing = true;
  let sink: SessionRecordSourceEvents | null = null;
  let replacement: SessionRecordSource | null = null;
  let childResumes: Partial<Record<string, SessionRecordResume>> = {};

  function stopChildren(): void {
    for (const source of children.values()) source.stop();
    children.clear();
  }

  async function restartChildSources(reason: 'source_replaced' | 'source_unreadable'): Promise<void> {
    if (stopped || replacement || !sink) return;
    root.stop();
    stopChildren();
    sink.onReset(reason);
    replacement = recreate();
    await replacement.start(sink);
  }

  function ensureChild(id: string): Promise<void> {
    if (stopped || children.has(id)) return Promise.resolve();
    const pending = starting.get(id);
    if (pending) return pending;
    const source = createChild(id);
    children.set(id, source);
    const read = source.start({
      onError: error => sink?.onError?.(error),
      onCheckpoint: () => sink?.onCheckpoint?.(),
      async onEntries(entries) {
        const mapped = entries.flatMap(entry => projectChildEntry(id, entry));
        if (stopped || children.get(id) !== source) return;
        await sink?.onEntries(mapped);
      },
      onReset: (reason) => {
        void restartChildSources(reason).catch((error: unknown) => options?.warn?.('Native child record restart failed', { error: String(error) }));
      },
    }, childResumes[id]).catch((error: unknown) => {
      if (children.get(id) === source) children.delete(id);
      options?.warn?.('Native child record read failed', { childId: id, error: String(error) });
      throw error;
    }).finally(() => starting.delete(id));
    starting.set(id, read);
    return read;
  }


  return {
    locator: root.locator,
    async start(events, resume) {
      sink = events;
      const stored = childResume(resume);
      childResumes = stored?.children ?? {};
      for (const id of [...Object.keys(childResumes), ...(stored?.known ?? [])]) childIds.add(id);
      await root.start({ ...events,
        onReset(reason) {
          stopChildren();
          childIds.clear();
          childResumes = {};
          events.onReset(reason);
        },
        async onEntries(entries) {
          await events.onEntries(entries);
          // Deliver the launch before its child records so the reducer can resolve their owner.
          for (const entry of entries) {
            if (entry.event?.kind === 'subagent' && entry.event.subagentSessionId) {
              childIds.add(entry.event.subagentSessionId);
            }
          }
          if (!initializing) for (const id of childIds) {
            void ensureChild(id).catch((error: unknown) => events.onEntries([{ key: `native-child-error:${id}`, event: childState(id, 'disconnected', String(error)) }]));
          }
        },
      }, stored ? stored.root : resume);
      initializing = false;
      if (!childIds.size || stopped) return;
      // Read a child's history directly after its launch, in launch order. No whole-child body spool
      // or cursor may get ahead of the entries committed by the sink's checkpoint barrier.
      for (const id of childIds) await ensureChild(id);

    },
    async catchUp() {
      if (replacement) return replacement.catchUp?.();
      await root.catchUp?.();
      // A child's file can appear later without another root entry.
      if (!initializing) await Promise.all([...childIds].map((id) => ensureChild(id).catch(() => undefined)));
      await Promise.all(starting.values());
      await Promise.all([...children.values()].map((child) => child.catchUp?.()));
    },
    ...rootPorts(root, () => !replacement),
    async resumePoint(budget) {
      if (replacement) return replacement.resumePoint!(budget);
      // Start every cursor read before yielding because the host immediately stops the sources.
      const [point, childPoints] = await Promise.all([
        root.resumePoint!(budget),
        Promise.all([...children].map(async ([id, child]) => [id, await child.resumePoint?.(budget)] as const)),
      ]);
      if (!point || (budget && (budget.remainingBytes < 0
        || childPoints.some(([, child]) => !child)))) return null;
      const savedChildren = Object.fromEntries(childPoints.filter((point): point is readonly [string, SessionRecordResume] => Boolean(point[1])));
      return { data: { nativeChildren: 2, root: point, children: savedChildren }, fingerprint: [point.fingerprint, ...Object.entries(savedChildren).sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => `${id}:${value.fingerprint}`)].join('|') };
    },
    stop() { stopped = true; replacement?.stop(); root.stop(); stopChildren(); },
  };
}

function childResume(resume: SessionRecordResume | undefined): NativeChildResume | undefined {
  const saved = resume?.data as NativeChildResume | undefined;
  return saved?.nativeChildren === 2 || saved?.nativeChildren === 3 ? saved : undefined;
}

function rootPorts(root: SessionRecordSource, isCurrent: () => boolean):
Pick<SessionRecordSource, 'awaiting' | 'getLineage' | 'startingAt' | 'stamp' | 'recordPath' | 'checkAt' | 'replayRange'> {
  return {
    ...(root.awaiting ? { awaiting: () => isCurrent() && root.awaiting!() } : {}),
    ...(root.getLineage ? { getLineage: () => root.getLineage!() } : {}),
    // Resume the root at its cursor and read each known child from the beginning.
    startingAt: root.startingAt ? async (position, at) => {
      const from = await root.startingAt!(position, at);
      return from && { data: { nativeChildren: 2, root: from, children: {}, known: at === undefined ? [] : root.childIdsAt?.(at) ?? [] }, fingerprint: from.fingerprint };
    } : undefined,
    ...(root.replayRange ? { replayRange: (range, events) => {
      const wrapped = childResume(range.through);
      const through = wrapped ? wrapped.root : range.through;
      if (!through) throw new Error('The display repair has no primary record cursor');
      // The primary bytes alone cannot prove a child-derived projection; the caller verifies the original digest.
      return root.replayRange!({ ...range, through }, events);
    } } : {}),
    stamp: root.stamp ? () => root.stamp!() : undefined,
    recordPath: root.recordPath ? () => root.recordPath!() : undefined,
    checkAt: root.checkAt ? (position) => root.checkAt!(position) : undefined,
  };
}

type ChildPoint = { cursor: SessionRecordResume; bytes: number };
type ActiveChild = { id: string; source: SessionRecordSource };

/** A display source walks known children in launch order and holds only the current reader at each depth. */
class IndexedChildSources {
  private index: RecordDiskIndex | null = null;
  private events!: SessionRecordSourceEvents;
  private active: ActiveChild | null = null;
  private childBytes = 0;
  private epoch = 0;
  private stopped = false;
  private opening = true;
  private scanning: Promise<void> | null = null;
  private scanAgain = false;
  private timer?: ReturnType<typeof setInterval>;
  private replacement: SessionRecordSource | null = null;
  private restarting?: Promise<void>;
  private checkpointReaders = 0;
  private deliveryFailure?: TailDeliveryError;

  constructor(private readonly root: SessionRecordSource,
    private readonly createChild: (id: string) => SessionRecordSource,
    private readonly recreate: () => SessionRecordSource,
    private readonly file: string,
    private readonly options: SessionRecordSourceOptions) {}

  source(): SessionRecordSource {
    return {
      locator: this.root.locator,
      ...rootPorts(this.root, () => !this.replacement),
      start: (events, resume) => this.start(events, resume),
      catchUp: () => this.catchUp(),
      resumePoint: budget => this.resumePoint(budget),
      stop: () => this.stop(),
    };
  }

  private async start(events: SessionRecordSourceEvents, resume?: SessionRecordResume): Promise<void> {
    this.events = events;
    const saved = childResume(resume);
    let rootPoint = saved ? saved.root : resume;
    try {
      this.index = new RecordDiskIndex(`${this.file}-children`, saved?.generation, this.options.indexWorkDir, this.options.decoderPins);
    } catch (error) {
      if (!this.options.repairIndex) throw error;
      this.index = new RecordDiskIndex(`${this.file}-children`, undefined, this.options.indexWorkDir, this.options.decoderPins);
      rootPoint = undefined;
      events.onReset('source_replaced');
    }
    if (this.index.restored) this.childBytes = this.index.state<{ state: { childBytes?: number } }>().state.childBytes ?? 0;
    else if (rootPoint && saved) this.importLegacy(saved);
    try {
      await this.root.start({ ...events, onEntries: this.entries, onReset: this.reset, onError: this.report }, rootPoint);
      if (this.stopped) return;
      await this.scan(true);
      await this.restarting;
      this.opening = false;
      this.watch();
    } catch (error) { this.stop(); throw error; }
  }

  private importLegacy(saved: NativeChildResume): void {
    for (const [id, cursor] of Object.entries(saved.children ?? {})) {
      this.remember(id);
      this.index!.put('cursor', id, cursor);
    }
    for (const id of saved.known ?? []) this.remember(id);
  }

  private remember(id: string): boolean {
    if (!this.index || this.index.has('known', id)) return false;
    this.index.put('known', id);
    return true;
  }

  // A child reader can retire after a failed delivery; the shared sink must stay blocked.
  private readonly report = (error: unknown): void => {
    if (error instanceof TailDeliveryError) {
      if (this.deliveryFailure) return;
      this.deliveryFailure = error;
      clearInterval(this.timer);
    }
    this.events.onError?.(error);
  };

  private assertCheckpointable(): void {
    if (this.deliveryFailure) throw this.deliveryFailure;
  }

  private readonly entries = async (entries: RecordEntry[]): Promise<void> => {
    this.assertCheckpointable();
    await this.events.onEntries(entries);
    let launched = false;
    for (const { event } of entries) {
      if (event?.kind === 'subagent' && event.subagentSessionId && this.remember(event.subagentSessionId)) launched = true;
    }
    // This callback may hold the root's checkpoint gate. A child must acquire it independently.
    if (launched && !this.opening) void this.scan(false).catch(this.report);
  };

  private readonly reset = (reason: 'source_replaced' | 'source_unreadable'): void => {
    this.epoch++;
    this.active?.source.stop();
    this.active = null;
    this.index?.reset();
    this.options.decoderPins?.clearChildren(this.file);
    this.childBytes = 0;
    this.events.onReset(reason);
  };

  private watch(): void {
    const interval = pollInterval(this.options);
    if (this.stopped || this.replacement || this.options.readMode === 'snapshot' || !interval) return;
    this.timer = setInterval(() => {
      if (!this.scanning) void this.scan(false).catch(this.report);
    }, interval);
    this.timer.unref?.();
  }

  private scan(strict: boolean): Promise<void> {
    if (this.deliveryFailure) return Promise.reject(this.deliveryFailure);
    if (this.stopped || this.replacement) return Promise.resolve();
    if (this.scanning) {
      this.scanAgain = true;
      return this.scanning;
    }
    this.scanning = this.scanPasses(strict).finally(() => { this.scanning = null; });
    return this.scanning;
  }

  private async scanPasses(strict: boolean): Promise<void> {
    const pause = readSlices();
    do {
      this.scanAgain = false;
      const epoch = this.epoch;
      for (const id of this.index!.orderedKeys('known')) {
        await this.readChild(id, strict);
        if (this.stopped || this.replacement || this.epoch !== epoch) break;
        await pause();
        if (this.stopped || this.replacement || this.epoch !== epoch) break;
      }
    } while (this.scanAgain && !this.stopped && !this.replacement);
  }

  private readChild(id: string, strict: boolean): Promise<void> {
    const read = () => this.readChildWithCursor(id, strict);
    return this.options.decoderPins?.protect(read) ?? read();
  }

  private async readChildWithCursor(id: string, strict: boolean): Promise<void> {
    let child: ActiveChild | undefined;
    try {
      const source = this.createChild(id);
      child = this.active = { id, source };
      const saved = this.index!.get<ChildPoint>('bounded-cursor', id)?.cursor ?? this.index!.get<SessionRecordResume>('cursor', id);
      await source.start({
        onError: this.report,
        onCheckpoint: () => child === this.active ? this.events.onCheckpoint?.() : undefined,
        onEntries: entries => {
          this.assertCheckpointable();
          if (child === this.active) return this.events.onEntries(entries.flatMap(entry => projectChildEntry(id, entry)));
        },
        onReset: reason => {
          if (child !== this.active) return;
          this.restarting = this.restart(reason);
          void this.restarting.catch(error => this.events.onError?.(error));
        },
      }, saved);
      if (child === this.active) await this.captureChild(child);
    } catch (error) {
      this.assertCheckpointable();
      if (this.stopped || this.replacement) return;
      if (error instanceof TailDeliveryError) { this.report(error); throw error; }
      this.options.warn?.('Native child record read failed', { childId: id, error: String(error) });
      if (strict) throw error;
      await this.events.onEntries([{ key: `native-child-error:${id}`, event: childState(id, 'disconnected', String(error)) }]);
    } finally {
      if (child && child === this.active) { this.active = null; child.source.stop(); }
    }
  }

  private async captureChild(child: ActiveChild): Promise<void> {
    const budget = { remainingBytes: Number.MAX_SAFE_INTEGER };
    const cursor = await child.source.resumePoint?.(budget);
    if (!cursor || this.active !== child || !this.index) return;
    const bytes = Number.MAX_SAFE_INTEGER - budget.remainingBytes;
    const prior = this.index.get<ChildPoint>('bounded-cursor', child.id);
    if (prior?.cursor.fingerprint === cursor.fingerprint && prior.bytes === bytes) return;
    this.options.decoderPins?.childCursor(this.file, child.id, cursor);
    this.index.put('bounded-cursor', child.id, { cursor, bytes });
    this.childBytes += bytes - (prior?.bytes ?? 0);
  }

  private async resumePoint(budget?: RecordArchiveBudget): Promise<SessionRecordResume | null> {
    this.assertCheckpointable();
    if (this.replacement) return await this.replacement.resumePoint?.(budget) ?? null;
    const index = this.index;
    if (!index || this.stopped) return null;
    this.checkpointReaders++;
    const epoch = this.epoch;
    try {
      const [root] = await Promise.all([this.root.resumePoint?.(budget), this.active && this.captureChild(this.active)]);
      this.assertCheckpointable();
      if (!root || this.epoch !== epoch || this.replacement) return null;
      if (budget && (budget.remainingBytes -= this.childBytes) < 0) return null;
      const generation = index.save({ revision: index.revision, childBytes: this.childBytes });
      return { data: { nativeChildren: 3, root, generation }, fingerprint: `${root.fingerprint}|${generation}` };
    } finally {
      this.checkpointReaders--;
      this.closeIndex();
    }
  }

  private async catchUp(): Promise<void> {
    this.assertCheckpointable();
    if (this.stopped || this.options.readMode === 'snapshot') return;
    if (!this.replacement) {
      await this.root.catchUp?.();
      if (!this.opening) await this.scan(false);
    }
    if (this.replacement) {
      await this.restarting;
      await this.replacement.catchUp?.();
    }
  }

  private async restart(reason: 'source_replaced' | 'source_unreadable'): Promise<void> {
    if (this.stopped || this.replacement) return;
    this.replacement = this.recreate();
    clearInterval(this.timer);
    this.root.stop();
    this.reset(reason);
    this.closeIndex();
    await this.replacement.start(this.events);
  }

  private closeIndex(): void {
    if (!this.checkpointReaders && (this.stopped || this.replacement) && this.index) {
      this.index.close();
      this.index = null;
    }
  }

  private stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    this.replacement?.stop();
    this.root.stop();
    this.active?.source.stop();
    this.active = null;
    this.closeIndex();
  }
}

/** Child records update the card. The root record places the completion row in its own turn. */
export function childState(id: string, status: 'in_progress' | 'completed' | 'failed' | 'stopped' | 'disconnected', summary?: string): NormalizedEvent {
  return {
    kind: 'subagent_update', toolCallId: id, agentId: id, subagentSessionId: id,
    ...(summary ? { summary } : {}), status, canCancel: false,
  };
}
