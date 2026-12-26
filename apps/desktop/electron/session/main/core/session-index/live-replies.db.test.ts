import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { createFeedTimeline } from '@gugu/session-core/session-record';
import { openFixture } from '@tooling/utils/db';
import { build } from 'esbuild';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { matchSessionTurns } from '../search/session-turn-matches';
import { openFold } from '../session-timeline/fold';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';
import { ensureJournal, journalCommittedTurn, journalLocator } from '../sessions/session-journal';
import { followSessionIndex, prepareSessionIndex, stopSessionIndex } from './session-index';
import { sessionIndexPath } from './store';

setAccountDirectoryLock(() => true, () => {});
vi.stubEnv('GUGU_DEVICE_KIND', 'server');

let root: string;
let workers: number;
let fixture: Awaited<ReturnType<typeof openFixture>>;
vi.mock('electron', () => ({ app: { getPath: () => root } }));
vi.mock('@main/db/client', () => ({ get sqlite() { return fixture.sqlite; } }));
vi.mock('@main/db/path', async original => ({
  ...await original<typeof import('@main/db/path')>(), resolveDatabasePath: () => fixture.sqlite.name,
}));
vi.mock('../sessions/session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));
vi.mock('@main/db/session-data-dir', async original => ({
  ...await original<typeof import('@main/db/session-data-dir')>(), sessionDataDir: () => root,
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@main/worker-manifest', async () => {
  const { Worker } = await import('node:worker_threads');
  return { startDesktopWorker: (_id: string, options: object) => { workers++; return new Worker(join(root, 'index.cjs'), options); } };
});

const at = (second: number) => Date.UTC(2026, 0, 1, 0, 0, second);
const answer = (n: number) => 'A long answer '.repeat(300) + 'marker' + n;
function turn(n: number): TranscriptTurn {
  return {
    id: 's:source:' + n, referenceId: 'source:' + n, seq: n, initiator: 'user', trigger: { kind: 'owner' },
    startedAt: at(10 * n), endedAt: at(10 * n + 8), outcome: { kind: 'done' },
    items: [
      { kind: 'message', id: 'c' + n, seq: 0, role: 'user', text: 'q' + n, _meta: { guguClientMessageId: 'c' + n } },
      { kind: 'message', id: 's:source:' + n + ':message:msg_' + n, seq: 1, role: 'assistant', text: answer(n) },
    ],
  };
}
const active = (n: number) => ({ ...turn(n), endedAt: undefined, outcome: undefined });
const hits = (n: number) => matchSessionTurns(fixture.sqlite, 'marker' + n, 30, 0, 'history_search');

beforeEach(async () => {
  workers = 0;
  root = await mkdtemp(join(tmpdir(), 'unfollow-index-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await build({
    entryPoints: [fileURLToPath(new URL('./worker.ts', import.meta.url))],
    platform: 'node', format: 'cjs', bundle: true, outfile: join(root, 'index.cjs'), logLevel: 'silent',
    external: ['better-sqlite3'], banner: { js: `require = require('node:module').createRequire(${JSON.stringify(createRequire(import.meta.url).resolve('better-sqlite3'))});` },
  });
  fixture = await openFixture('empty');
  const indexPath = sessionIndexPath(fixture.sqlite.name);
  onTestFinished(async () => { fixture.close(); await rm(indexPath, { force: true }); });
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime) VALUES ('s', 'p', 'codex', 'acp');`);

  await prepareSessionIndex();
  onTestFinished(stopSessionIndex);
  fixture.sqlite.prepare('ATTACH DATABASE ? AS history_search').run(indexPath);
});

async function recording() {
  const thread = randomUUID();
  const day = join(root, '2026', '01', '01');
  const path = join(day, `rollout-2026-01-01T00-00-00-${thread}.jsonl`);
  const line = (offset: number, type: string, payload: object) => JSON.stringify({ timestamp: new Date(at(offset)).toISOString(), type, payload }) + '\n';
  await mkdir(day, { recursive: true });
  await writeFile(path, line(0, 'session_meta', { id: thread }));
  await ensureJournal('s');
  const start = (n: number) => appendFile(path, line(10 * n, 'event_msg', { type: 'task_started', turn_id: 't' + n }) +
    line(10 * n, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'q' + n }] }));
  const finish = (n: number) => appendFile(path, line(10 * n + 6, 'response_item', {
    type: 'message', id: 'msg_' + n, role: 'assistant', content: [{ type: 'output_text', text: answer(n) }],
  }) + line(10 * n + 7, 'event_msg', { type: 'task_complete', turn_id: 't' + n }));
  const commit = (n: number) => journalCommittedTurn({
    sessionId: 's', providerId: 'codex', providerSessionId: thread, transcriptPath: path, source: 'live', turn: turn(n),
  });
  const write = async (n: number) => { await start(n); await finish(n); await commit(n); };
  await write(1);
  const plain = () => ({ locator: null, place: { harness: 'codex' as const, roots: [root] }, journal: journalLocator('s') });
  const paths = { checkpoint: join(root, 'archive', 'checkpoint.json'), turns: join(root, 'archive', 'turns') };
  const open = () => openFold({ ...plain(), ...paths, sessionId: 's', journalPrimary: true }, { live: false });
  return { write, plain, open, paths };
}

it.each(['failed', 'pending'])('indexes a live reply independently of a %s snapshot and never refolds on close', async mode => {
  const r = await recording();
  const { fold } = await r.open();
  const timeline = createFeedTimeline(fold, { sessionId: 's' });
  onTestFinished(() => timeline.dispose());
  const release = Promise.withResolvers<void>();
  const read = vi.fn(async () => {
    if (mode === 'failed') throw new Error('unavailable snapshot');
    await release.promise;
    return { ...r.plain(), folded: r.paths };
  });
  const close = followSessionIndex('s', timeline, { plain: r.plain, folded: read });
  try {
    timeline.syncActiveTurn(active(2));
    await vi.waitFor(() => expect(hits(2)).toHaveLength(1), { timeout: 5000 });
    timeline.syncSettledTurn(turn(2));
    timeline.syncActiveTurn(null);
    await vi.waitFor(() => {
      const result = fixture.sqlite.prepare('SELECT outcome_kind FROM history_search.session_index_turns WHERE turn_id = ?').get(turn(2).id);
      expect(result).toMatchObject({ outcome_kind: 'done' });
    }, { timeout: 5000 });
    expect(hits(2)).toHaveLength(1);
    close();
    await stopSessionIndex();
  } finally {
    release.resolve();
  }
  expect(read).toHaveBeenCalledTimes(1);
  await Promise.allSettled(read.mock.results.map(result => result.value));
  expect(workers).toBe(1);
});

it('keeps a middle reply through an outcome-only change and a late journal line for a stored record', async () => {
  const r = await recording();
  const opened = await r.open();
  const timeline = createFeedTimeline(opened.fold, { sessionId: 's' });
  onTestFinished(() => timeline.dispose());
  // As in the fold process, a live timeline and the index share one writer for this checkpoint.
  const off = followSessionIndex('s', timeline, { plain: r.plain, folded: async () => {
    expect(await opened.write()).toBeNull();
    return { ...r.plain(), folded: r.paths };
  } });
  await vi.waitFor(() => expect(hits(1)).toHaveLength(1), { timeout: 5000 });
  timeline.syncActiveTurn(active(2));
  await vi.waitFor(() => expect(hits(2)).toHaveLength(1), { timeout: 5000 });
  timeline.syncSettledTurn(turn(2));
  timeline.syncActiveTurn(null);
  timeline.syncActiveTurn(active(3));
  await vi.waitFor(() => expect(hits(3)).toHaveLength(1), { timeout: 5000 });
  expect(hits(2)).toHaveLength(1);

  timeline.syncSettledTurn(turn(3));
  timeline.syncActiveTurn(null);
  await r.write(2);
  await r.write(3);
  await timeline.catchUp();
  expect(await opened.write()).toBeNull();
  const turns: string[] = [];
  for await (const page of opened.fold.pages()) turns.push(...page.map(t => t.id));
  expect(turns).toEqual([1, 2, 3].map(n => turn(n).id));
  off();
  await stopSessionIndex();
  for (const n of [1, 2, 3]) expect(hits(n)).toHaveLength(1);
});

it('keeps the live batch when the follower closes during its first snapshot', async () => {
  const r = await recording();
  const { fold } = await r.open();
  const timeline = createFeedTimeline(fold, { sessionId: 's' });
  onTestFinished(() => timeline.dispose());
  const snapshot = await timeline.getSnapshot();
  const release = Promise.withResolvers<typeof snapshot>();
  const reading = vi.spyOn(timeline, 'getSnapshot').mockReturnValueOnce(release.promise);
  const folded = vi.fn(async () => ({ ...r.plain(), folded: r.paths }));
  const close = followSessionIndex('s', timeline, { plain: r.plain, folded });
  timeline.syncActiveTurn(active(2));
  try {
    await vi.waitFor(() => expect(reading).toHaveBeenCalled(), { timeout: 5000 });
    close();
    await stopSessionIndex();
  } finally {
    release.resolve(snapshot);
  }
  await release.promise;
  expect(hits(2)).toHaveLength(1);
  expect(folded).not.toHaveBeenCalled();
  expect(workers).toBe(1);
});
