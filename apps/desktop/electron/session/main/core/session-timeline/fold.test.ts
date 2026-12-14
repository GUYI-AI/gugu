import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFeedTimeline, createSessionRecordSource, createSessionTimeline, TurnFold, type FoldCheckpoint, type SessionRecordLocator, type SessionTimeline } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { openFold, readCheckpoint, type FoldRequest } from './fold';
import { createTurnStore } from './turn-store';

const FIXTURE = fileURLToPath(new URL('../../../../../../../packages/session-core/src/session-record/__fixtures__/claude-session.jsonl', import.meta.url));
const SESSION_ID = 'f1b2c3d4-0000-4000-8000-000000000001';
const disposers: Array<() => unknown> = [];
afterEach(async () => { while (disposers.length) await disposers.pop()!(); });

async function stage() {
  const root = await mkdtemp(join(tmpdir(), 'fold-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '-work-repo'));
  const record = join(root, '-work-repo', `${SESSION_ID}.jsonl`);
  await writeFile(record, await readFile(FIXTURE, 'utf8'));
  const locator: SessionRecordLocator = { harness: 'claude', providerSessionId: SESSION_ID, roots: [root] };
  return { record, locator, checkpoint: join(root, 'archive', 'session.json'), turns: join(root, 'archive', 'session.turns') };
}

/** The record folded in memory, as a reader with no fold thread reads it: what every fold must show. */
const whole = async (locator: SessionRecordLocator) => {
  const timeline = await createSessionTimeline(createSessionRecordSource(locator), { sessionId: 'session' });
  disposers.push(() => timeline.dispose());
  return timeline;
};
/** A fold as the fold thread opens it, and the timeline over it. */
const folded = async (request: FoldRequest, warn?: (warning: string) => void) => {
  const opened = await openFold(request, { live: false, ...(warn ? { warn } : {}) });
  const timeline = createFeedTimeline(opened.fold, { sessionId: 'session' });
  // Its folder is removed next: a stored-turn write still in flight would land in it as it goes.
  disposers.push(async () => { timeline.dispose(); await opened.fold.whenWritten(); });
  return { ...opened, timeline };
};
const shown = async (timeline: SessionTimeline) => {
  const { cursor: _cursor, ...rest } = (await timeline.getSnapshot({ limit: 1e6 }));
  return rest;
};
async function allPages(timeline: SessionTimeline): Promise<TranscriptTurn[]> {
  const turns: TranscriptTurn[] = [];
  for await (const page of timeline.pages()) turns.push(...page);
  return turns;
}
/** What the index reads: the checkpoint and its store, neither source opened. */
async function stored(checkpoint: FoldCheckpoint, turns: string): Promise<TranscriptTurn[]> {
  const out: TranscriptTurn[] = [];
  for await (const page of TurnFold.readStored(checkpoint, { sessionId: 'session', turnStore: createTurnStore(turns) })) out.push(...page);
  return out;
}
const userLine = (parentUuid: string) => JSON.stringify({
  type: 'user', uuid: 'f1b2c3d4-0000-4000-8000-0000000000ff', parentUuid, sessionId: SESSION_ID, isSidechain: false,
  timestamp: '2026-11-21T00:00:00.000Z', message: { role: 'user', content: 'one more' },
});

describe('fold off the main thread', () => {
  it('shows what a fold in memory shows, and its checkpoint holds the same for the index', async () => {
    const { record, locator, checkpoint, turns } = await stage();
    const sizes: Array<number | null> = [];
    const opened = await openFold({ locator, journal: null, sessionId: 'session', checkpoint, turns }, { live: false, started: bytes => sizes.push(bytes) });
    const timeline = createFeedTimeline(opened.fold, { sessionId: 'session' });
    disposers.push(async () => { timeline.dispose(); await opened.fold.whenWritten(); });
    expect(sizes).toEqual([(await stat(record)).size]);
    expect((await shown(timeline))).toEqual((await shown(await whole(locator))));
    await opened.write();
    expect(await stored((await readCheckpoint(checkpoint))!, turns)).toEqual(await allPages(await whole(locator)));
  });

  it('follows nothing: its readers start no poll or watch after they read', async () => {
    const { locator, checkpoint, turns } = await stage();
    const polls = vi.spyOn(globalThis, 'setInterval');
    try {
      await (await folded({ locator, journal: null, sessionId: 'session', checkpoint, turns })).write();
      expect(polls).not.toHaveBeenCalled();
    } finally { polls.mockRestore(); }
  });

  it('writes the checkpoint, rewrites it only after the record grew, and goes on from it', async () => {
    const { record, locator, checkpoint, turns } = await stage();
    const request = { locator, journal: null, sessionId: 'session', checkpoint, turns };
    const first = await folded(request);
    await first.write();
    const written = await stat(checkpoint);
    await (await folded(request)).write();
    expect((await stat(checkpoint)).mtimeMs).toBe(written.mtimeMs);

    const lines = (await readFile(record, 'utf8')).trim().split('\n');
    await appendFile(record, userLine(JSON.parse(lines.at(-1)!).uuid) + '\n');
    const grown = await folded(request);
    expect(grown.fold.generation).toBe(first.fold.generation);
    await grown.write();
    expect(JSON.parse(await readFile(checkpoint, 'utf8')).resume.fingerprint).toContain(`:${(await stat(record)).size}:`);
    expect((await shown(grown.timeline))).toEqual((await shown(await whole(locator))));
    expect(JSON.stringify((await shown(grown.timeline)))).toContain('one more');
  });

  it('removes a checkpoint that does not parse and reads the record whole', async () => {
    const { locator, checkpoint, turns } = await stage();
    await mkdir(join(checkpoint, '..'), { recursive: true });
    await writeFile(checkpoint, '{"epoch":');
    const { timeline } = await folded({ locator, journal: null, sessionId: 'session', checkpoint, turns });
    await expect(stat(checkpoint)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await shown(timeline))).toEqual((await shown(await whole(locator))));
  });

  it('a fold disposed while it stores turns has nothing more in flight once whenWritten settles', async () => {
    const { locator, checkpoint, turns } = await stage();
    const opened = await openFold({ locator, journal: null, sessionId: 'session', checkpoint, turns }, { live: false });
    opened.fold.dispose();
    await opened.fold.whenWritten();
    const settled = await readdir(turns, { recursive: true }).catch(() => [] as string[]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await readdir(turns, { recursive: true }).catch(() => [] as string[])).toEqual(settled);
    expect(settled.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('removes a checkpoint another version wrote, reads the record whole and writes it in this version', async () => {
    const { locator, checkpoint, turns } = await stage();
    await mkdir(join(checkpoint, '..'), { recursive: true });
    // What a build before the turns left as they settled wrote (version 13: whole segments only, no parked turns).
    await writeFile(checkpoint, JSON.stringify({ version: 13, resume: null, journalResume: null, epoch: 'old-epoch', stored: { generation: 'g', count: 0, records: 0, ends: [] } }));
    const opened = await folded({ locator, journal: null, sessionId: 'session', checkpoint, turns });
    expect((await shown(opened.timeline))).toEqual((await shown(await whole(locator))));
    await opened.write();
    const written = JSON.parse(await readFile(checkpoint, 'utf8'));
    expect(written.version).toBe(14);
    expect(written.stored.generation).toBe(opened.fold.generation);
  });

  it('a checkpoint whose stored turns are gone is reported, rewritten by the next fold, and gone on from after that', async () => {
    const { locator, checkpoint, turns } = await stageLong(400);
    const request = { locator, journal: null, sessionId: 'session', checkpoint, turns };
    await (await folded(request)).write();
    const broken = JSON.parse(await readFile(checkpoint, 'utf8'));
    expect(broken.stored.count).toBeGreaterThan(0);
    await rm(join(turns, broken.stored.generation), { recursive: true });

    const warnings: string[] = [];
    const again = await folded(request, warning => warnings.push(warning));
    expect(warnings).toEqual([expect.stringContaining(`checkpoint not resumed, the record was read whole: generation ${broken.stored.generation}`)]);
    expect(warnings[0]).toContain('ENOENT');
    await again.write();
    expect(JSON.parse(await readFile(checkpoint, 'utf8')).stored.generation).toBe(again.fold.generation);
    expect(await readdir(turns)).toEqual([again.fold.generation]);

    const next = await folded(request, warning => warnings.push(warning));
    expect(next.fold.generation).toBe(again.fold.generation);
    expect(warnings).toHaveLength(1);
    expect(await allPages(next.timeline)).toEqual(await allPages(await whole(locator)));
  });
});

const THREAD_ID = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
/** A Codex rollout of `count` turns, each a prompt, a command and a reply: long enough that settled turns are stored. */
async function stageLong(count: number) {
  const root = await mkdtemp(join(tmpdir(), 'fold-long-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const dayDir = join(root, '2026', '06', '18');
  await mkdir(dayDir, { recursive: true });
  const start = Date.UTC(2026, 5, 18, 7, 0, 0);
  const lines: string[] = [];
  for (let turn = 0; turn < count; turn += 1) {
    const line = (second: number, type: string, payload: object) =>
      JSON.stringify({ type, timestamp: new Date(start + turn * 60_000 + second * 1000).toISOString(), payload });
    lines.push(
      line(0, 'event_msg', { type: 'task_started' }),
      line(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `question ${turn}` }] }),
      line(4, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${turn}` }] }),
      line(5, 'event_msg', { type: 'task_complete' }),
    );
  }
  await writeFile(join(dayDir, `rollout-2026-06-18T07-00-00-${THREAD_ID}.jsonl`), lines.join('\n') + '\n');
  const locator: SessionRecordLocator = { harness: 'codex', providerSessionId: THREAD_ID, roots: [root] };
  return { locator, checkpoint: join(root, 'archive', 'session.json'), turns: join(root, 'archive', 'session.turns') };
}
