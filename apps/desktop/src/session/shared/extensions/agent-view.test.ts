import { describe, expect, it } from 'vitest';
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import { agentViewOf } from './agent-view';

const row = (status: SessionpageSessionSummary['status'], unseen = false) => ({
  session: { conversationId: 's1', title: 't', harness: 'claude', runtime: 'acp', status, unseen } as unknown as SessionpageSessionSummary,
  deviceId: null,
  deviceLabel: null,
});
const view = (status: SessionpageSessionSummary['status'], unseen = false) =>
  agentViewOf(row(status, unseen), new Map([['s1', 'user:a']]), 'app', null)!.presentation;

describe('agentViewOf presentation (API 75)', () => {
  it('is the status as gugu draws it: one function for the sidebar, the avatar and Apps', () => {
    expect(view({ status: 'working', detail: 'running' })).toEqual({ tone: 'running', label: 'running' });
    expect(view({ status: 'working', detail: 'parked' })).toEqual({ tone: 'parked', label: 'parked' });
    expect(view({ status: 'needs_user', detail: 'approval' })).toEqual({ tone: 'needs_user', label: 'needsApproval' });
    expect(view({ status: 'needs_user', detail: 'question' })).toEqual({ tone: 'needs_user', label: 'needsAnswer' });
    expect(view({ status: 'error', detail: null })).toEqual({ tone: 'error', label: 'error' });
    expect(view({ status: 'idle', detail: 'done' })).toEqual({ tone: 'idle', label: 'idle' });
    expect(view(null)).toEqual({ tone: 'none', label: 'none' });
  });
  it('a finished turn its owner has not seen is done, as in their sidebar', () => {
    expect(view({ status: 'idle', detail: 'done' }, true)).toEqual({ tone: 'done', label: 'done' });
  });
});
