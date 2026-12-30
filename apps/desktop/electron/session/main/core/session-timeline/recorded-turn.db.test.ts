// Whether a session ever ran, asked through the real index worker about a record that is nowhere. Only the fold process
// is stood in for: the same fold, run here.
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openFixture } from '@tooling/utils/db';
import { build } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';
import { stopSessionIndex } from '../session-index/session-index';
import { sessionIndexPath } from '../session-index/store';
import type { FoldRequest } from './fold';
import { sessionHasRecordedTurn } from './recorded-turn';

setAccountDirectoryLock(() => true, () => {});

let root: string;
let fixture: Awaited<ReturnType<typeof openFixture>>;
vi.mock('electron', () => ({ app: { getPath: () => root } }));
vi.mock('@main/db/client', () => ({ get db() { return fixture.db; }, get sqlite() { return fixture.sqlite; } }));
vi.mock('@main/db/path', async (original) => ({
  ...await original<typeof import('@main/db/path')>(), resolveDatabasePath: () => fixture.sqlite.name,
}));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('@main/worker-manifest', async () => {
  const { Worker } = await import('node:worker_threads');
  return { startDesktopWorker: (_id: string, options: object) => new Worker(join(root, 'index.cjs'), options) };
});
vi.mock('./fold-client', () => ({
  createFoldClient: () => ({
    fold: async (request: FoldRequest) => {
      const { openFold } = await import('./fold');
      const opened = await openFold(request, { live: false });
      try { await opened.write(); } finally { await opened.fold.dispose(); }
    },
  }),
}));

it('a terminal session killed before its engine wrote a record has no recorded turn', async ({ onTestFinished }) => {
  root = await mkdtemp(join(tmpdir(), 'never-written-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  // Where Gugu's engines keep their records: an empty one.
  vi.stubEnv('GUGU_HOME', root);
  onTestFinished(() => { vi.unstubAllEnvs(); });
  await build({
    entryPoints: [fileURLToPath(new URL('../session-index/worker.ts', import.meta.url))],
    platform: 'node', format: 'cjs', bundle: true, outfile: join(root, 'index.cjs'), logLevel: 'silent',
    external: ['better-sqlite3'], banner: { js: `require = require('node:module').createRequire(${JSON.stringify(createRequire(import.meta.url).resolve('better-sqlite3'))});` },
  });
  fixture = await openFixture('empty');
  const index = sessionIndexPath(fixture.sqlite.name);
  onTestFinished(async () => { await stopSessionIndex(); fixture.close(); await rm(index, { force: true }); });
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime, provider_session_id) VALUES ('s', 'p', 'claude', 'pty', '00000000-0000-4000-8000-000000000001');`);

  await expect(sessionHasRecordedTurn('s')).resolves.toBe(false);
});
