import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { SessionRecordLocator } from '@gugu/session-core/session-record';

const mocks = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataDir: () => mocks.userData }));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../sessions/native-prompt-receipts', () => ({ keepNativePromptReceipts: () => {} }));
vi.mock('../sessions/session-tombstones', () => ({ sessionWasPermanentlyDeleted: () => false }));
vi.mock('./locate', () => ({ sessionRecordHarnessForProvider: (provider?: string) => provider === 'codex' ? 'codex' : null }));

const { journalCommittedTurn, journalLocator } = await import('../sessions/session-journal');
const { openFold } = await import('./fold');

beforeEach(async () => { mocks.userData = await mkdtemp(join(tmpdir(), 'record-missing-')); });
afterEach(async () => { await rm(mocks.userData, { recursive: true, force: true }); });

/** A Codex session whose rollout is nowhere under its roots: never written, or removed since. */
async function codexNowhere(): Promise<SessionRecordLocator> {
  const root = join(mocks.userData, 'codex-sessions');
  await mkdir(root, { recursive: true });
  return { harness: 'codex', providerSessionId: '019a0000-0000-7000-8000-000000000001', roots: [root] };
}
const turn = (n: number): TranscriptTurn => ({
  id: `S:turn:${n}`, referenceId: `source:${n}`, seq: n, initiator: 'user', startedAt: 1000 + n, endedAt: 5000 + n, outcome: { kind: 'done' },
  items: [
    { kind: 'message', id: `S:turn:${n}:message:u${n}`, seq: 0, role: 'user', text: `q${n}` },
    { kind: 'message', id: `S:turn:${n}:message:a${n}`, seq: 1, role: 'assistant', text: `a${n}` },
  ],
} as TranscriptTurn);

/** As the index folds a session (`fold-worker.ts` foldOnce): read to now, checkpoint written, let go. */
async function indexFold(request: { locator: SessionRecordLocator; journal: SessionRecordLocator | null; journalPrimary?: boolean }) {
  const archive = join(mocks.userData, 'archive');
  const files = { sessionId: 'S', checkpoint: join(archive, 'S.json'), turns: join(archive, 'S.turns') };
  const warnings: string[] = [];
  const opened = await openFold({ ...request, ...files }, { live: false, warn: (warning) => warnings.push(warning) });
  try {
    return { withheld: await opened.write(), warnings, files };
  } finally {
    await opened.fold.dispose();
  }
}

// yangchichi's ACP Codex sessions whose rollouts are gone wrote no checkpoint at every start (the live read waited for a
// rollout "not written yet"), and one rewrote its stored turns into a new folder each time. Folded for the index now,
// the record is missing: the journal is folded alone, its checkpoint written, and the earlier folders let go.
it('folds an ACP Codex session whose rollout is nowhere from its journal, and writes its checkpoint', async () => {
  for (let n = 1; n <= 70; n++) await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: turn(n) });
  const leftover = join(mocks.userData, 'archive', 'S.turns', 'mxq8rhcc-4-9zv8cw');
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, '0.json'), '[]');

  const { withheld, warnings, files } = await indexFold({ locator: await codexNowhere(), journal: journalLocator('S'), journalPrimary: true });

  expect(withheld).toBeNull();
  expect(JSON.parse(await readFile(files.checkpoint, 'utf8'))).toMatchObject({ recordAbsent: true });
  expect(warnings).toEqual([expect.stringMatching(/^record not found, folded from the journal alone: looked in .*codex-sessions/)]);
  expect(await readdir(files.turns)).not.toContain('mxq8rhcc-4-9zv8cw');
});

it('folds an ACP Codex session that was never used (an empty journal, no rollout) and writes its checkpoint', async () => {
  await mkdir(join(mocks.userData, 'session-journal'), { recursive: true });
  await writeFile(join(mocks.userData, 'session-journal', 'S.jsonl'), '');
  const { withheld, files } = await indexFold({ locator: await codexNowhere(), journal: journalLocator('S'), journalPrimary: true });
  expect(withheld).toBeNull();
  expect(JSON.parse(await readFile(files.checkpoint, 'utf8'))).toMatchObject({ recordAbsent: true });
});

// A PTY session has nothing but its record: one that is nowhere is a fold that fails as not found, which the index keeps
// as missing and tries again a day later, instead of a fold that waits and writes nothing.
it('fails the fold of a PTY Codex session whose rollout is nowhere as not found', async () => {
  await expect(indexFold({ locator: await codexNowhere(), journal: null })).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
});

/** A Codex session whose rollout is there with its first line still being written (Codex creates it, then writes). */
async function codexFirstLinePending(): Promise<SessionRecordLocator> {
  const locator = await codexNowhere();
  await writeFile(join(locator.roots[0]!, `rollout-2026-12-17T16-00-00-${locator.providerSessionId}.jsonl`), '{"type":"session_meta","payload":{');
  return locator;
}

// A rollout that is there, its first line not yet whole, is not missing: the index's fold fails, writes no checkpoint and
// is read again the next time, and is never kept as a record not found (a day before it is tried again).
it.each([
  ['a PTY', { journal: null }],
  ['an ACP', { journal: 'S', journalPrimary: true }],
] as const)('fails the fold of %s Codex session whose rollout has no whole first line yet, not as not found', async (_kind, shape) => {
  const journal = shape.journal ? journalLocator(shape.journal) : null;
  if (journal) await journalCommittedTurn({ sessionId: 'S', providerId: 'codex', source: 'live', turn: turn(1) });
  const checkpoint = join(mocks.userData, 'archive', 'S.json');
  await expect(indexFold({ locator: await codexFirstLinePending(), journal, ...('journalPrimary' in shape ? { journalPrimary: true } : {}) }))
    .rejects.toMatchObject({ name: 'SessionRecordFirstLinePendingError' });
  await expect(stat(checkpoint)).rejects.toMatchObject({ code: 'ENOENT' });
});

// A live fold (a session open) waits for a rollout its agent has not written yet, a new thread before its first input:
// it has no checkpoint to write until then, and says why rather than nothing.
it('a live fold of a Codex session whose rollout is not written yet writes no checkpoint, and says why', async () => {
  const checkpoint = join(mocks.userData, 'archive', 'S.json');
  const opened = await openFold({ locator: await codexNowhere(), journal: journalLocator('S'), journalPrimary: true, sessionId: 'S',
    checkpoint, turns: join(mocks.userData, 'archive', 'S.turns') }, { live: true });
  try {
    expect(await opened.write()).toBe('the record has no place to read on from (not opened, gone, or replaced on disk)');
    await expect(stat(checkpoint)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await opened.fold.dispose();
  }
});
