import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { SESSION_CONTEXT_SENT } from '@gugu/session-core/acp/native-prompt';
const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
import { contextEpoch, keepNativePromptReceipts, sessionContextSent } from './native-prompt-receipts';

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => { fixture = await openFixture('empty'); mocks.db = fixture.db; });
afterEach(() => { fixture.close(); mocks.db = undefined; });

const turn = (seq: number, items: TranscriptTurn['items']): TranscriptTurn => ({
  id: `S:turn:${seq}`, referenceId: `source:${seq}`, seq, initiator: 'user', startedAt: seq * 1000, endedAt: seq * 1000 + 500, outcome: { kind: 'done' }, items,
});
const prompt = (seq: number, sent?: { digest: string; providerSessionId: string }) => ({
  kind: 'message' as const, id: `S:turn:${seq}:message:u`, seq: 0, role: 'user' as const, text: `prompt ${seq}`,
  ...(sent ? { _meta: { [SESSION_CONTEXT_SENT]: sent } } : {}),
});
const compaction = (seq: number, compactionId: string, status: 'in_progress' | 'completed' | 'failed') => ({
  kind: 'compaction' as const, id: `S:turn:${seq}:compaction:${compactionId}`, seq: 1, compactionId, status,
}) as TranscriptTurn['items'][number];

it('a completed compaction starts a new context: its id names it, and nothing sent before counts as held', () => {
  keepNativePromptReceipts('S', turn(1, [prompt(1, { digest: 'd1', providerSessionId: 'p1' })]));
  expect(sessionContextSent('S', 'p1')).toBe('d1');
  expect(contextEpoch('S')).toBe('');

  // Running or failed, the agent still holds what it was sent.
  keepNativePromptReceipts('S', turn(2, [prompt(2), compaction(2, 'c1', 'in_progress')]));
  keepNativePromptReceipts('S', turn(3, [prompt(3), compaction(3, 'c0', 'failed')]));
  expect(contextEpoch('S')).toBe('');
  expect(sessionContextSent('S', 'p1')).toBe('d1');

  keepNativePromptReceipts('S', turn(2, [prompt(2), compaction(2, 'c1', 'completed')]));
  expect(contextEpoch('S')).toBe('c1');
  expect(sessionContextSent('S', 'p1')).toBeUndefined();
  // The same turn kept again (a running turn is kept as it grows) names the same context.
  keepNativePromptReceipts('S', turn(2, [prompt(2), compaction(2, 'c1', 'completed')]));
  expect(contextEpoch('S')).toBe('c1');

  // The context sent again after it is held again; another session's records are its own.
  keepNativePromptReceipts('S', turn(4, [prompt(4, { digest: 'd1', providerSessionId: 'p1' })]));
  keepNativePromptReceipts('T', turn(1, [prompt(1, { digest: 'dT', providerSessionId: 'pT' })]));
  keepNativePromptReceipts('S', turn(5, [prompt(5), compaction(5, 'c2', 'completed')]));
  expect(contextEpoch('S')).toBe('c2');
  expect(sessionContextSent('S', 'p1')).toBeUndefined();
  expect(sessionContextSent('T', 'pT')).toBe('dT');
  expect(contextEpoch('T')).toBe('');
});
