import type { TranscriptTurn } from '@gugu/session-core/acp/client';
import type { TurnSettlement } from '@shared/core/sessions/sessionEvents';
import { describe, expect, it } from 'vitest';
import { persistWithTurnSettlement } from './turn-settlement';

const items = [{ kind: 'message', role: 'user', at: 1_000 }, { kind: 'message', role: 'assistant', at: 3_500 }];
async function settled(fields: object, source = 'live') {
  const told: TurnSettlement[] = [];
  const turn = { id: 't1', referenceId: 'r1', initiator: 'user', items: [], ...fields } as unknown as TranscriptTurn;
  await persistWithTurnSettlement({ sessionId: 's1', source, turn }, async () => undefined, receipt => told.push(receipt));
  return told[0]?.summary;
}

describe('what a settled turn says of itself', () => {
  it('is its result, a category and two durations, never the failure\'s words', async () => {
    expect(await settled({ openedAt: 1_000, endedAt: 9_000, items, outcome: { kind: 'done' } })).toEqual({ result: 'completed', first_reply_ms: 2_500, duration_ms: 8_000 });
    expect(await settled({ outcome: { kind: 'cancelled' } })).toEqual({ result: 'stopped' });
    expect(await settled({ outcome: { kind: 'error', reason: 'process_closed', detail: 'secret words' } })).toEqual({ result: 'failed', reason: 'process_closed' });
    expect(await settled({ outcome: { kind: 'error', reason: 'prompt_failed', signInRequired: true } })).toMatchObject({ reason: 'sign_in_required' });
    expect(await settled({ outcome: { kind: 'error', guguReason: 'membership-required' } })).toMatchObject({ reason: 'platform_refused' });
  });

  it('is nothing for a turn still running or replayed from history', async () => {
    expect(await settled({})).toBeUndefined();
    expect(await settled({ outcome: { kind: 'done' } }, 'replay')).toBeUndefined();
  });
});
