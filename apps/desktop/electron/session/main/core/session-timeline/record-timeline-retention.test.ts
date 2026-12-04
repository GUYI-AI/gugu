import { statSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as archiveStore from './archive-store';
import { prepareSessionDisplay, type FoldRequest } from './fold';
import * as displayTimeline from './display-timeline';
import { sessionDisplayDirectory } from './display-store';
import { timelineFactory } from './record-timeline';

const maintain = vi.hoisted(() => vi.fn());
let userData: string;
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('./archive-store', { spy: true });
vi.mock('./display-timeline', { spy: true });
vi.mock('@main/db/client', () => ({ sqlite: { name: undefined } }));
vi.mock('./session-rows', () => ({ readSessionRow: (id: string) => ({ id, runtime: 'acp' }), remoteAnswerFor: () => false }));
vi.mock('./turn-handovers', () => ({ countTurnHandover: () => {} }));
vi.mock('../sessions/pty-turn-ends', () => ({}));
vi.mock('../sessions/session-process', () => ({}));
vi.mock('../sessions/native-prompt-receipts', () => ({ nativePromptReceipt: () => null, promptTurnsByReceipt: () => [], promptTurnByNativeId: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('./fold-client', () => ({
  createFoldClient: () => ({
    fold: (request: FoldRequest) => prepareSessionDisplay(request),
    maintain,
  }),
}));

it('keeps other session display files when processing completes above 512 MiB in total', async ({ onTestFinished }) => {
  userData = await mkdtemp(join(tmpdir(), 'timeline-retention-'));
  onTestFinished(() => rm(userData, { recursive: true, force: true }));
  onTestFinished(async () => {
    for (const result of vi.mocked(displayTimeline.openDisplayTimeline).mock.results) {
      if (result.type === 'return') await (await result.value).close();
    }
  });
  const files = ['older', 'newer'].map(id => archiveStore.timelineArchiveFile(id)!);
  await mkdir(dirname(files[0]), { recursive: true });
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
    expect(timeline.getSnapshot().turns.length).toBeGreaterThan(0);
  } finally {
    timeline.dispose();
  }

  expect(maintain).toHaveBeenCalledWith({ userData, sessionId });
  expect(statSync(join(sessionDisplayDirectory(userData, sessionId), 'directory.sqlite')).size).toBeGreaterThan(0);
  for (const [index, file] of files.entries()) {
    expect.soft(statSync(file, { throwIfNoEntry: false })?.size, file).toBe(sizes[index]);
  }
});
