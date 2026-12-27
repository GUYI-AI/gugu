import { appendFile, lstat, mkdir, mkdtemp, open, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { ReadBounds, type JournalV2Line, type SessionRecordLocator } from '@gugu/session-core/session-record';

const mocks = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => mocks.userData }));
// The session row: the record the fold reads, which the conversion's references are into.
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ get: () => ({ provider: 'claude', providerSessionId: 'f1b2c3d4-0000-4000-8000-000000000001' }) }) }) }) } }));
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('drizzle-orm', () => ({ eq: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../sessions/native-prompt-receipts', () => ({ keepNativePromptReceipts: () => {} }));
vi.mock('../sessions/session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));
vi.mock('./locate', () => ({ sessionRecordHarnessForProvider: (provider?: string) => provider === 'claude' ? 'claude' : null }));

const journal = await import('../sessions/session-journal');
const { convertJournal, verifyConversion } = await import('./journal-convert');
const { openFold } = await import('./fold');
const { timelineArchiveFile, timelineTurnsDir } = await import('./archive-store');

const FIXTURE = fileURLToPath(new URL('../../../../../../../packages/session-core/src/session-record/__fixtures__/claude-session.jsonl', import.meta.url));
const PROVIDER_SESSION = 'f1b2c3d4-0000-4000-8000-000000000001';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

let record: SessionRecordLocator;
beforeEach(async () => {
  mocks.userData = await mkdtemp(join(tmpdir(), 'journal-convert-'));
  const root = join(mocks.userData, 'claude-projects');
  await mkdir(join(root, '-work-repo'), { recursive: true });
  await writeFile(join(root, '-work-repo', `${PROVIDER_SESSION}.jsonl`), await readFile(FIXTURE));
  record = { harness: 'claude', providerSessionId: PROVIDER_SESSION, roots: [root] };
});
afterEach(async () => {
  vi.restoreAllMocks();
  Object.defineProperty(process, 'platform', platform);
  await rm(mocks.userData, { recursive: true, force: true });
});

const dir = () => join(mocks.userData, 'session-journal');
const request = () => ({ sessionId: 'S', locator: record, journal: journal.journalLocator('S'), checkpoint: timelineArchiveFile('S')!, turns: timelineTurnsDir('S')! });
/** The session's turns as a reader pages them, the fold's checkpoint written after. */
const read = async (from: Parameters<typeof openFold>[0]) => {
  const { fold, write } = await openFold(from, { live: false });
  try {
    const turns: TranscriptTurn[] = [];
    for await (const page of fold.pages()) turns.push(...page);
    await write();
    return turns;
  } finally { await fold.dispose(); }
};

/**
 * A v1 journal as a host before v2 wrote it: the runtime's turns whole (here, as the agent's record draws them), each
 * `recorded`, and a turn gugu added that no record holds.
 */
const writeV1 = async () => {
  const drawn = await read({ sessionId: 'S', locator: record, journal: null, checkpoint: join(mocks.userData, 'r.json'), turns: join(mocks.userData, 'r-turns') });
  expect(drawn.length).toBeGreaterThan(0);
  const own: TranscriptTurn = { id: 'owner-notify:n1', seq: 0, initiator: 'agent', startedAt: (drawn.at(-1)!.startedAt ?? 0) + 1, outcome: { kind: 'done' },
    items: [{ kind: 'message', id: 'owner-notify:n1:message', seq: 0, role: 'assistant', text: 'a word to the owner' }] } as TranscriptTurn;
  const lines = [...drawn.map((turn) => ({ id: journal.journalLineId(turn), at: turn.startedAt ?? 0, turn, recorded: true })),
    { id: journal.journalLineId(own), at: own.startedAt!, turn: own }];
  await mkdir(dir(), { recursive: true });
  await writeFile(join(dir(), 'S.jsonl'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
};

// @@@journal-convert: the v1 journal becomes v2 lines that refer to the record for what it holds; the session folds the
// same both ways, and only then does the journal switch to the conversion and the v1 file go.
it('converts a v1 journal to references into the record, checks it folds the same, and only then deletes the v1 file', async () => {
  await writeV1();
  const before = await read(request());
  const conversion = (await journal.journalConversion('S'))!;
  expect(conversion).toMatchObject({ v1: join(dir(), 'S.jsonl'), base: join(dir(), 'S.v2base.jsonl'), src: 0 });
  // The record is named in the v2 file before anything refers to it.
  expect((await readFile(join(dir(), 'S.v2.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as JournalV2Line).filter((line) => line.k === 'source'))
    .toEqual([{ k: 'source', seq: 0, at: expect.any(Number), harness: 'claude', providerSessionId: PROVIDER_SESSION }]);
  await convertJournal(request(), conversion, { readBounds: new ReadBounds() });
  const base = (await readFile(conversion.base, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Extract<JournalV2Line, { k: 'turn' }>);
  // What the record holds is referred to; the turn no record holds stays whole.
  expect(base.some((line) => line.turn.items.some((element) => 'r' in element))).toBe(true);
  expect(base.at(-1)!.turn.items.every((element) => 'o' in element)).toBe(true);
  // A turn that refers to the record names it; one kept whole names none (@@@journal-version).
  for (const line of base) expect(line.src).toBe(line.turn.items.some((element) => 'r' in element) ? 0 : undefined);
  // The first turn's words are the record's: its line holds none of them.
  const said = before[0]!.items.flatMap((item) => (item.kind === 'message' && item.role === 'assistant') || item.kind === 'thinking' ? [item.text] : []);
  expect(said.length).toBeGreaterThan(0);
  for (const text of said) expect(JSON.stringify(base[0])).not.toContain(JSON.stringify(text).slice(1, -1));
  // Converted again (a host stopped halfway): the same bytes.
  const first = await readFile(conversion.base);
  await writeFile(`${conversion.base}.part`, 'left by a stopped host');
  const bounds = new ReadBounds();
  await convertJournal(request(), conversion, { readBounds: bounds });
  expect(await readFile(conversion.base)).toEqual(first);

  // A turn written while the conversion is checked: the check reads only as far as the conversion did, and the turn is
  // the v2 file's own, carried over by the switch.
  const later: TranscriptTurn = { id: 'owner-notify:n2', seq: 0, initiator: 'agent', startedAt: before.at(-1)!.startedAt! + 10, outcome: { kind: 'done' },
    items: [{ kind: 'message', id: 'owner-notify:n2:message', seq: 0, role: 'assistant', text: 'written meanwhile' }] } as TranscriptTurn;
  await journal.appendJournalTurn('S', later);
  expect(await verifyConversion(request(), conversion, { readBounds: bounds })).toEqual({ same: true });
  // Unbounded, the same check sees the new turn as a difference.
  expect((await verifyConversion(request(), conversion, { readBounds: new ReadBounds() })).same).toBe(false);
  // D3: never deleted before the journal goes on from the checked conversion.
  await expect(journal.deleteV1('S')).rejects.toThrow('the v1 file is kept');
  expect(await journal.switchToBase('S', conversion)).toBe(true);
  await journal.deleteV1('S');
  await expect(stat(conversion.v1)).rejects.toThrow();
  const lines = (await readFile(join(dir(), 'S.v2.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as JournalV2Line);
  expect(lines.slice(0, 2).map((line) => line.k)).toEqual(['head', 'base']);
  // The checkpoint held places in the v1 file: it was dropped, and the session reads the same from the conversion, the
  // turn written meanwhile after it.
  const after = await read(request());
  expect(after.slice(0, -1)).toEqual(before);
  expect(after.at(-1)!.id).toBe(journal.journalLineId(later));
  // The host's own scans of the journal read it from the conversion too (its turns by their own ids).
  expect((await journal.journalTurns('S')).map((turn) => turn.id)).toEqual([...before.map((turn) => turn.id.replace(/@\d+$/, '')), later.id]);
  expect(await journal.journalConversion('S')).toBeNull();
});

/** As on Windows: a file can be flushed, a folder cannot. */
const refuseToFlushFolders = async () => {
  const probe = await open(mocks.userData, 'r');
  const handle = Object.getPrototypeOf(probe) as typeof probe;
  await probe.close();
  vi.spyOn(handle, 'sync').mockImplementation(async function (this: typeof probe) {
    if ((await this.stat()).isDirectory()) throw Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM', syscall: 'fsync' });
  });
};

// GUYI-AI/gugu-dev#2902: on Windows every conversion failed after its journal had been switched, its v1 file left behind.
it('switches to the conversion and deletes the v1 file on Windows, where a folder cannot be flushed', async () => {
  await writeV1();
  const before = await read(request());
  const conversion = (await journal.journalConversion('S'))!;
  await convertJournal(request(), conversion, { readBounds: new ReadBounds() });
  await refuseToFlushFolders();
  Object.defineProperty(process, 'platform', { value: 'win32' });
  expect(await journal.switchToBase('S', conversion)).toBe(true);
  await journal.deleteV1('S');
  await expect(stat(conversion.v1)).rejects.toThrow();
  await drawnOnce(texts(before));
});

it('lets the v1 file of such a switched journal go on the next start, every turn kept, those written since too', async () => {
  await writeV1();
  const before = await read(request());
  const conversion = (await journal.journalConversion('S'))!;
  await convertJournal(request(), conversion, { readBounds: new ReadBounds() });
  await refuseToFlushFolders();
  // Not told it is on Windows, the switch ends as it did there: the new file is in place, and the v1 file still too.
  await expect(journal.switchToBase('S', conversion)).rejects.toThrow('EPERM');
  expect((await stat(conversion.v1)).size).toBe(conversion.size);
  const later = [rolledBack(before, 1), rolledBack(before, 2)];
  for (const turn of later) await journal.appendJournalTurn('S', turn);
  await drawnOnce(texts([...before, ...later]));

  expect(await journal.journalConversion('S')).toBeNull();
  await expect(stat(conversion.v1)).rejects.toThrow();
  await drawnOnce(texts([...before, ...later]));
});

it('keeps the v1 file, and does not try again, when the conversion folds differently', async () => {
  await writeV1();
  const conversion = (await journal.journalConversion('S'))!;
  const bounds = new ReadBounds();
  await convertJournal(request(), conversion, { readBounds: bounds });
  // A conversion that lost a turn.
  const kept = (await readFile(conversion.base, 'utf8')).trim().split('\n').slice(1);
  await writeFile(conversion.base, kept.map((line) => `${line}\n`).join(''));
  const verdict = await verifyConversion(request(), conversion, { readBounds: bounds });
  expect(verdict.same).toBe(false);
  await journal.keepV1('S', conversion, verdict.same ? '' : verdict.where);
  await expect(stat(conversion.base)).rejects.toThrow();
  expect((await stat(conversion.v1)).size).toBe(conversion.size);
  expect(await journal.journalConversion('S')).toBeNull();
});

// @@@rollback-v1: a build before v2 (0.3.26) run again after the upgrade writes its turns into a v1 file; the upgrade
// back keeps them, each turn once, and the v1 file goes.
const rolledBack = (after: TranscriptTurn[], n: number): TranscriptTurn => ({ id: `rb-${n}`, seq: 0, initiator: 'user', trigger: { kind: 'owner' },
  startedAt: (after.at(-1)!.startedAt ?? 0) + n * 1000, endedAt: (after.at(-1)!.startedAt ?? 0) + n * 1000 + 500, outcome: { kind: 'done' },
  items: [{ kind: 'message', id: `rb-${n}:u`, seq: 0, role: 'user', text: `asked while rolled back ${n}` },
    { kind: 'message', id: `rb-${n}:a`, seq: 1, role: 'assistant', text: `answered while rolled back ${n}` }] } as TranscriptTurn);
/** As 0.3.26 commits a turn into its v1 file (`journalLineId`). */
const v1Line = (turn: TranscriptTurn) => `${JSON.stringify({ id: journal.journalLineId(turn), at: turn.startedAt, turn })}\n`;
const texts = (turns: TranscriptTurn[]) => turns.map((turn) => turn.items.flatMap((item) => item.kind === 'message' ? [item.text] : []).join(' | '));
/** Converted as a run of the upgrade does it, up to (not) deleting the v1 file; the timeline read, its checkpoint written. */
const upgraded = async (deleteV1 = true) => {
  await writeV1();
  const conversion = (await journal.journalConversion('S'))!;
  await convertJournal(request(), conversion, { readBounds: new ReadBounds() });
  expect(await journal.switchToBase('S', conversion)).toBe(true);
  if (deleteV1) await journal.deleteV1('S');
  return read(request());
};
/** Drawn once, resumed from the checkpoint written before the rollback, and read again from the start. */
const drawnOnce = async (expected: string[]) => {
  expect(texts(await read(request()))).toEqual(expected);
  await rm(timelineArchiveFile('S')!, { force: true });
  expect(texts(await read(request()))).toEqual(expected);
};

it('keeps the turns a rolled-back build wrote into a new v1 file after the v1 file was deleted', async () => {
  const before = await upgraded();
  const turns = [rolledBack(before, 1), rolledBack(before, 2)];
  await writeFile(join(dir(), 'S.jsonl'), turns.map(v1Line).join(''));
  expect(await journal.journalConversion('S')).toBeNull();
  await expect(stat(join(dir(), 'S.jsonl'))).rejects.toThrow();
  await drawnOnce(texts([...before, ...turns]));
});

it('keeps the turns a rolled-back build appended to the v1 file a conversion had replaced but not yet deleted', async () => {
  const before = await upgraded(false);
  const turns = [rolledBack(before, 1), rolledBack(before, 2)];
  await appendFile(join(dir(), 'S.jsonl'), turns.map(v1Line).join(''));
  expect(await journal.journalConversion('S')).toBeNull();
  await expect(stat(join(dir(), 'S.jsonl'))).rejects.toThrow();
  await drawnOnce(texts([...before, ...turns]));
});

it('keeps the turns a rolled-back build appended to a v1 file whose conversion had not run yet, and converts the rest as before', async () => {
  await writeV1();
  const size = (await stat(join(dir(), 'S.jsonl'))).size;
  const first = (await journal.journalConversion('S'))!;
  const before = await read(request());
  const turns = [rolledBack(before, 1), rolledBack(before, 2)];
  await appendFile(join(dir(), 'S.jsonl'), turns.map(v1Line).join(''));
  const conversion = (await journal.journalConversion('S'))!;
  expect(conversion.size).toBe(first.size);
  // Cut back to what the v2 file goes on from: asked again, nothing more is kept.
  expect((await stat(join(dir(), 'S.jsonl'))).size).toBe(size);
  await drawnOnce(texts([...before, ...turns]));
  await convertJournal(request(), conversion, { readBounds: new ReadBounds() });
  expect(await journal.switchToBase('S', conversion)).toBe(true);
  await journal.deleteV1('S');
  await drawnOnce(texts([...before, ...turns]));
});

it('keeps the turns of a v1 file a rolled-back build made beside a v2 file that goes on from none', async () => {
  const own: TranscriptTurn = { id: 'owner-notify:n0', seq: 0, initiator: 'agent', startedAt: 1_000, outcome: { kind: 'done' },
    items: [{ kind: 'message', id: 'owner-notify:n0:message', seq: 0, role: 'assistant', text: 'written on the upgraded build' }] } as TranscriptTurn;
  await journal.appendJournalTurn('S', own);
  // A session whose agent keeps no record gugu reads: the journal is all its turns.
  const alone = { ...request(), locator: null };
  const before = await read(alone);
  const turns = [rolledBack(before, 1), rolledBack(before, 2)];
  await writeFile(join(dir(), 'S.jsonl'), turns.map(v1Line).join(''));
  expect(await journal.journalConversion('S')).toBeNull();
  expect(texts(await read(alone))).toEqual(texts([...before, ...turns]));
  await rm(timelineArchiveFile('S')!, { force: true });
  expect(texts(await read(alone))).toEqual(texts([...before, ...turns]));
});

it('keeps only the new turns of a v1 file a rolled-back build replaced with its history on a restart', async () => {
  const before = await upgraded();
  const turns = [rolledBack(before, 1), rolledBack(before, 2)];
  // 0.3.26 `keepHistoryAcrossRestart`: the history its runtime read back, each turn under its own id, then the boundary.
  const at = turns.at(-1)!.endedAt! + 1;
  const boundary = { id: 'restart@next', seq: 0, initiator: 'agent', startedAt: at, endedAt: at, outcome: { kind: 'done' },
    items: [{ kind: 'context-reset', id: 'restart@next:context-reset', seq: 0, at, reason: 'The session continued in a new engine session.' }] } as TranscriptTurn;
  await writeFile(join(dir(), 'S.jsonl'), [...before, ...turns, boundary].map((turn) => `${JSON.stringify({ id: turn.id, at: turn.startedAt ?? 0, turn })}\n`).join(''));
  expect(await journal.journalConversion('S')).toBeNull();
  const drawn = await read(request());
  expect(texts(drawn.filter((turn) => turn.id !== boundary.id && !turn.id.startsWith('restart@')))).toEqual(texts([...before, ...turns]));
  expect(drawn.filter((turn) => turn.id.startsWith('restart@'))).toHaveLength(1);
});

/** 0.3.26 `keepHistoryAcrossRestart`: the history its runtime read back, each turn under the id it was drawn with, then the boundary. */
const restartHistory = (turns: TranscriptTurn[]) => {
  const at = turns.at(-1)!.endedAt! + 1;
  const boundary = { id: 'restart@next', seq: 0, initiator: 'agent', startedAt: at, endedAt: at, outcome: { kind: 'done' },
    items: [{ kind: 'context-reset', id: 'restart@next:context-reset', seq: 0, at, reason: 'The session continued in a new engine session.' }] } as TranscriptTurn;
  return [...turns, boundary].map((turn) => `${JSON.stringify({ id: turn.id, at: turn.startedAt ?? 0, turn })}\n`).join('');
};
const withoutBoundary = (turns: TranscriptTurn[]) => turns.filter((turn) => !turn.id.startsWith('restart@'));

it('a replayed turn the journal holds as references into the record, under another turn id, is not added again', async () => {
  const before = await upgraded();
  // The base holds the record's turns as references (no words): only what the agent numbered in them names them.
  const base = (await readFile(join(dir(), 'S.v2base.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Extract<JournalV2Line, { k: 'turn' }>);
  expect(base.some((line) => line.turn.items.some((element) => 'r' in element))).toBe(true);
  const turns = [rolledBack(before, 1), rolledBack(before, 2)];
  const replayed = before.map((turn) => turn.id.startsWith('owner-notify:') ? turn : { ...turn, id: `record-turn:${turn.startedAt}` });
  await writeFile(join(dir(), 'S.jsonl'), restartHistory([...replayed, ...turns]));
  expect(await journal.journalConversion('S')).toBeNull();
  for (const read2 of [() => read(request()), async () => { await rm(timelineArchiveFile('S')!, { force: true }); return read(request()); }]) {
    const drawn = await read2();
    expect(texts(withoutBoundary(drawn))).toEqual(texts([...before, ...turns]));
    expect(drawn.filter((turn) => turn.id.startsWith('restart@'))).toHaveLength(1);
  }
});

it('a v1 file a pending conversion went on from, replaced by a rolled-back restart, is kept in the v2 file and the head names none', async () => {
  await writeV1();
  const prefix = (await stat(join(dir(), 'S.jsonl'))).size;
  expect(await journal.journalConversion('S')).not.toBeNull();
  const before = await read(request());
  const turns = [rolledBack(before, 1), rolledBack(before, 2)];
  await writeFile(join(dir(), 'S.jsonl'), restartHistory([...before, ...turns]));
  // Not a line's end where the head says the history ends: not the file it went on from.
  expect((await readFile(join(dir(), 'S.jsonl')))[prefix - 1]).not.toBe(0x0a);
  expect(await journal.journalConversion('S')).toBeNull();
  await expect(stat(join(dir(), 'S.jsonl'))).rejects.toThrow();
  const head = JSON.parse((await readFile(join(dir(), 'S.v2.jsonl'), 'utf8')).split('\n')[0]!) as Extract<JournalV2Line, { k: 'head' }>;
  expect(head.k === 'head' && head.prefix).toBeUndefined();
  for (const read2 of [() => read(request()), async () => { await rm(timelineArchiveFile('S')!, { force: true }); return read(request()); }]) {
    const drawn = await read2();
    expect(texts(withoutBoundary(drawn))).toEqual(texts([...before, ...turns]));
    expect(drawn.filter((turn) => turn.id.startsWith('restart@'))).toHaveLength(1);
  }
});

it('a v1 file whose lines do not add up to what the head goes on from fails the conversion, keeping it as it is', async () => {
  await writeV1();
  const v1 = join(dir(), 'S.jsonl');
  const [first, ...rest] = (await readFile(v1, 'utf8')).split('\n');
  // A blank line inside the history: counted short, a turn past it would be taken for one the history holds.
  await writeFile(v1, [first, '', ...rest].join('\n'));
  expect(await journal.journalConversion('S')).not.toBeNull();
  const before = await read(request());
  await appendFile(v1, v1Line(rolledBack(before, 1)));
  const size = (await stat(v1)).size;
  await expect(journal.journalConversion('S')).rejects.toThrow('its lines add up to');
  expect((await stat(v1)).size).toBe(size);
});

// @@@unreachable-journal: a v1 journal moved to another disk and linked back. With that disk not connected, nothing is
// made, read past or deleted in its place: the open fails saying so, and once the disk is back the session is whole.
const UNREACHABLE = /S(\.v2)?\.jsonl cannot be reached: .* links to a place that is not there; is the disk it is on connected\?/;
/** The v1 journal on a disk of its own, linked from the journal directory; `plug(false)` disconnects the disk. */
const linkV1 = async () => {
  await writeV1();
  const disk = join(mocks.userData, 'disk');
  await mkdir(disk);
  await rename(join(dir(), 'S.jsonl'), join(disk, 'S.jsonl'));
  await symlink(join(disk, 'S.jsonl'), join(dir(), 'S.jsonl'));
  return (on: boolean) => on ? rename(`${disk}-off`, disk) : rename(disk, `${disk}-off`);
};

it('opens no journal over a v1 file out of reach, and deletes nothing: once it is back, its history is converted', async () => {
  const plug = await linkV1();
  const before = await read(request());
  await rm(timelineArchiveFile('S')!, { force: true });
  await plug(false);
  expect(journal.journalHasTurns('S')).toBe(true);
  await expect(journal.ensureJournal('S')).rejects.toThrow(UNREACHABLE);
  await expect(journal.journalConversion('S')).rejects.toThrow(UNREACHABLE);
  // No v2 file made without the history it goes on from, and the link kept.
  await expect(stat(join(dir(), 'S.v2.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await lstat(join(dir(), 'S.jsonl'))).isSymbolicLink()).toBe(true);
  await plug(true);
  const conversion = (await journal.journalConversion('S'))!;
  expect(conversion).toMatchObject({ v1: join(dir(), 'S.jsonl'), size: (await stat(join(dir(), 'S.jsonl'))).size });
  expect(await read(request())).toEqual(before);
});

it('fails a fold whose v1 history is out of reach rather than drawing the session without it', async () => {
  const plug = await linkV1();
  await journal.ensureJournal('S');
  expect((await read(request())).length).toBeGreaterThan(0);
  await plug(false);
  await expect(read({ ...request(), checkpoint: join(mocks.userData, 'c2.json'), turns: join(mocks.userData, 'c2-turns') })).rejects.toThrow(UNREACHABLE);
  // The link is said apart, for readers to say where to look.
  await expect(read({ ...request(), checkpoint: join(mocks.userData, 'c3.json'), turns: join(mocks.userData, 'c3-turns') }))
    .rejects.toMatchObject({ name: 'JournalUnreachableError', link: join(dir(), 'S.jsonl') });
});

it('opens no journal, and writes none, under a journal folder linked to a disk out of reach; once it is back, its history is whole', async () => {
  await writeV1();
  const before = await read(request());
  await rm(timelineArchiveFile('S')!, { force: true });
  const disk = join(mocks.userData, 'disk');
  await mkdir(disk);
  await rename(dir(), join(disk, 'session-journal'));
  await symlink(join(disk, 'session-journal'), dir());
  await rename(disk, `${disk}-off`);
  const turn = { id: 'later', seq: 0, initiator: 'user', startedAt: Date.now(), outcome: { kind: 'done' }, items: [] } as unknown as TranscriptTurn;
  expect(journal.journalHasTurns('S')).toBe(true);
  await expect(journal.ensureJournal('S')).rejects.toThrow(UNREACHABLE);
  await expect(journal.appendJournalTurn('S', turn)).rejects.toThrow(UNREACHABLE);
  await expect(journal.journalConversion('S')).rejects.toThrow(UNREACHABLE);
  // Nothing made anywhere: not the disk's folder, not a folder in the link's place.
  await expect(stat(disk)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await lstat(dir())).isSymbolicLink()).toBe(true);
  await rename(`${disk}-off`, disk);
  expect(await read(request())).toEqual(before);
});
