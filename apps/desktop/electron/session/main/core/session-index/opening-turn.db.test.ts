import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpTranscriptParser } from '@gugu/session-core/acp';
import { nativePromptMeta } from '@gugu/session-core/acp/native-prompt';
import { createSessionRecordSource, createSessionTimeline } from '@gugu/session-core/session-record';
import { creationMessageId } from '@shared/core/sessions/session-life';
import { openFixture } from '@tooling/utils/db';
import { build } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { matchSessionTurns } from '../search/session-turn-matches';
import { ensureJournal, journalCommittedTurn, journalLocator } from '../sessions/session-journal';
import { followSessionIndex, prepareSessionIndex, sessionIndexed, stopSessionIndex } from './session-index';
import { sessionIndexPath } from './store';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';

// Session data opens under its directory's lock (session-data-dir.ts); this file is the only process that opens it.
setAccountDirectoryLock(() => true, () => {});

let root: string;
let fixture: Awaited<ReturnType<typeof openFixture>>;
vi.mock('electron', () => ({ app: { getPath: () => root } }));
vi.mock('@main/db/client', () => ({ get sqlite() { return fixture.sqlite; } }));
vi.mock('@main/db/path', async original => ({
  ...await original<typeof import('@main/db/path')>(), resolveDatabasePath: () => fixture.sqlite.name,
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('../sessions/session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));
vi.mock('@main/worker-manifest', async () => {
  const { Worker } = await import('node:worker_threads');
  return { startDesktopWorker: (_id: string, options: object) => new Worker(join(root, 'index.cjs'), options) };
});

it('search keeps just the creation message when the first index read falls between the Codex record and journal', async ({ onTestFinished }) => {
  root = await mkdtemp(join(tmpdir(), 'opening-index-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await build({
    entryPoints: [fileURLToPath(new URL('./worker.ts', import.meta.url))],
    platform: 'node', format: 'cjs', bundle: true, outfile: join(root, 'index.cjs'), logLevel: 'silent',
    external: ['better-sqlite3'], banner: { js: `require = require('node:module').createRequire(${JSON.stringify(createRequire(import.meta.url).resolve('better-sqlite3'))});` },
  });
  fixture = await openFixture('empty');
  const index = sessionIndexPath(fixture.sqlite.name);
  onTestFinished(async () => { fixture.close(); await rm(index, { force: true }); });
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime) VALUES ('s', 'p', 'codex', 'acp');`);
  const thread = randomUUID();
  const day = join(root, '2026', '12', '01');
  const path = join(day, `rollout-${thread}.jsonl`);
  const line = (type: string, payload: object) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n';
  await mkdir(day, { recursive: true });
  await writeFile(path, line('session_meta', { id: thread }));
  await ensureJournal('s');
  const locator = { harness: 'codex' as const, providerSessionId: thread, roots: [root] };
  const timeline = await createSessionTimeline(createSessionRecordSource(locator), {
    sessionId: 's', journal: createSessionRecordSource(journalLocator('s')),
  });
  onTestFinished(() => timeline.dispose());
  await prepareSessionIndex();
  onTestFinished(stopSessionIndex);
  fixture.sqlite.prepare('ATTACH DATABASE ? AS history_search').run(index);
  const plain = () => ({ locator, journal: null });
  const unfollow = followSessionIndex('s', timeline, { plain, folded: async () => plain() });
  const parser = new AcpTranscriptParser({ sessionId: 's', newTurnReference: () => 'source:' + randomUUID() });
  const text = 'opening message';
  const messageId = creationMessageId({ id: 's', initialMessageId: undefined }, 0);
  const content = [{ type: 'text' as const, text }];
  parser.pushEvent({ kind: 'message', role: 'user', messageId, text, content, contentMode: 'replace',
    _meta: { guguClientMessageId: messageId, ...nativePromptMeta(content) } });
  timeline.syncActiveTurn(parser.activeTurn);
  timeline.syncRuntime({ lifecycle: 'working', generating: true, backgroundAgentCount: 0 });
  await appendFile(path, line('event_msg', { type: 'task_started', turn_id: 't' }) +
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }) +
    line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'u' } }));
  await timeline.catchUp();
  await vi.waitFor(() => expect(sessionIndexed('s')).toBe(true));
  parser.setNativeMessageId(messageId, 'u');
  parser.setRevertAnchor(messageId, 't', false);
  parser.pushEvent({ kind: 'message', role: 'assistant', messageId: 'a', text: 'done' });
  parser.settleTurn({ kind: 'done' });
  await journalCommittedTurn({ sessionId: 's', providerId: 'codex', source: 'live', turn: parser.history.at(-1)! });
  timeline.syncActiveTurn(null);
  await timeline.catchUp();
  expect((await timeline.getSnapshot()).turns).toHaveLength(1);
  unfollow();
  await stopSessionIndex();
  expect(matchSessionTurns(fixture.sqlite, text, 30, 0, 'history_search').map(hit => hit.itemId)).toEqual([messageId]);
});
