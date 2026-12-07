/**
 * Render-verify, state layer: a native record as the product's reader decodes it, and a record source a test feeds by
 * hand. The property tests (timeline.prop.test.ts, session-chat-ui render-verify host-pending.prop.test.ts) cut the
 * decoded stream wherever fast-check chooses and hand it to the real timeline (createSessionTimeline) through this source.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClaudeJsonlSource } from '../../src/session-record/sources/claude-jsonl';
import { createCodexJsonlSource } from '../../src/session-record/sources/codex-jsonl';
import type { RecordEntry, SessionRecordSource, SessionRecordSourceEvents } from '../../src/session-record/contract';

export const FIXTURES = fileURLToPath(new URL('../../src/session-record/__fixtures__/', import.meta.url));
export const RECORDS = fileURLToPath(new URL('../../../session-chat-ui/src/tests/render-verify/records/', import.meta.url));
const SESSION = 'f1b2c3d4-0000-4000-8000-000000000001';
const THREAD = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';

export type Harness = 'claude' | 'codex';
type ResetReason = Parameters<SessionRecordSourceEvents['onReset']>[0];
/** One step of a decoded record: entries, or a reset (a rewind or rollback makes the reader read the record again). */
export type RecordOp = RecordEntry | { reset: ResetReason };
export const isReset = (op: RecordOp): op is { reset: ResetReason } => 'reset' in op;

export type DecodedRecord = { name: string; harness: Harness; lines: string[]; ops: RecordOp[]; locator: SessionRecordSource['locator'];
  /** Reads that cannot stop here: a reset and the read of the record that follows it come in one go. */
  glued: ReadonlySet<number> };

/** Decode a record whole with the product's reader for its harness. */
export async function decodeRecord(harness: Harness, path: string, name = path): Promise<DecodedRecord> {
  const content = await readFile(path, 'utf8');
  const root = await mkdtemp(join(tmpdir(), 'render-verify-state-'));
  try {
    let source: SessionRecordSource;
    if (harness === 'claude') {
      await mkdir(join(root, '-work-repo'), { recursive: true });
      await writeFile(join(root, '-work-repo', `${SESSION}.jsonl`), content);
      source = createClaudeJsonlSource({ harness: 'claude', providerSessionId: SESSION, roots: [root] }, { readMode: 'snapshot' });
    } else {
      const day = join(root, '2026', '06', '18');
      await mkdir(day, { recursive: true });
      await writeFile(join(day, `rollout-2026-06-18T07-03-21-${THREAD}.jsonl`), content);
      source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }, { readMode: 'snapshot' });
    }
    const ops: RecordOp[] = [];
    const glued = new Set<number>();
    let afterReset = false;
    await source.start({
      onEntries: (batch) => {
        // Reading `ops.length` ops would stop between the reset and this batch, or inside it.
        if (afterReset) for (let i = 0; i < batch.length; i += 1) glued.add(ops.length + i);
        afterReset = false;
        ops.push(...batch);
      },
      onReset: (reset) => { ops.push({ reset }); afterReset = true; },
    });
    source.stop();
    return { name, harness, lines: content.split('\n').filter(Boolean), ops, locator: source.locator, glued };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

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

/** fast-check run settings: RV_SEED / RV_PATH replay one failure, RV_RUNS raises the run count (nightly). */
export function runSettings(defaultRuns: number) {
  const env = process.env;
  return {
    numRuns: env.RV_RUNS ? Number(env.RV_RUNS) : defaultRuns,
    ...(env.RV_SEED ? { seed: Number(env.RV_SEED), ...(env.RV_PATH ? { path: env.RV_PATH } : {}) } : {}),
  };
}
