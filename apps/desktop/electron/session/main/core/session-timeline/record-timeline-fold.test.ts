import { expect, it, vi } from 'vitest';
import { hostCatalog } from '../../../../../shared/host-localization';
import { setSessionHostCopy } from '../host-copy';

const state = vi.hoisted(() => ({ fold: vi.fn(), source: vi.fn(), timeline: vi.fn() }));
vi.mock('../sessions/pty-turn-ends', () => ({}));
vi.mock('../sessions/session-process', () => ({}));
vi.mock('../sessions/native-prompt-receipts', () => ({}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./archive-store', () => ({ timelineArchiveFile: () => 'checkpoint', pruneTimelineArchives: vi.fn() }));
vi.mock('./fold-client', () => ({ createFoldClient: () => ({ fold: state.fold }), FOLD_TOO_LARGE: 'ERR_SESSION_TIMELINE_FOLD_TOO_LARGE' }));
vi.mock('./session-rows', () => ({ readSessionRow: vi.fn() }));
vi.mock('./turn-handovers', () => ({}));
vi.mock('@gugu/session-core/session-record', () => ({ createSessionRecordSource: state.source,
  createSessionTimeline: state.timeline, emptyRecordSource: vi.fn(), readRecordImage: vi.fn() }));

import { timelineFactory } from './record-timeline';

it('reports a localized OOM read failure without trying to fold the same record on the main thread', async () => {
  setSessionHostCopy(hostCatalog('zh-CN').sessionHost);
  state.fold.mockRejectedValueOnce(Object.assign(new Error('Worker out of memory'), { code: 'ERR_SESSION_TIMELINE_FOLD_TOO_LARGE' }));
  await expect(timelineFactory!({ conversationId: 'large', locator: { harness: 'claude', providerSessionId: 'large', roots: [] } }))
    .rejects.toMatchObject({ code: 'ERR_SESSION_TIMELINE_FOLD_TOO_LARGE', message: hostCatalog('zh-CN').sessionHost.timelineRecordTooLong });
  expect(state.source).not.toHaveBeenCalled();
  expect(state.timeline).not.toHaveBeenCalled();
});

it('also propagates other fold errors instead of rerunning the read on the main thread', async () => {
  const error = new Error('checkpoint permission denied');
  state.fold.mockRejectedValueOnce(error);
  await expect(timelineFactory!({ conversationId: 'failed', locator: { harness: 'claude', providerSessionId: 'failed', roots: [] } })).rejects.toBe(error);
  expect(state.source).not.toHaveBeenCalled();
  expect(state.timeline).not.toHaveBeenCalled();
});
