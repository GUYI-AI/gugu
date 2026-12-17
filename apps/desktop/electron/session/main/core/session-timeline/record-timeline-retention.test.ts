import { statSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as archiveStore from './archive-store';
import { openFold, type FoldRequest } from './fold';
import { timelineFactory } from './record-timeline';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';

// Session data opens under its directory's lock (session-data-dir.ts); this file is the only process that opens it.
setAccountDirectoryLock(() => true, () => {});

let userData: string;
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('./archive-store', { spy: true });
vi.mock('./session-rows', () => ({ readSessionRow: () => null }));
vi.mock('../sessions/pty-turn-ends', () => ({}));
vi.mock('../sessions/session-process', () => ({}));
vi.mock('../sessions/native-prompt-receipts', () => ({ nativePromptReceipt: () => null, promptTurnsByReceipt: () => [], promptTurnByNativeId: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('./fold-client', () => ({
  createFoldClient: () => ({
    async open(request: FoldRequest) {
      const { fold, write } = await openFold(request, { live: true });
      await write();
      return fold;
    },
  }),
}));

it('keeps every session archive when a fold completes above 512 MiB in total', async ({ onTestFinished }) => {
  userData = await mkdtemp(join(tmpdir(), 'timeline-retention-'));
  onTestFinished(() => rm(userData, { recursive: true, force: true }));
  const files = ['older', 'newer'].map(id => archiveStore.timelineArchiveFile(id)!);
  for (const file of files) await mkdir(dirname(file), { recursive: true });
  const sizes = [256 * 1024 * 1024, 256 * 1024 * 1024 + 1];
  for (const [index, file] of files.entries()) {
    await writeFile(file, '');
    await truncate(file, sizes[index]);
  }
  await utimes(files[0], 1, 1);

  const sessionId = 'f1b2c3d4-0000-4000-8000-000000000001';
  const records = join(userData, 'records');
  const project = join(records, '-work-repo');
  await mkdir(project, { recursive: true });
  const fixture = new URL('../../../../../../../packages/session-core/src/session-record/__fixtures__/claude-session.jsonl', import.meta.url);
  await copyFile(fixture, join(project, `${sessionId}.jsonl`));
  const timeline = await timelineFactory!({ conversationId: sessionId, locator: { harness: 'claude', providerSessionId: sessionId, roots: [records] } });
  try {
    expect((await timeline.getSnapshot()).turns.length).toBeGreaterThan(0);
  } finally {
    timeline.dispose();
  }

  // A completed fold can return before its archive-store work settles. Join the real calls it started.
  for (const operation of Object.values(archiveStore)) {
    await Promise.all(vi.mocked(operation).mock.results.map(call => call.value));
  }
  expect(statSync(archiveStore.timelineArchiveFile(sessionId)!).size).toBeGreaterThan(0);
  for (const [index, file] of files.entries()) {
    expect.soft(statSync(file, { throwIfNoEntry: false })?.size, file).toBe(sizes[index]);
  }
});
