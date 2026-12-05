import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import type { RecordEntry, SessionRecordResume, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { deliverInSlices, readSlices, type SessionRecordSourceOptions } from './shared';

type NativeChildResume = { nativeChildren?: number; root?: SessionRecordResume;
  children?: Record<string, SessionRecordResume>; known?: string[] };
type ChildBuffer = { entries: RecordEntry[]; delivered: number };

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
  const children = new Map<string, SessionRecordSource>();
  const starting = new Map<string, Promise<void>>();
  const childIds = new Set<string>();
  let stopped = false;
  let initializing = true;
  let sink: SessionRecordSourceEvents | null = null;
  let replacement: SessionRecordSource | null = null;
  let childResumes: Partial<Record<string, SessionRecordResume>> = {};
  let held: Map<string, ChildBuffer> | null = null;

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

  /**
   * Reads one child's record and follows it. A child record that cannot be read is that child's state, never the
   * session's: its card says disconnected and the rest of the session opens. A later root line or catch-up reads it again.
   */
  function ensureChild(id: string): Promise<void> {
    if (stopped || children.has(id)) return Promise.resolve();
    const pending = starting.get(id);
    if (pending) return pending;
    const source = createChild(id);
    children.set(id, source);
    const read = source.start({
      onError: error => sink?.onError?.(error),
      onEntries(entries) {
        const mapped = entries.flatMap(entry => projectChildEntry(id, entry));
        if (stopped || children.get(id) !== source) return;
        const waiting = held?.get(id);
        if (waiting) waiting.entries.push(...mapped);
        else sink?.onEntries(mapped);
      },
      onReset: (reason) => {
        void restartChildSources(reason).catch((error: unknown) => options?.warn?.('Native child record restart failed', { error: String(error) }));
      },
    }, childResumes[id]).catch((error: unknown) => {
      if (children.get(id) === source) children.delete(id);
      options?.warn?.('Native child record read failed', { childId: id, error: String(error) });
      if (!stopped) sink?.onEntries([{ key: `native-child-error:${id}`, event: childState(id, 'disconnected', String(error)) }]);
    }).finally(() => starting.delete(id));
    starting.set(id, read);
    return read;
  }

  async function flushInitialChildren(waiting: Map<string, ChildBuffer>): Promise<void> {
    // Flush in root launch order, holding each child's live entries behind its history.
    const pause = readSlices();
    for (const buffer of waiting.values()) {
      await deliverInSlices(buffer.entries, (slice) => {
        buffer.delivered += slice.length;
        sink?.onEntries(slice);
      }, () => stopped, pause);
    }
    // A child can receive new entries after its slice finished. Flush those buffers before live delivery resumes.
    held = null;
    for (const { entries, delivered } of waiting.values()) {
      const rest = entries.slice(delivered);
      if (rest.length && !stopped) sink?.onEntries(rest);
    }
  }

  return {
    locator: root.locator,
    async start(events, resume) {
      sink = events;
      const saved = resume?.data as NativeChildResume | undefined;
      const stored = saved?.nativeChildren === 2 ? saved : undefined;
      childResumes = stored?.children ?? {};
      for (const id of [...Object.keys(childResumes), ...(stored?.known ?? [])]) childIds.add(id);
      await root.start({ ...events,
        onReset(reason) {
          stopChildren();
          childIds.clear();
          childResumes = {};
          events.onReset(reason);
        },
        onEntries(entries) {
          events.onEntries(entries);
          // Deliver the launch before its child records so the reducer can resolve their owner.
          for (const entry of entries) {
            if (entry.event?.kind === 'subagent' && entry.event.subagentSessionId) childIds.add(entry.event.subagentSessionId);
          }
          if (!initializing) for (const id of childIds) void ensureChild(id);
        },
      }, stored ? stored.root : resume);
      initializing = false;
      held = new Map(Array.from(childIds, id => [id, { entries: [], delivered: 0 }]));
      try {
        await Promise.all(Array.from(held.keys(), ensureChild));
        await Promise.all(starting.values());
      } finally {
        await flushInitialChildren(held);
      }
    },
    async catchUp() {
      if (replacement) return replacement.catchUp?.();
      await root.catchUp?.();
      // A child's file can appear later without another root entry.
      if (!initializing) await Promise.all([...childIds].map(ensureChild));
      await Promise.all(starting.values());
      await Promise.all([...children.values()].map((child) => child.catchUp?.()));
    },
    ...(root.awaiting ? { awaiting: () => !replacement && root.awaiting!() } : {}),
    ...(root.getLineage ? { getLineage: () => root.getLineage!() } : {}),
    // Resume the root at its cursor and read each known child from the beginning.
    startingAt: root.startingAt ? async (position, at) => {
      const from = await root.startingAt!(position, at);
      return from && { data: { nativeChildren: 2, root: from, children: {}, known: at === undefined ? [] : root.childIdsAt?.(at) ?? [] }, fingerprint: from.fingerprint };
    } : undefined,
    stamp: root.stamp ? () => root.stamp!() : undefined,
    recordPath: root.recordPath ? () => root.recordPath!() : undefined,
    checkAt: root.checkAt ? (position) => root.checkAt!(position) : undefined,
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

/** Child records update the card. The root record places the completion row in its own turn. */
export function childState(id: string, status: 'in_progress' | 'completed' | 'failed' | 'stopped' | 'disconnected', summary?: string): NormalizedEvent {
  return {
    kind: 'subagent_update', toolCallId: id, agentId: id, subagentSessionId: id,
    ...(summary ? { summary } : {}), status, canCancel: false,
  };
}
