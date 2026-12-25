import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { AppDb } from '@main/db/client';

// A permanently deleted session's journal is closed (`@@@journal-closed`): real SQLite (receipts have a foreign key to
// the session row), a real journal directory, and the recovery sweep a host runs at boot or worker restart.
const mocks = vi.hoisted(() => ({ userData: '', db: undefined as AppDb | undefined, errors: [] as unknown[] }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => mocks.userData }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('db not open'); return mocks.db; } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: (...args: unknown[]) => mocks.errors.push(args) } }));
vi.mock('../session-timeline/locate', () => ({ sessionRecordHarnessForProvider: () => null }));

const journal = await import('./session-journal');
const CODEX = { harness: 'codex', providerSessionId: 'T' };
const { tombstoneDeletedSession } = await import('./session-tombstones');

let fixture: Awaited<ReturnType<typeof openFixture>>;
const running = () => join(mocks.userData, 'session-journal', 'running');
const journalFile = (sessionId: string) => join(mocks.userData, 'session-journal', `${sessionId}.jsonl`);
const receipts = (sessionId: string) => (fixture.sqlite.prepare('SELECT count(*) AS n FROM session_prompt_receipts WHERE session_id = ?').get(sessionId) as { n: number }).n;
/** A running turn the person opened: it keeps a turn-id receipt (`indexPromptTurns`). */
const turn = (id: string): TranscriptTurn => ({
  id, seq: 0, initiator: 'user', startedAt: 1_000, referenceId: `ref-${id}`,
  items: [{ kind: 'message', id: `${id}:message:u1`, seq: 0, role: 'user', text: 'hi', _meta: { guguNativeMessageId: `native-${id}` } }],
} as unknown as TranscriptTurn);
/** What the permanent delete does to the row: tombstone first, then the row (its receipts go with it). */
const deleteRow = (sessionId: string) => {
  tombstoneDeletedSession([sessionId]);
  fixture.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
};

beforeEach(async () => {
  mocks.userData = await mkdtemp(join(tmpdir(), 'journal-deleted-'));
  mocks.errors = [];
  fixture = await openFixture('empty');
  mocks.db = fixture.db;
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/p');
    INSERT INTO sessions (id, project_id) VALUES ('gone', 'p'), ('kept', 'p'), ('broken', 'p');`);
});
afterEach(async () => {
  fixture.close();
  mocks.db = undefined;
  await rm(mocks.userData, { recursive: true, force: true });
});

it('a copy left by a deleted session is dropped; the other session\'s interrupted turn is still settled, sweep after sweep', async () => {
  await journal.keepRunningTurn('gone', CODEX, turn('t-gone'));
  await journal.keepRunningTurn('kept', CODEX, turn('t-kept'));
  // The delete went through, but this copy stayed behind (written by a worker that died mid-delete).
  deleteRow('gone');

  expect(await journal.commitLeftRunningTurns()).toEqual(['kept']);
  expect(mocks.errors).toEqual([]);
  expect((await journal.journalTurns('kept')).map(one => one.id)).toEqual(['t-kept']);
  expect(receipts('kept')).toBe(1);
  expect(existsSync(journalFile('gone'))).toBe(false);
  expect(receipts('gone')).toBe(0);
  expect(await readdir(running())).toEqual([]);

  // The next sweep has nothing left to do and fails nothing.
  expect(await journal.commitLeftRunningTurns()).toEqual([]);
  expect(mocks.errors).toEqual([]);
});

it('the delete takes the journal and every running copy; a late copy, commit or history for it writes nothing', async () => {
  await journal.ensureJournal('gone');
  await journal.keepRunningTurn('gone', CODEX, turn('t1'));
  deleteRow('gone');
  await journal.dropJournal('gone');
  expect(existsSync(journalFile('gone'))).toBe(false);
  expect(await readdir(running())).toEqual([]);

  await journal.keepRunningTurn('gone', CODEX, turn('t2'));
  await journal.journalCommittedTurn({ sessionId: 'gone', providerId: 'codex', providerSessionId: 'T', source: 'live', turn: { ...turn('t2'), endedAt: 2_000, outcome: { kind: 'done' } } as TranscriptTurn });
  await journal.ensureJournal('gone');
  expect(existsSync(journalFile('gone'))).toBe(false);
  expect(await readdir(running())).toEqual([]);
  expect(receipts('gone')).toBe(0);
});

it('one copy that cannot be read is reported and kept for the next sweep; the others are settled', async () => {
  await journal.keepRunningTurn('kept', CODEX, turn('t-kept'));
  const bad = join(running(), `broken.${'a'.repeat(40)}.running`);
  await writeFile(bad, 'not json', 'utf8');

  expect(await journal.commitLeftRunningTurns()).toEqual(['kept']);
  expect(mocks.errors).toHaveLength(1);
  expect(mocks.errors[0]).toEqual(['sessionJournal: a running turn copy was not committed; kept for the next sweep', expect.objectContaining({ sessionId: 'broken' })]);
  expect(existsSync(bad)).toBe(true);
});

it('a tombstone beside a live row (an older build\'s delete that failed) does not close that session', async () => {
  fixture.sqlite.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('fork-capture-tombstone:kept', '1', 0)").run();
  await journal.keepRunningTurn('kept', CODEX, turn('t-kept'));
  expect(await journal.commitLeftRunningTurns()).toEqual(['kept']);
  expect((await journal.journalTurns('kept')).map(one => one.id)).toEqual(['t-kept']);
  expect(receipts('kept')).toBe(1);
});

it('a journal opened while the session is being deleted is not left behind', async () => {
  const opening = journal.ensureJournal('gone');
  deleteRow('gone');
  await Promise.all([opening, journal.dropJournal('gone'), journal.ensureJournal('gone')]);
  expect(existsSync(journalFile('gone'))).toBe(false);
});
