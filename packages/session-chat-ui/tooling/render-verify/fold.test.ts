/**
 * Render-verify, stage 1 (node): fold native records through the product timeline (createSessionTimeline) into the
 * snapshots the session page would receive, one per record prefix, and write them for the browser stage
 * (src/tests/render-verify/render-verify.contract.test.tsx) to replay frame by frame.
 *
 * Inputs: every Claude / Codex fixture under session-core's __fixtures__ (blind run) and the hand-cut records in
 * src/tests/render-verify/records/ (one per reported defect). Output: src/tests/render-verify/.folded/<name>.json.
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { createSessionTimeline } from '../../../session-core/src/session-record/timeline';
import { createClaudeJsonlSource } from '../../../session-core/src/session-record/sources/claude-jsonl';
import { createCodexJsonlSource } from '../../../session-core/src/session-record/sources/codex-jsonl';
import type { SessionRecordSource } from '../../../session-core/src/session-record/contract';

const FIXTURES = fileURLToPath(new URL('../../../session-core/src/session-record/__fixtures__/', import.meta.url));
const RECORDS = fileURLToPath(new URL('../../src/tests/render-verify/records/', import.meta.url));
const OUT = fileURLToPath(new URL('../../src/tests/render-verify/.folded/', import.meta.url));
const SESSION = 'f1b2c3d4-0000-4000-8000-000000000001';
const THREAD = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
/** At most this many prefixes per record: long fixtures are sampled evenly, the last prefix always kept. */
const MAX_STEPS = 24;

type Harness = 'claude' | 'codex';

async function stageAndFold(harness: Harness, lines: string[]): Promise<unknown[]> {
  const root = await mkdtemp(join(tmpdir(), `render-verify-${harness}-`));
  try {
    let source: SessionRecordSource;
    if (harness === 'claude') {
      await mkdir(join(root, '-work-repo'), { recursive: true });
      await writeFile(join(root, '-work-repo', `${SESSION}.jsonl`), lines.join('\n') + '\n');
      source = createClaudeJsonlSource({ harness: 'claude', providerSessionId: SESSION, roots: [root] }, { readMode: 'snapshot' });
    } else {
      const day = join(root, '2026', '06', '18');
      await mkdir(day, { recursive: true });
      await writeFile(join(day, `rollout-2026-06-18T07-03-21-${THREAD}.jsonl`), lines.join('\n') + '\n');
      source = createCodexJsonlSource({ harness: 'codex', providerSessionId: THREAD, roots: [root] }, { readMode: 'snapshot' });
    }
    const timeline = await createSessionTimeline(source, { sessionId: `rv-${harness}`, now: () => Date.parse('2026-12-05T00:00:00Z') });
    try { return [...timeline.getSnapshot({ limit: 200 }).turns]; } finally { timeline.dispose(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function prefixes(count: number): number[] {
  if (count <= MAX_STEPS) return Array.from({ length: count }, (_, i) => i + 1);
  const picked = new Set<number>();
  for (let i = 1; i <= MAX_STEPS; i += 1) picked.add(Math.max(1, Math.round((i * count) / MAX_STEPS)));
  return [...picked].sort((a, b) => a - b);
}

async function inputs(): Promise<{ name: string; harness: Harness; file: string }[]> {
  const out: { name: string; harness: Harness; file: string }[] = [];
  for (const file of await readdir(FIXTURES)) {
    if (!file.endsWith('.jsonl')) continue;
    const harness: Harness | null = file.startsWith('claude-') ? 'claude' : file.startsWith('codex-') ? 'codex' : null;
    if (harness) out.push({ name: `fixture-${basename(file, '.jsonl')}`, harness, file: join(FIXTURES, file) });
  }
  for (const file of await readdir(RECORDS).catch(() => [] as string[])) {
    const match = /^(claude|codex)-(.+)\.jsonl$/.exec(file);
    if (match) out.push({ name: `record-${match[2]}`, harness: match[1] as Harness, file: join(RECORDS, file) });
  }
  return out;
}

it('folds every record into per-prefix timeline snapshots', { timeout: 600_000 }, async () => {
  await mkdir(OUT, { recursive: true });
  for (const input of await inputs()) {
    const lines = (await readFile(input.file, 'utf8')).split('\n').filter((line) => line.trim());
    const steps: { lines: number; turns: unknown[] }[] = [];
    let error: string | null = null;
    for (const count of prefixes(lines.length)) {
      try {
        steps.push({ lines: count, turns: await stageAndFold(input.harness, lines.slice(0, count)) });
      } catch (caught) {
        error = `prefix ${count}: ${caught instanceof Error ? caught.message : String(caught)}`;
        break;
      }
    }
    await writeFile(join(OUT, `${input.name}.json`), JSON.stringify({ name: input.name, harness: input.harness, steps, error }));
  }
});
