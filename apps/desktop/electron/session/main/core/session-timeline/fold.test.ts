import { createHash } from 'node:crypto';
import { appendFile, link, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFeedTimeline, createSessionRecordSource, createSessionTimeline, TurnFold, type FoldCheckpoint, type SessionRecordLocator, type SessionTimeline } from '@gugu/session-core/session-record';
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

/** Delay the actual first store call, before it makes the directory. Never manufacture a file or a write error. */
function holdFirstWrite() {
  const started = Promise.withResolvers<readonly [string, number]>();
  const release = Promise.withResolvers<void>();
  const calls: number[] = [];
  const spy = vi.spyOn(turnStore, 'createTurnStore').mockImplementation((dir) => {
    const store = createTurnStore(dir);
    return { ...store, async write(generation, index, segment) {
      calls.push(index);
      if (calls.length === 1) {
        started.resolve([generation, index]);
        await release.promise;
      }
      return store.write(generation, index, segment);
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
      expect((await stat(join(turns, generation, `${index}.json`))).isFile()).toBe(true);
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
      expect((await stat(join(turns, generation, `${index}.json`))).isFile()).toBe(true);
      await expect(stat(join(turns, generation, `${index + 1}.json`))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      opened.fold.dispose();
      barrier.release();
      await opened.fold.whenWritten();
    }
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

describe('journal checkpoint identity', () => {
  function rows(count: number, text: string, from = 0) {
    return Array.from({ length: count }, (_, i) => {
      const id = 'n' + (from + i), at = 1000 + (from + i) * 5000;
      return JSON.stringify({ id, at, turn: { id, seq: 0, initiator: 'agent', startedAt: at, endedAt: at + 1,
        outcome: { kind: 'done' }, items: [{ kind: 'message', id: id + '-answer', seq: 0, role: 'assistant', text: text + '-' + (from + i) }] } });
    }).join('\n') + '\n';
  }

  async function setup(count: number) {
    const root = await mkdtemp(join(tmpdir(), 'journal-identity-'));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const checkpoint = join(root, 'checkpoint.json'), turns = join(root, 'turns');
    const file = join(root, 'S.jsonl');
    const request: FoldRequest = { sessionId: 'S', journalPrimary: true, locator: null, checkpoint, turns,
      journal: { harness: 'gugu', providerSessionId: 'S', roots: [root] } };
    const old = rows(count, 'old');
    await writeFile(file, old);
    const { ino, size, mtimeMs } = await stat(file);
    const warnings: string[] = [];
    const read = async (beforeSave?: () => Promise<void>) => {
      const { timeline, write } = await folded(request, message => warnings.push(message));
      const turns = await allPages(timeline);
      await beforeSave?.();
      await write();
      timeline.dispose();
      return { checkpoint: await readCheckpoint(checkpoint), turns };
    };
    async function replace(mode: string) {
      const next = rows(count, 'new');
      if (mode === 'in place') await writeFile(file, next);
      else {
        // Keep a second link so the final rename deterministically gives the path its old inode on every filesystem.
        await link(file, file + '.again');
        await writeFile(file + '.tmp', next);
        await rename(file + '.tmp', file);
        await writeFile(file + '.again', next);
        await rename(file + '.again', file);
      }
      expect((await stat(file)).ino).toEqual(ino);
    }
    return { root, file, old, warnings, replace, read, request, tail: { ino, size, mtimeMs, lineOffset: size } };
  }

  it.each(['in place', 'by two renames'])('rebuilds a v1 prefix replaced %s even with the same inode and an appended line', async mode => {
    const { root, file, warnings, replace, read, request, tail } = await setup(141);
    const initial = (await read()).checkpoint!;
    const original = join(root, 'before', 'S.jsonl');
    request.journal!.legacyJournal = { original, backup: join(root, 'legacy', 'S.jsonl') };
    await writeFile(request.checkpoint, JSON.stringify({ ...initial, journalResume: {
      data: { version: 1, path: original, tail }, fingerprint: 'v1',
    } }));
    await replace(mode);
    await appendFile(file, rows(1, 'appended', 141));
    const result = await read();
    expect(result.turns).toHaveLength(142);
    expect(result.turns[0]!.items[0]).toMatchObject({ text: 'new-0' });
    expect(result.turns.at(-1)!.items[0]).toMatchObject({ text: 'appended-141' });
    expect(result.checkpoint!.stored.generation).not.toBe(initial.stored.generation);
    expect(warnings).toHaveLength(1);
  });

  it.each(['in place', 'by two renames'])('never signs already decoded turns with bytes replaced %s before the first write', async mode => {
    const { read, replace, old } = await setup(141);
    const before = await read(() => replace(mode));
    expect(before.turns[0]!.items[0]).toMatchObject({ text: 'old-0' });
    expect(before.checkpoint!.journalResume?.fingerprint).toBe(createHash('sha256').update(old).digest('hex'));
    for (let pass = 0; pass < 2; pass++) {
      expect((await read()).turns[0]!.items[0]).toMatchObject({ text: 'new-0' });
    }
  });

  it('changes generation and warns once when only the tail was checkpointed', async () => {
    const { read, replace, warnings } = await setup(1);
    const first = (await read()).checkpoint!;
    expect(first.stored.count).toBe(0);
    await replace('in place');
    const second = await read();
    expect(second.turns[0]!.items[0]).toMatchObject({ text: 'new-0' });
    expect(second.checkpoint!.stored.generation).not.toBe(first.stored.generation);
    expect((await read()).checkpoint!.stored.generation).toBe(second.checkpoint!.stored.generation);
    expect(warnings).toEqual([expect.stringContaining('checkpoint not resumed')]);
  });
});
