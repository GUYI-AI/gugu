import type { SessionSummary } from '@gugu/session-core/acp';
import { describe, expect, it } from 'vitest';
import { executionFromCache } from './session-execution-fact';
import type { SessionModel } from './session-model-fact';

const now = 1_900_000_000_000;
const stored: SessionModel = { source: 'harness', id: 'same', spawn_model_id: 'same' };
const active = { providerId: 'claude', modelId: 'same', modelSource: 'harness', lifecycle: 'working',
  rateLimitReadAt: now - 60_000, rateLimit: { status: 'allowed', window: 'five_hour', utilization: .25, resetsAt: now + 5_000 } } as const;
const read = (live: object | undefined) => executionFromCache('claude', stored, live as SessionSummary | undefined, now);

describe('execution facts from existing cache', () => {
  it('reports only the single fresh program window, including explicit zero', () => {
    expect(read(active).quota).toEqual({ kind: 'subscription', read_at: active.rateLimitReadAt,
      windows: [{ window: 'five_hour', used_percent: 25, resets_at: now + 5_000 }] });
    expect(read({ ...active, rateLimit: { ...active.rateLimit, utilization: 0 } }).quota.windows?.[0]?.used_percent).toBe(0);
  });

  it.each([
    undefined, { ...active, providerId: 'codex' }, { ...active, closing: true },
    { ...active, lifecycle: 'replaying' }, { ...active, lifecycle: 'lost' }, { ...active, rateLimitReadAt: undefined },
    { ...active, rateLimitReadAt: now - 300_001 }, { ...active, rateLimit: { ...active.rateLimit, resetsAt: now } },
    { ...active, rateLimit: { ...active.rateLimit, utilization: null } },
    { ...active, rateLimit: { ...active.rateLimit, window: null } },
  ])('missing, stale, expired, or wrong runtime never yields figures (%#)', live => {
    expect(read(live).quota).toMatchObject({ kind: 'unknown' });
  });

  it('uses the active billing route, not a same-named model or a saved subscription identity', () => {
    expect(read({ ...active, modelSource: 'gugu' })).toEqual({ harness: 'claude', model_id: 'same',
      billing_source: 'gugu-credits', quota: { kind: 'unknown', reason: 'billing-source-does-not-report-quota' } });
    const switched = { ...active, providerId: 'codex' } as SessionSummary;
    expect(executionFromCache('codex', stored, switched, now)).toEqual({ harness: 'codex', model_id: 'same',
      billing_source: 'unknown', quota: { kind: 'unknown', reason: 'bound-quota-cache-unavailable' } });
  });
});
