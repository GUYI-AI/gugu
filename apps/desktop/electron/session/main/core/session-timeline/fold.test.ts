import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFeedTimeline, createSessionRecordSource, createSessionTimeline, FOLD_CHECKPOINT_VERSION, TurnFold, type FoldCheckpoint, type SessionRecordLocator, type SessionTimeline } from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { openFold, readCheckpoint, type FoldRequest } from './fold';
import { TIMELINE_SEGMENT_TURNS } from '@gugu/session-core/session-record/contract';
import * as turnStore from './turn-store';
const { createTurnStore } = turnStore;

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

/** The record folded in memory, as a reader with no fold process reads it: what every fold must show. */
const whole = async (locator: SessionRecordLocator) => {
  const timeline = await createSessionTimeline(createSessionRecordSource(locator), { sessionId: 'session' });
  disposers.push(() => timeline.dispose());
  return timeline;
};
/** A fold as the fold process opens it, and the timeline over it. */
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
  const { generation, count } = checkpoint.stored;
  const kept = count > 0 ? (await createTurnStore(turns).read(generation, 0, count)).map((one) => one.turn) : [];
  return [...kept, ...TurnFold.checkpointTail(checkpoint, { sessionId: 'session' })];
}
const userLine = (parentUuid: string) => JSON.stringify({
  type: 'user', uuid: 'f1b2c3d4-0000-4000-8000-0000000000ff', parentUuid, sessionId: SESSION_ID, isSidechain: false,
  timestamp: '2026-11-21T00:00:00.000Z', message: { role: 'user', content: 'one more' },
});

/** Delay the actual first store call, before it makes the directory. Never manufacture a file or a write error. */
function holdFirstWrite() {
  const started = Promise.withResolvers<readonly [string, number]>();
  const release = Promise.withResolvers<void>();
  const calls: number[] = [];
  const spy = vi.spyOn(turnStore, 'createTurnStore').mockImplementation((dir) => {
    const store = createTurnStore(dir);
    return { ...store, async append(generation, index, segment) {
      calls.push(index);
      if (calls.length === 1) {
        started.resolve([generation, index]);
        await release.promise;
      }
      return store.append(generation, index, segment);
    } };
  });
  // On a failed assertion release the IO before the fixture's directory cleanup.
  disposers.push(() => { release.resolve(); spy.mockRestore(); });
  return { started: started.promise, release: release.resolve, calls };
}

/** A long, fully settled record; multiple segments are queued even if the first write cannot finish. */
function longClaudeRecord() {
  const lines: string[] = [];
  let parentUuid: string | null = null;
  for (let index = 0; index < 4 * TIMELINE_SEGMENT_TURNS; index++) {
    const timestamp = new Date(Date.UTC(2026, 10, 21) + index * 1000).toISOString();
    for (const role of ['user', 'assistant']) {
      const uuid = `00000000-0000-4000-8000-${(index * 2 + (role === 'assistant' ? 2 : 1)).toString(16).padStart(12, '0')}`;
      const message = role === 'user' ? { role, content: `prompt ${index}` } : {
        id: `response-${index}`, role, stop_reason: 'end_turn', content: [{ type: 'text', text: `answer ${index}` }]
      };
      lines.push(JSON.stringify({ type: role, uuid, parentUuid, sessionId: SESSION_ID, isSidechain: false, timestamp, message }));
      parentUuid = uuid;
    }
  }
  return lines.join('\n') + '\n';
}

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
    const { timeline, fold } = await folded({ locator, journal: null, sessionId: 'session', checkpoint, turns });
    await expect(stat(checkpoint)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await shown(timeline))).toEqual((await shown(await whole(locator))));
    // The snapshot can read a pending segment from memory. Drain it before teardown removes the fixture directory.
    await fold.checkpoint();
  });

  it('drains an in-flight write after disposal before removing the directory', async () => {
    const { locator, checkpoint, turns } = await stage();
    const barrier = holdFirstWrite();
    const opened = await openFold({ locator, journal: null, sessionId: 'session', checkpoint, turns }, { live: false });
    try {
      const [generation, index] = await barrier.started;
      expect(barrier.calls).toEqual([index]);
      await expect(stat(turns)).rejects.toMatchObject({ code: 'ENOENT' });
      opened.fold.dispose();
      let settled = false;
      const drained = opened.fold.whenWritten().then(() => { settled = true; });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      barrier.release();
      await drained;
      expect((await stat(join(turns, generation, `${index}.jsonl`))).isFile()).toBe(true);
      await rm(turns, { recursive: true });
      await expect(stat(turns)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      opened.fold.dispose();
      barrier.release();
      await opened.fold.whenWritten();
    }
  });

  it('does not call the store for a segment still queued behind an in-flight write at disposal', async () => {
    const { record, locator, checkpoint, turns } = await stage();
    await writeFile(record, longClaudeRecord());
    const barrier = holdFirstWrite();
    const opened = await openFold({ locator, journal: null, sessionId: 'session', checkpoint, turns }, { live: false });
    try {
      const [generation, index] = await barrier.started;
      expect(opened.fold.storedCount).toBeGreaterThan(TIMELINE_SEGMENT_TURNS);
      expect(barrier.calls).toEqual([index]);
      opened.fold.dispose();
      barrier.release();
      await opened.fold.whenWritten();
      expect(barrier.calls).toEqual([index]);
      expect((await stat(join(turns, generation, `${index}.jsonl`))).isFile()).toBe(true);
      await expect(stat(join(turns, generation, `${index + 1}.jsonl`))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      opened.fold.dispose();
      barrier.release();
      await opened.fold.whenWritten();
    }
  });

  it('removes a checkpoint another version wrote, says so, reads the record whole and writes it in this version', async () => {
    const { locator, checkpoint, turns } = await stage();
    await mkdir(join(checkpoint, '..'), { recursive: true });
    // What a build before the turns left as they settled wrote (version 13: whole segments only, no parked turns).
    await writeFile(checkpoint, JSON.stringify({ version: 13, resume: null, journalResume: null, epoch: 'old-epoch', stored: { generation: 'g', count: 0, records: 0, ends: [] } }));
    const warnings: string[] = [];
    const opened = await folded({ locator, journal: null, sessionId: 'session', checkpoint, turns }, (warning) => warnings.push(warning));
    // After an upgrade every session folds from the start once: never silently.
    // …and says when that read is done, how long it took and how much it read.
    expect(warnings).toEqual([`checkpoint not resumed, written by version 13 (this build reads ${FOLD_CHECKPOINT_VERSION}): reading from the start`,
      expect.stringMatching(/^read from the start in \d+ ms: \d+ characters of the record and journal, record file \d+ bytes$/)]);
    expect((await shown(opened.timeline))).toEqual((await shown(await whole(locator))));
    await opened.write();
    const written = JSON.parse(await readFile(checkpoint, 'utf8'));
    expect(written.version).toBe(FOLD_CHECKPOINT_VERSION);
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
    expect(warnings).toEqual([expect.stringContaining(`checkpoint not resumed, the record was read whole: generation ${broken.stored.generation}`),
      expect.stringMatching(/^read from the start in \d+ ms: \d+ characters of the record and journal, record file \d+ bytes$/)]);
    expect(warnings[0]).toContain('are gone');
    await again.write();
    expect(JSON.parse(await readFile(checkpoint, 'utf8')).stored.generation).toBe(again.fold.generation);
    expect(await readdir(turns)).toEqual([again.fold.generation]);

    const next = await folded(request, warning => warnings.push(warning));
    expect(next.fold.generation).toBe(again.fold.generation);
    // Gone on from: nothing more said than the read from the start before it.
    expect(warnings).toHaveLength(2);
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

it.each(['shorter', 'missing'])('drops even a single checkpointed tail and warns on a %s journal', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'journal-tail-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'S.jsonl');
  const request: FoldRequest = { sessionId: 'S', journalPrimary: true, locator: null, checkpoint: join(root, 'checkpoint.json'),
    turns: join(root, 'turns'), journal: { harness: 'gugu', providerSessionId: 'S', roots: [root] } };
  const turn = { id: 'a', seq: 0, initiator: 'agent', startedAt: 1, endedAt: 2, outcome: { kind: 'done' },
    items: [{ kind: 'message', id: 'm', seq: 0, role: 'assistant', text: 'old' }] };
  await writeFile(file, JSON.stringify({ id: 'a', at: 1, turn }) + '\n');
  const first = await folded(request);
  await first.write();
  first.timeline.dispose();
  expect((await readCheckpoint(request.checkpoint))!.stored.count).toBe(0);
  if (mode === 'missing') await rm(file);
  else await writeFile(file, '');
  const warnings: string[] = [];
  const second = await folded(request, message => warnings.push(message));
  expect(await allPages(second.timeline)).toEqual([]);
  expect(second.fold.generation).not.toBe(first.fold.generation);
  await second.write();
  second.timeline.dispose();
  const third = await folded(request, message => warnings.push(message));
  expect(third.fold.generation).toBe(second.fold.generation);
  expect(await allPages(third.timeline)).toEqual([]);
  // A journal alone: no record file to name.
  expect(warnings).toEqual([expect.stringContaining('checkpoint not resumed'),
    expect.stringMatching(/^read from the start in \d+ ms: \d+ characters of the record and journal, record file null bytes$/)]);
});
