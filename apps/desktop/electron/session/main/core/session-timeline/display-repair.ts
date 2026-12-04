import { join } from 'node:path';
import type { PromptTurn } from '@gugu/session-core/acp/native-prompt';
import {
  createSessionRecordSource, createSessionTimeline, type SessionRecordSource, type SessionTimeline, type SessionTimelineDeps,
} from '@gugu/session-core/session-record';
import {
  DISPLAY_SEGMENT_BYTES, type DisplayHead, type DisplayIndex, type DisplaySegment, type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';
import { DECODER_ROOT, openDecoderWriterPins } from './display-decoder-pins';
import { withDisplayReadLease } from './display-lease';
import { openDisplayStore, sessionDisplayDirectory } from './display-store';
import { DisplaySegmentReadError } from './display-segment-disk';
import type { FoldRequest } from './fold';

type RepairDeps = Pick<SessionTimelineDeps, 'hostPrompts' | 'promptTurns' | 'hostTurnEnds'>;
export type DisplayRepairPosition = Pick<DisplaySegmentReadError, 'segment' | 'generation' | 'upgrade'>;

export async function repairSessionDisplay(
  request: FoldRequest, deps: RepairDeps, failure: DisplayRepairPosition,
): Promise<DisplayHead | null> {
  // A writer can have uncommitted dedupe entries when a late update finds a damaged row.
  // Work on a separate connection so repair rollback never discards the live writer's staged keys.
  return withDisplayReadLease(request, async () => {
    const store = await openDisplayStore(request.userData, request.sessionId, { existing: true });
    try {
      const target = store.repairTarget(failure);
      if (!target) return store.repairedFile(failure) ? await store.head() : null;
      const { segment, head } = target;
      const restore = () => replay(request, deps, segment, store.repairRows(segment));
      const turns = failure.upgrade ? await store.readLegacySegment(segment).catch(error => {
        if (!(error instanceof DisplaySegmentReadError)) throw error;
        return restore();
      }) : await restore();
      return await store.commit({
        expectedGeneration: head.generation,
        head,
        ...(failure.upgrade ? { upgradeSegment: segment.number, upgradeGeneration: segment.generation } : { repairSegment: segment.number }),
        segments: [{ number: segment.number, sealed: segment.sealed, from: segment.from, to: segment.to, turns }],
      });
    } catch (error) {
      throw new DisplaySegmentReadError(failure.segment, failure.generation, error, failure.upgrade);
    } finally { await store.close(); }
  });
}

async function replay(request: FoldRequest, deps: RepairDeps, segment: DisplaySegment, rows: readonly DisplayTurn[]): Promise<DisplayTurn[]> {
  const first = rows[0];
  const from = first?.start;
  const through = segment.to.resume;
  if (!from?.timeline || !through || request.parentLineage?.length || !hasOrderedStarts(rows)) {
    throw new Error('The display segment needs a non-contiguous or unavailable native replay recipe');
  }
  const directory = sessionDisplayDirectory(request.userData, request.sessionId);
  const pins = openDecoderWriterPins(directory, work => withDisplayReadLease(request, work));
  try { return await replayOwned(request, deps, segment, rows, from, through, directory, pins.workDirectory); }
  finally { pins.close(); }
}

async function replayOwned(request: FoldRequest, deps: RepairDeps, segment: DisplaySegment, rows: readonly DisplayTurn[],
  from: NonNullable<DisplayTurn['start']>, through: NonNullable<DisplaySegment['to']['resume']>,
  directory: string, workDirectory: string): Promise<DisplayTurn[]> {
  const first = rows[0];
  const native = createSessionRecordSource(request.locator, {
    indexFile: join(directory, DECODER_ROOT), indexWorkDir: workDirectory, fill: true,
  });
  if (!native.replayRange) throw new Error('The native record format does not support bounded display repair');
  // Allow raw tool records around the visible rows, while ruling out a replay across old revisions.
  const maxBytes = 2 * Math.max(DISPLAY_SEGMENT_BYTES, segment.logicalBytes ?? segment.bytes);
  const source: SessionRecordSource = {
    locator: request.locator,
    start: events => native.replayRange!({ from, through, maxBytes }, events),
    stop: () => native.stop(),
  };
  const wanted = new Set(rows.map(row => row.turn.id));
  const bodies = new Map<string, DisplayTurn['turn']['items']>();
  const capture = (timeline: SessionTimeline) => {
    for (const { turn } of timeline.displaySlice!().turns) {
      if (wanted.has(turn.id)) bodies.set(turn.id, turn.items);
    }
  };
  const ends = deps.hostTurnEnds?.read();
  const timeline = await createSessionTimeline(source, {
    sessionId: request.sessionId, resume: through, carried: from.timeline, turnIndexBase: first.turn.seq,
    hostTurnEnds: ends && { read: () => ends, subscribe: () => () => {} },
    answerableQuestions: request.answerableQuestions,
    display: { index: replayIndex(), applied: capture, replayNames: publishedNames(rows) },
  });
  try {
    capture(timeline);
    return rows.map(row => {
      const items = bodies.get(row.turn.id);
      if (!items) throw new Error('Native display repair did not produce an original turn');
      // Keep the original publication, projection and ordering. The store verifies the full byte digest.
      return { ...row, turn: { ...row.turn, items } };
    });
  } finally { timeline.dispose(); }
}

function publishedNames(rows: readonly DisplayTurn[]): ReadonlyMap<string, PromptTurn> {
  return new Map(rows.flatMap(({ turn, nativeTurnIds }) => turn.referenceId && nativeTurnIds
    ? nativeTurnIds.map(id => [id, { turn: turn.id, referenceId: turn.referenceId!, opened: true }] as const) : []));
}

function hasOrderedStarts(rows: readonly DisplayTurn[]): boolean {
  let previous: DisplayTurn['start'] = null;
  for (const { start } of rows) {
    if (!start || (previous && previous.file === start.file && previous.position >= start.position)) return false;
    previous = start;
  }
  return true;
}

function replayIndex(): DisplayIndex {
  const entries = new Map<string, string>();
  const name = (namespace: string, key: string) => `${namespace}\0${key}`;
  return {
    get: (namespace, key) => entries.get(name(namespace, key)),
    getMany: (namespace, keys) => {
      const found = new Map<string, string>();
      for (const key of keys) {
        const value = entries.get(name(namespace, key));
        if (value !== undefined) found.set(key, value);
      }
      return found;
    },
    set: (namespace, key, value) => { entries.set(name(namespace, key), value); },
    delete: (namespace, key) => { entries.delete(name(namespace, key)); },
    scan: () => { throw new Error('Display repair cannot scan a historical index'); },
  };
}
