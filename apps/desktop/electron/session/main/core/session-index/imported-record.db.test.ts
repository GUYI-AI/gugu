import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, expect, it } from 'vitest';
import { createSessionRecordSource, createSessionTimeline, TurnFold } from '@gugu/session-core/session-record';
import { matchSessionTurns } from '../search/session-turn-matches';
import { locateSessionRecord } from '../session-timeline/locate';
import { openFold, readCheckpoint } from '../session-timeline/fold';
import { TurnDirectory } from '../session-timeline/turn-directory';
import { readTurnLines } from '../session-timeline/turn-store';
import { createSessionIndexStore, openSessionIndex, sessionIndexPath } from './store';

// Background indexing reads only the managed config root (#3658). An imported Claude session's record stays in the
// person's own root, at a file known since the import: background indexing reads that file, and nothing else there.

const SESSION = '5b1d0f52-8a3e-4c47-9d6b-2f1a7c3e9b10';
const cleanups: Array<() => unknown> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

async function stage() {
  const root = await mkdtemp(join(tmpdir(), 'imported-record-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const managed = join(root, 'gugu-home', 'agent-homes', 'claude', '.claude');
  await mkdir(join(managed, 'projects'), { recursive: true });
  const project = join(root, 'home', '.claude', 'projects', '-work-webapp');
  await mkdir(project, { recursive: true });
  const recordPath = join(project, `${SESSION}.jsonl`);
  const at = (second: number) => new Date(Date.UTC(2026, 11, 1, 9, 0, second)).toISOString();
  await writeFile(recordPath, [
    { type: 'user', uuid: 'u0', parentUuid: null, sessionId: SESSION, timestamp: at(1), message: { role: 'user', content: 'where is the imported harbor log' } },
    { type: 'assistant', uuid: 'a0', parentUuid: 'u0', sessionId: SESSION, timestamp: at(2),
      message: { id: 'm0', role: 'assistant', content: [{ type: 'text', text: 'It is under logs/harbor.' }], stop_reason: 'end_turn' } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');
  return { root, managed, recordPath };
}

it('indexes an imported session nobody opened yet from its own record file, and search finds it', async () => {
  const { root, managed, recordPath } = await stage();
  const location = locateSessionRecord({ provider: 'claude', providerSessionId: SESSION, recordPath,
    managedConfigRoot: managed, managedOnly: true, env: {}, homeDir: join(root, 'home') });
  if (!location.supported) throw new Error(location.reason);

  const fixture = await openFixture('empty');
  cleanups.push(() => fixture.close());
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/work/webapp');
    INSERT INTO sessions (id, project_id) VALUES ('${SESSION}', 'p');`);
  const index = openSessionIndex(fixture.sqlite.name);
  cleanups.push(() => rm(sessionIndexPath(fixture.sqlite.name), { force: true }));
  cleanups.push(() => index.close());
  fixture.sqlite.prepare('ATTACH DATABASE ? AS history_search').run(index.name);
  // As the index reads it: folded in the fold process to its checkpoint and store, then read from those alone.
  const turns = join(root, 'archive', `${SESSION}.turns`);
  const checkpoint = join(root, 'archive', `${SESSION}.json`);
  const { fold, write } = await openFold({ locator: location.locator, journal: null, sessionId: SESSION, checkpoint, turns }, { live: false });
  await write();
  fold.dispose();
  const store = createSessionIndexStore(index);
  const folded = (await readCheckpoint(checkpoint))!;
  await store.follow(SESSION, { generation: folded.stored.generation,
    directory: new TurnDirectory(join(turns, folded.stored.generation)), read: (spans) => readTurnLines(turns, folded.stored.generation, spans),
    tail: TurnFold.checkpointTail(folded, { sessionId: SESSION }) });
  expect(matchSessionTurns(fixture.sqlite, 'imported harbor', undefined, undefined, 'history_search')).toMatchObject([{ sessionId: SESSION }]);
});

it('keeps a session that was not imported to the managed root, as before', async () => {
  const { root, managed } = await stage();
  const location = locateSessionRecord({ provider: 'claude', providerSessionId: SESSION,
    managedConfigRoot: managed, managedOnly: true, fallbackConfigRoots: [join(root, 'home', '.claude')], env: {}, homeDir: join(root, 'home') });
  if (!location.supported) throw new Error(location.reason);
  expect(location.locator.roots).toEqual([join(managed, 'projects')]);
  const source = createSessionRecordSource(location.locator, { readMode: 'snapshot' });
  cleanups.push(() => source.stop());
  await expect(createSessionTimeline(source, { sessionId: SESSION })).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
});
