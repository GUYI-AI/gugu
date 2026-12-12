/**
 * Render-verify: a record source a test feeds by hand, and timeline options pinned so two reads give the same ids. No node
 * imports: the browser layer drives the real timeline with it too.
 */
import type { RecordEntry, SessionRecordSource, SessionRecordSourceEvents } from '../../src/session-record/contract';
import { isReset, type Harness, type RecordOp } from './record-op';

/** A record source fed by hand: `push(ops)` is one tail read that found these ops. */
export function handFedSource(locator: SessionRecordSource['locator'], initial: readonly RecordOp[] = []) {
  let events: SessionRecordSourceEvents | null = null;
  const push = (ops: readonly RecordOp[]) => {
    let run: RecordEntry[] = [];
    const flush = () => { if (run.length) events!.onEntries(run); run = []; };
    for (const op of ops) {
      if (isReset(op)) { flush(); events!.onReset(op.reset); } else run.push(op);
    }
    flush();
  };
  const source: SessionRecordSource = {
    locator,
    async start(e) { events = e; push(initial); },
    async catchUp() {},
    stop() { events = null; },
  };
  return { source, push };
}

/** Timeline options pinned so two reads of one record give the same ids and epochs. */
export const timelineOptions = (harness: Harness) =>
  ({ sessionId: `rv-${harness}`, now: () => Date.parse('2026-12-05T00:00:00Z'), newEpoch: () => 'rv' });

