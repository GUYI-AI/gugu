import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionRecordSource, createSessionTimeline, type SessionRecordLocator, type SessionTimeline } from '@gugu/session-core/session-record';
import { foldRecord } from './fold';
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

const open = async (locator: SessionRecordLocator, archive: Awaited<ReturnType<typeof foldRecord>>['archive'] = null, turns?: string) => {
  const timeline = await createSessionTimeline(createSessionRecordSource(locator), { sessionId: 'session', archive, ...(turns ? { turnStore: createTurnStore(turns) } : {}) });
  disposers.push(() => timeline.dispose());
  return timeline;
};
const shown = (timeline: SessionTimeline) => {
  const { cursor: _cursor, ...rest } = timeline.getSnapshot({ limit: 1e6 });
  return rest;
};
const userLine = (parentUuid: string) => JSON.stringify({
  type: 'user', uuid: 'f1b2c3d4-0000-4000-8000-0000000000ff', parentUuid, sessionId: SESSION_ID, isSidechain: false,
  timestamp: '2026-11-21T00:00:00.000Z', message: { role: 'user', content: 'one more' },
});

describe('fold off the main thread', () => {
  it('the archive it hands over restores the timeline a fold on the main thread gives', async () => {
    const { record, locator, checkpoint, turns } = await stage();
    const sizes: Array<number | null> = [];
    const { archive } = await foldRecord({ locator, sessionId: 'session', checkpoint, turns }, bytes => sizes.push(bytes));
    expect(sizes).toEqual([(await stat(record)).size]);
    expect(archive?.parser.transcript.committed.length).toBeGreaterThan(0);
    expect(shown(await open(locator, archive))).toEqual(shown(await open(locator)));
  });

  it('follows nothing: its readers start no poll or watch after they read', async () => {
    const { locator, checkpoint, turns } = await stage();
    const polls = vi.spyOn(globalThis, 'setInterval');
    try {
      await (await foldRecord({ locator, sessionId: 'session', checkpoint, turns })).write();
      expect(polls).not.toHaveBeenCalled();
    } finally { polls.mockRestore(); }
  });

  it('writes the archive as the checkpoint, rewrites it only after the record grew, and goes on from it', async () => {
    const { record, locator, checkpoint, turns } = await stage();
    await (await foldRecord({ locator, sessionId: 'session', checkpoint, turns })).write();
    const written = await stat(checkpoint);
    await (await foldRecord({ locator, sessionId: 'session', checkpoint, turns })).write();
    expect((await stat(checkpoint)).mtimeMs).toBe(written.mtimeMs);

    const lines = (await readFile(record, 'utf8')).trim().split('\n');
    await appendFile(record, userLine(JSON.parse(lines.at(-1)!).uuid) + '\n');
    const grown = await foldRecord({ locator, sessionId: 'session', checkpoint, turns });
    await grown.write();
    expect(JSON.parse(await readFile(checkpoint, 'utf8')).sourceBytes).toBe((await stat(record)).size);
    const restored = shown(await open(locator, grown.archive));
    expect(restored).toEqual(shown(await open(locator)));
    expect(JSON.stringify(restored)).toContain('one more');
  });

  it('replaces an unreadable checkpoint only once the new checkpoint is ready', async () => {
    const { locator, checkpoint, turns } = await stage();
    await mkdir(join(checkpoint, '..'), { recursive: true });
    await writeFile(checkpoint, '{"epoch":');
    const { archive, write } = await foldRecord({ locator, sessionId: 'session', checkpoint, turns });
    expect(await readFile(checkpoint, 'utf8')).toBe('{"epoch":');
    await write();
    expect(JSON.parse(await readFile(checkpoint, 'utf8')).epoch).toBe(archive?.epoch);
    expect(shown(await open(locator, archive))).toEqual(shown(await open(locator)));
  });

  it('removes a checkpoint an earlier version wrote, reads the record whole and writes it in this version', async () => {
    const { locator, checkpoint, turns } = await stage();
    await mkdir(join(checkpoint, '..'), { recursive: true });
    // What a build before the turn store wrote: no `stored`.
    await writeFile(checkpoint, JSON.stringify({ version: 10, sourceBytes: 10, resume: null, epoch: 'old-epoch', seq: 3, turns: [] }));
    const folded = await foldRecord({ locator, sessionId: 'session', checkpoint, turns });
    expect(shown(await open(locator, folded.archive))).toEqual(shown(await open(locator)));
    await folded.write();
    const written = JSON.parse(await readFile(checkpoint, 'utf8'));
    expect(written.version).toBe(folded.archive?.version);
    expect(written.stored.generation).toBe(folded.archive?.stored.generation);
  });

  it('migrates a v12 checkpoint once, reuses its generation and leaves the record and all segments byte-identical', async () => {
    const request = { ...await stageLong(400), sessionId: 'session' };
    const initial = await foldRecord(request);
    await initial.write();
    const old = JSON.parse(await readFile(request.checkpoint, 'utf8'));
    old.version = 12;
    delete old.stored.sources;
    await writeFile(request.checkpoint, JSON.stringify(old));
    const dir = join(request.turns, old.stored.generation);
    const segmentFiles = (await readdir(dir)).map(name => join(dir, name));
    const inputFiles = [...segmentFiles, request.record];
    const hashInputs = () => Promise.all(inputFiles.map(async path => createHash('sha256').update(await readFile(path)).digest('hex')));
    const before = await hashInputs();
    const migrated = await foldRecord(request);
    expect(migrated.archive!.stored.generation).toBe(old.stored.generation);
    expect(migrated.archive!.resume).toEqual(old.resume);
    expect(JSON.parse(await readFile(request.checkpoint, 'utf8')).version).toBe(12);
    await migrated.write();
    expect(await hashInputs()).toEqual(before);
    const saved = JSON.parse(await readFile(request.checkpoint, 'utf8'));
    expect(saved.stored.sources).toEqual(migrated.archive!.stored.sources);

    const first = (await createTurnStore(request.turns).read(old.stored.generation, 0)).turns[0]!;
    const item = first.items.find(item => item.kind === 'message')!.id;
    const again = await foldRecord(request);
    const timeline = await open(request.locator, again.archive, request.turns);
    expect((await timeline.getWindow({ source: item }))?.turns[0]?.id).toBe(first.id);
    expect(await timeline.getWindow({ source: 'no-such-message' })).toBeNull();
    const beforeWrite = await stat(request.checkpoint);
    await again.write();
    expect((await stat(request.checkpoint)).mtimeMs).toBe(beforeWrite.mtimeMs);
  });

  it('a checkpoint whose stored turns are gone is reported, rewritten by the next fold, and gone on from after that', async () => {
    const { locator, checkpoint, turns } = await stageLong(400);
    const request = { locator, sessionId: 'session', checkpoint, turns };
    // Two folds at once (an open and the index) once left this: each write kept only its own stored turns.
    const [first, second] = await Promise.all([foldRecord(request), foldRecord(request)]);
    await first.write();
    await second.write();
    const broken = JSON.parse(await readFile(checkpoint, 'utf8'));
    expect(broken.stored.count).toBeGreaterThan(0);
    expect(await readdir(turns)).not.toContain(broken.stored.generation);

    const warnings: string[] = [];
    const whole = await foldRecord(request, undefined, warning => warnings.push(warning));
    expect(warnings).toEqual([expect.stringContaining(`checkpoint not resumed, the record was read whole: version ${broken.version}, generation ${broken.stored.generation}`)]);
    expect(warnings[0]).toContain('ENOENT');
    await whole.write();
    expect(JSON.parse(await readFile(checkpoint, 'utf8')).stored.generation).toBe(whole.archive?.stored.generation);
    expect(await readdir(turns)).toEqual([whole.archive?.stored.generation]);

    const next = await foldRecord(request, undefined, warning => warnings.push(warning));
    expect(next.archive?.stored.generation).toBe(whole.archive?.stored.generation);
    expect(warnings).toHaveLength(1);
    // The latest turns are the ones a whole read shows; the older ones are in the store.
    const latest = async (timeline: SessionTimeline) => timeline.getSnapshot({ limit: 50 }).turns;
    expect(await latest(await open(locator, next.archive, turns))).toEqual(await latest(await open(locator)));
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
  const record = join(dayDir, `rollout-2026-06-18T07-00-00-${THREAD_ID}.jsonl`);
  await writeFile(record, lines.join('\n') + '\n');
  const locator: SessionRecordLocator = { harness: 'codex', providerSessionId: THREAD_ID, roots: [root] };
  return { record, locator, checkpoint: join(root, 'archive', 'session.json'), turns: join(root, 'archive', 'session.turns') };
}
