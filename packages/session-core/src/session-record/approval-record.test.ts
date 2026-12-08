import { describe, expect, it } from 'vitest';
import { toApprovalRecord } from './approval-record';
import type { Settlement } from './contract';

const options = [
  { optionId: 'a', name: 'Allow', kind: 'allow_once' },
  { optionId: 's', name: 'Allow for this session', kind: 'allow_always' },
  { optionId: 'd', name: 'Deny', kind: 'reject_once' },
  { optionId: 'x', name: 'Stop', kind: 'other' },
];
const settled = (patch: Partial<Settlement>): Settlement => ({
  itemId: 'req-1', kind: 'permission', title: 'ls -la', tool: 'Bash', detail: 'ls -la', options,
  state: 'resolved', optionId: 'a', resolvedBy: 'desktop', resolvedAt: 42, ...patch,
});

describe('toApprovalRecord', () => {
  it('names the outcome from the chosen option kind', () => {
    expect(toApprovalRecord(settled({}))).toEqual({ requestId: 'req-1', tool: 'Bash', detail: 'ls -la', outcome: 'allowed', answeredBy: 'desktop', at: 42 });
    expect(toApprovalRecord(settled({ optionId: 's' }))?.outcome).toBe('allowed-session');
    expect(toApprovalRecord(settled({ optionId: 'd', note: 'use rg' }))).toMatchObject({ outcome: 'denied', note: 'use rg' });
    expect(toApprovalRecord(settled({ optionId: 'x' }))).toMatchObject({ outcome: 'answered', answer: 'Stop' });
  });

  it('records a request that went away unanswered as cancelled', () => {
    expect(toApprovalRecord(settled({ state: 'cancelled', optionId: null, resolvedBy: null }))).toEqual({ requestId: 'req-1', tool: 'Bash', detail: 'ls -la', outcome: 'cancelled', at: 42 });
  });

  it('draws no line while pending, for questions, host asks or plan approvals', () => {
    expect(toApprovalRecord(settled({ state: 'pending', optionId: null }))).toBeNull();
    expect(toApprovalRecord(settled({ kind: 'question' }))).toBeNull();
    expect(toApprovalRecord(settled({ origin: { source: 'app-install' } as Settlement['origin'] }))).toBeNull();
    expect(toApprovalRecord(settled({ tool: 'ExitPlanMode' }))).toBeNull();
  });
});
