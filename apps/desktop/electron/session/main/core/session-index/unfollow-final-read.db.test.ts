import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionRecordLocator } from '@gugu/session-core/session-record';
import { openFixture } from '@tooling/utils/db';
import { build } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { matchSessionTurns } from '../search/session-turn-matches';
import { openFold } from '../session-timeline/fold';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';
import { indexFoldedRecord, prepareSessionIndex, stopSessionIndex } from './session-index';
import { sessionIndexPath } from './store';

setAccountDirectoryLock(() => true, () => {});
vi.stubEnv('GUGU_DEVICE_KIND', 'server');

let root: string;
let fixture: Awaited<ReturnType<typeof openFixture>>;
vi.mock('electron', () => ({ app: { getPath: () => root } }));
vi.mock('@main/db/client', () => ({ get sqlite() { return fixture.sqlite; } }));
vi.mock('@main/db/path', async original => ({
  ...await original<typeof import('@main/db/path')>(), resolveDatabasePath: () => fixture.sqlite.name,
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@main/worker-manifest', async () => {
  const { Worker } = await import('node:worker_threads');
  return { startDesktopWorker: (_id: string, options: object) => new Worker(join(root, 'index.cjs'), options) };
});

/**
 * `indexSessionsInBackground`/`backfillSessionIndex` scope to `archived_at IS NULL` (`background.ts`,
 * `background.db.test.ts`: "fills due local unarchived sessions"), by design: an archived session is assumed
 * already fully indexed. That assumption fails for a turn whose reference the agent's record had not caught up
 * with the last time anything read it (still `waiting`, @@@no-resident-turns, journal-v2.ts) — once the session is
 * archived, nothing ever rereads it to fill that gap in. `followSessionIndex`'s `unfollow` (session-index.ts) now
 * asks for one such read, of its own, right when a session stops being watched (its index entry closes, whether
 * because it is archived or just the tab was): unlike the backfill read `requestSnapshot` asks for, it must not be
 * skipped once the row is archived.
 */
it('a non-backfill fold read indexes an archived session; a backfill one leaves it alone', async ({ onTestFinished }) => {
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
    INSERT INTO sessions (id, project_id, provider, runtime, archived_at) VALUES ('s', 'p', 'codex', 'acp', '2026-12-23');`);

  const thread = randomUUID();
  const day = join(root, '2026', '12', '01');
  const path = join(day, `rollout-${thread}.jsonl`);
  const line = (type: string, payload: object) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n';
  await mkdir(day, { recursive: true });
  const reply = 'a long archived answer';
  await writeFile(path, line('session_meta', { id: thread }) +
    line('event_msg', { type: 'task_started', turn_id: 't' }) +
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'question' }] }) +
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: reply }] }) +
    line('event_msg', { type: 'task_complete' }));
  const locator: SessionRecordLocator = { harness: 'codex', providerSessionId: thread, roots: [root] };

  // Folded once, as `foldedIndexSources` would: a checkpoint and turn store the index worker reads back, never the record.
  const checkpoint = join(root, 'archive', 'checkpoint.json');
  const turns = join(root, 'archive', 'turns');
  const opened = await openFold({ locator, journal: null, sessionId: 's', checkpoint, turns }, { live: false });
  onTestFinished(async () => { opened.fold.dispose(); await opened.fold.whenWritten(); });
  await opened.write();
  const plain = () => ({ locator, journal: null });
  const sources = { plain, folded: async () => ({ ...plain(), folded: { checkpoint, turns } }) };

  await prepareSessionIndex();
  onTestFinished(stopSessionIndex);
  fixture.sqlite.prepare('ATTACH DATABASE ? AS history_search').run(indexPath);

  // The gate `backfillSessionIndex`/`indexSessionsInBackground` rely on: an archived row is left alone.
  expect(await indexFoldedRecord('s', sources, { backfill: true })).toBe('unchanged');
  expect(matchSessionTurns(fixture.sqlite, 'archived answer', 30, 0, 'history_search')).toEqual([]);

  // `unfollow`'s own read must not be gated the same way: it is the one chance left to catch this up.
  expect(await indexFoldedRecord('s', sources, {})).toBe('indexed');
  const found = matchSessionTurns(fixture.sqlite, 'archived answer', 30, 0, 'history_search');
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ sessionId: 's', role: 'assistant', archived: true });
});
