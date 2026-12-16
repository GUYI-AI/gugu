import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFold, type FoldRequest } from './fold';
import { timelineFactory } from './record-timeline';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';

// Session data opens under its directory's lock (session-data-dir.ts); this file is the only process that opens it.
setAccountDirectoryLock(() => true, () => {});

let userData: string;
// Each fold asked for takes the next outcome: a thread failure, a record failure, or the real fold.
const outcomes = vi.hoisted(() => ({ next: [] as Array<'thread' | 'record' | 'fold'>, asked: 0 }));
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('./session-rows', () => ({ readSessionRow: () => null }));
vi.mock('../sessions/pty-turn-ends', () => ({}));
vi.mock('../sessions/session-process', () => ({}));
vi.mock('../sessions/native-prompt-receipts', () => ({ nativePromptReceipt: () => null, promptTurnsByReceipt: () => [], promptTurnByNativeId: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('./fold-client', async (importOriginal) => {
  const { FoldThreadError } = await importOriginal<typeof import('./fold-client')>();
  return {
    FoldThreadError,
    createFoldClient: () => ({
      // The fold as the thread keeps it live (`fold-worker.ts`), here: a fold is the feed its timeline follows.
      async open(request: FoldRequest) {
        outcomes.asked += 1;
        const outcome = outcomes.next.shift() ?? 'fold';
        if (outcome === 'thread') throw new FoldThreadError('Session timeline fold thread exited (1)');
        if (outcome === 'record') throw Object.assign(new Error('claude 会话记录还没写出来'), { name: 'SessionRecordNotFoundError' });
        const { fold, write } = await openFold(request, { live: true });
        await write();
        return fold;
      },
    }),
  };
});

const SESSION = 'f1b2c3d4-0000-4000-8000-000000000001';
let records: string;

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'timeline-fold-'));
  records = join(userData, 'records');
  await mkdir(join(records, '-work-repo'), { recursive: true });
  const fixture = new URL('../../../../../../../packages/session-core/src/session-record/__fixtures__/claude-session.jsonl', import.meta.url);
  await copyFile(fixture, join(records, '-work-repo', `${SESSION}.jsonl`));
  outcomes.next = [];
  outcomes.asked = 0;
});
afterEach(() => rm(userData, { recursive: true, force: true }));

const open = () => timelineFactory!({ conversationId: SESSION, locator: { harness: 'claude', providerSessionId: SESSION, roots: [records] } });

it('folds again on a new thread when the fold thread failed, and opens from that fold', async () => {
  outcomes.next = ['thread'];
  const timeline = await open();
  try {
    expect(outcomes.asked).toBe(2);
    expect((await timeline.getSnapshot()).turns.length).toBeGreaterThan(0);
  } finally { timeline.dispose(); }
});

it('fails the open when the fold thread fails twice, and never reads the record here instead', async () => {
  outcomes.next = ['thread', 'thread'];
  await expect(open()).rejects.toMatchObject({ name: 'FoldThreadError' });
  expect(outcomes.asked).toBe(2);
  // The next open asks the fold again.
  const timeline = await open();
  timeline.dispose();
  expect(outcomes.asked).toBe(3);
});

it('fails the open with the record\'s own failure as the fold met it, without asking again', async () => {
  outcomes.next = ['record'];
  await expect(open()).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
  expect(outcomes.asked).toBe(1);
});

it('folds a record that cannot be resumed on the fold thread too: no record is read on this thread', async () => {
  await timelineFactory!({ conversationId: SESSION, locator: { harness: 'opencode', providerSessionId: SESSION, roots: [join(userData, 'none.db')] } })
    .then((timeline) => timeline.dispose(), () => undefined);
  expect(outcomes.asked).toBe(1);
});
