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
// Each fold asked for takes the next outcome: the fold process failing, a record failure, or the real fold.
const outcomes = vi.hoisted(() => ({ next: [] as Array<'process' | 'record' | 'fold'>, asked: 0 }));
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('./session-rows', () => ({ readSessionRow: () => null }));
vi.mock('../sessions/pty-turn-ends', () => ({}));
vi.mock('../sessions/session-process', () => ({}));
vi.mock('../sessions/native-prompt-receipts', () => ({ nativePromptReceipt: () => null, promptTurnsByReceipt: () => [], promptTurnByNativeId: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('./fold-client', async (importOriginal) => {
  const { FoldProcessError } = await importOriginal<typeof import('./fold-client')>();
  return {
    FoldProcessError,
    createFoldClient: () => ({
      // The fold as the fold process keeps it live (`fold-worker.ts`), here: a fold is the feed its timeline follows.
      async open(request: FoldRequest) {
        outcomes.asked += 1;
        const outcome = outcomes.next.shift() ?? 'fold';
        if (outcome === 'process') throw new FoldProcessError('Session timeline fold process exited (SIGABRT)');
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

it('fails the open when the fold process failed, without asking again or reading the record here instead', async () => {
  outcomes.next = ['process'];
  await expect(open()).rejects.toMatchObject({ name: 'FoldProcessError' });
  expect(outcomes.asked).toBe(1);
  // The next open asks the fold again (of a new process), and opens from that fold.
  const timeline = await open();
  try {
    expect(outcomes.asked).toBe(2);
    expect((await timeline.getSnapshot()).turns.length).toBeGreaterThan(0);
  } finally { timeline.dispose(); }
});

it('fails the open with the record\'s own failure as the fold met it, without asking again', async () => {
  outcomes.next = ['record'];
  await expect(open()).rejects.toMatchObject({ name: 'SessionRecordNotFoundError' });
  expect(outcomes.asked).toBe(1);
});

it('folds a record that cannot be resumed in the fold process too: no record is read in this one', async () => {
  await timelineFactory!({ conversationId: SESSION, locator: { harness: 'opencode', providerSessionId: SESSION, roots: [join(userData, 'none.db')] } })
    .then((timeline) => timeline.dispose(), () => undefined);
  expect(outcomes.asked).toBe(1);
});
