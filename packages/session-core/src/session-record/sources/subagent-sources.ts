import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import type { RecordArchiveBudget, RecordEntry, SessionRecordResume, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { deliverInSlices, readSlices, type SessionRecordSourceOptions } from './shared';

type ChildSourceState = {
  root: SessionRecordSource;
  createChild: (id: string) => SessionRecordSource;
  recreate: () => SessionRecordSource;
  options: SessionRecordSourceOptions | undefined;
  children: Map<string, SessionRecordSource>;
  starting: Map<string, Promise<void>>;
  childIds: Set<string>;
  stopped: boolean;
  initializing: boolean;
  sink: SessionRecordSourceEvents | null;
  replacement: SessionRecordSource | null;
  childResumes: Record<string, SessionRecordResume>;
  /** Initial reads run concurrently; held entries flush in the order the root introduced the children. */
  held: Map<string, RecordEntry[]> | null;
};

function stopChildren(state: ChildSourceState): void {
  for (const source of state.children.values()) source.stop();
  state.children.clear();
}

async function restartChildSources(
  state: ChildSourceState, reason: 'source_replaced' | 'source_unreadable',
): Promise<void> {
  if (state.stopped || state.replacement || !state.sink) return;
  state.root.stop();
  stopChildren(state);
  state.sink.onReset(reason);
  const recreate = state.recreate;
  state.replacement = recreate();
  await state.replacement.start(state.sink);
}

function projectChildEntry(id: string, entry: RecordEntry): RecordEntry | [] {
  if (entry.boundary) return { key: entry.key, at: entry.at, event: childState(id,
    entry.boundary.kind === 'turn_failed' ? 'failed' : entry.boundary.kind === 'turn_aborted' ? 'stopped' : 'completed') };
  const event = entry.event;
  if (!event) return [];
  // A nested launch belongs to this child's stream; nested lifecycle facts already name their own child.
  // A child's positions are in its own file, never a place in the root record.
  if (event.kind === 'subagent_update' || event.kind === 'subagent_stream') return { ...entry, position: undefined };
  // A nested child's finish noted in this child's record has no place in the root record; the nested child's
  // own record settles its card.
  if (event.kind === 'subagent_done') return [];
  if (event.kind === 'message' && event.role === 'user') return { key: entry.key, at: entry.at, event: childState(id, 'in_progress') };
  return { ...entry, position: undefined, event: { kind: 'subagent_stream', subagentSessionId: id, event } };
}

function ensureChild(state: ChildSourceState, id: string): Promise<void> {
  if (state.stopped || state.children.has(id)) return Promise.resolve();
  const pending = state.starting.get(id);
  if (pending) return pending;
  const createChild = state.createChild;
  const source = createChild(id);
  state.children.set(id, source);
  const read = source.start({
    onError: error => state.sink?.onError?.(error),
    onEntries(entries) {
      const mapped = entries.flatMap(entry => projectChildEntry(id, entry));
      if (state.stopped || state.children.get(id) !== source) return;
      const waiting = state.held?.get(id);
      if (waiting) waiting.push(...mapped);
      else state.sink?.onEntries(mapped);
    },
    onReset: (reason) => {
      void restartChildSources(state, reason).catch((error: unknown) => state.options?.warn?.('Native child record restart failed', { error: String(error) }));
    },
  }, state.childResumes[id]).catch((error: unknown) => {
    if (state.children.get(id) === source) state.children.delete(id);
    state.options?.warn?.('Native child record read failed', { childId: id, error: String(error) });
    throw error;
  }).finally(() => state.starting.delete(id));
  state.starting.set(id, read);
  return read;
}

function restoreNativeChildren(state: ChildSourceState, resume: SessionRecordResume | undefined) {
  const saved = resume?.data as { nativeChildren?: number; root?: SessionRecordResume; children?: Record<string, SessionRecordResume>; known?: string[] } | undefined;
  state.childResumes = saved?.nativeChildren === 2 ? saved.children ?? {} : {};
  for (const id of [...Object.keys(state.childResumes), ...(saved?.nativeChildren === 2 ? saved.known ?? [] : [])]) state.childIds.add(id);
  return saved?.nativeChildren === 2 ? saved.root : resume;
}

async function flushInitialChildren(
  state: ChildSourceState, order: string[], waiting: Map<string, RecordEntry[]>,
): Promise<void> {
  // In slices (see `readSlices`). `held` stays up meanwhile so a child's live lines queue behind its history;
  // whatever queued for a child already passed goes out in the last, synchronous sweep.
  const pause = readSlices();
  const sent = new Map(order.map((id) => [id, 0]));
  for (const id of order) {
    await deliverInSlices(waiting.get(id)!, (slice) => {
      sent.set(id, sent.get(id)! + slice.length);
      state.sink?.onEntries(slice);
    }, () => state.stopped, pause);
  }
  state.held = null;
  for (const id of order) {
    const rest = waiting.get(id)!.slice(sent.get(id));
    if (rest.length && !state.stopped) state.sink?.onEntries(rest);
  }
}

async function startSources(
  state: ChildSourceState, events: SessionRecordSourceEvents, resume: SessionRecordResume | undefined,
): Promise<void> {
  state.sink = events;
  const rootResume = restoreNativeChildren(state, resume);
  await state.root.start({ ...events,
    onReset(reason) {
      stopChildren(state);
      state.childIds.clear();
      state.childResumes = {};
      events.onReset(reason);
    },
    onEntries(entries) {
      events.onEntries(entries);
      // Deliver the launch before its child records so the reducer can resolve their owner.
      for (const entry of entries) {
        if (entry.event?.kind === 'subagent' && entry.event.subagentSessionId) state.childIds.add(entry.event.subagentSessionId);
      }
      if (!state.initializing) for (const id of state.childIds) {
        void ensureChild(state, id).catch((error: unknown) => events.onEntries([{ key: `native-child-error:${id}`, event: childState(id, 'disconnected', String(error)) }]));
      }
    },
  }, rootResume);
  state.initializing = false;
  const order = [...state.childIds];
  state.held = new Map(order.map((id) => [id, []]));
  try {
    await Promise.all(order.map(id => ensureChild(state, id)));
    await Promise.all(state.starting.values());
  } finally {
    await flushInitialChildren(state, order, state.held);
  }
}

async function catchUpSources(state: ChildSourceState): Promise<void> {
  if (state.replacement) return state.replacement.catchUp?.();
  await state.root.catchUp?.();
  // A child whose record was not there when its launch was read is looked for again: its file appearing writes
  // nothing in the root record, so no line of the root would start it.
  if (!state.initializing) await Promise.all([...state.childIds].map((id) => ensureChild(state, id).catch(() => undefined)));
  await Promise.all(state.starting.values());
  await Promise.all([...state.children.values()].map((child) => child.catchUp?.()));
}

async function startingAtWithChildren(root: SessionRecordSource, position: number, at: unknown) {
  const from = await root.startingAt!(position, at);
  return from && { data: { nativeChildren: 2, root: from, children: {}, known: at === undefined ? [] : root.childIdsAt?.(at) ?? [] }, fingerprint: from.fingerprint };
}

async function resumeSources(state: ChildSourceState, budget: RecordArchiveBudget | undefined) {
  if (state.replacement) return state.replacement.resumePoint!(budget);
  // The host starts archiving and immediately stops the source. Start every
  // cursor read before yielding, while the child sources still own their readers.
  const [point, childPoints] = await Promise.all([
    state.root.resumePoint!(budget),
    Promise.all([...state.children].map(async ([id, child]) => [id, await child.resumePoint?.(budget)] as const)),
  ]);
  if (!point || (budget && (budget.remainingBytes < 0
    || childPoints.some(([, child]) => !child)))) return null;
  const savedChildren = Object.fromEntries(childPoints.filter((point): point is readonly [string, SessionRecordResume] => Boolean(point[1])));
  return { data: { nativeChildren: 2, root: point, children: savedChildren }, fingerprint: [point.fingerprint, ...Object.entries(savedChildren).sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => `${id}:${value.fingerprint}`)].join('|') };
}

/** Follow native child records through the same lifecycle and stream projection as Codex. */
export function withSubagentSources(
  root: SessionRecordSource,
  createChild: (id: string) => SessionRecordSource,
  recreate: () => SessionRecordSource,
  options?: SessionRecordSourceOptions,
): SessionRecordSource {
  const state: ChildSourceState = {
    root, createChild, recreate, options, children: new Map(), starting: new Map(), childIds: new Set(),
    stopped: false, initializing: true, sink: null, replacement: null, childResumes: {}, held: null,
  };
  return {
    locator: root.locator,
    start: (events, resume) => startSources(state, events, resume),
    catchUp: () => catchUpSources(state),
    ...(root.awaiting ? { awaiting: () => !state.replacement && root.awaiting!() } : {}),
    ...(root.getLineage ? { getLineage: () => root.getLineage!() } : {}),
    // resume-tail: the root record decides where a fill from the tail starts; children are read whole as they appear.
    // A read from a turn inside the record also reads, whole, the children its decoder state already knows, as a read
    // from the beginning does (they were started by lines before it).
    startingAt: root.startingAt ? (position, at) => startingAtWithChildren(root, position, at) : undefined,
    stamp: root.stamp ? () => root.stamp!() : undefined,
    recordPath: root.recordPath ? () => root.recordPath!() : undefined,
    checkAt: root.checkAt ? (position) => root.checkAt!(position) : undefined,
    resumePoint: (budget) => resumeSources(state, budget),
    stop() { state.stopped = true; state.replacement?.stop(); root.stop(); stopChildren(state); },
  };
}

/** Recorded children cannot be interrupted; their own boundaries decide their outcome.
 * A child's record only updates its card: the row saying it finished comes from the line in the root record that
 * notes it (each source decodes that line), so it sits in the root turn that line is in. */
export function childState(id: string, status: 'in_progress' | 'completed' | 'failed' | 'stopped' | 'disconnected', summary?: string): NormalizedEvent {
  return {
    kind: 'subagent_update', toolCallId: id, agentId: id, subagentSessionId: id,
    ...(summary ? { summary } : {}), status, canCancel: false,
  };
}
