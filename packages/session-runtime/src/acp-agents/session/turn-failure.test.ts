import { describe, expect, it } from 'vitest';
import { isCreditExhaustion } from '@gugu/session-core/session-record/credit-exhaustion';
import { classifyTurnFailure } from './turn-failure';

describe('a gateway credits refusal whose code Claude Code drops', () => {
  const body = (id: string, extra: Record<string, string> = {}) => JSON.stringify({ type: 'error',
    error: { type: 'credits_exhausted', ...extra, message: `咕咕积分不足。充值或开通会员后再发一次。 (request id: ${id})` } });
  // What claude-agent-acp rejects the prompt with: the sentence, no code.
  const cause = { name: 'RequestError', code: -32603, data: { errorKind: 'unknown' },
    message: 'Internal error: API Error: 400 咕咕积分不足。充值或开通会员后再发一次。 (request id: first)' };
  const classify = (words = cause, gatewayRefusal?: string) =>
    classifyTurnFailure({ at: 'prompt', providerId: 'claude', cause: words, gatewayRefusal }).outcome;

  it('marks the failure that says the refusal, so the row offers Top up with the same words', () => {
    const told = classify(cause, body('later'));
    expect(isCreditExhaustion(classify())).toBe(false);
    expect(isCreditExhaustion(told)).toBe(true);
    expect(told).toEqual({ ...classify(), creditsExhausted: true });
  });

  it('leaves a failure that does not say the refusal as it was', () => {
    const other = { ...cause, message: 'Internal error: API Error: Connection closed mid-response' };
    expect(classify(other, body('first'))).toEqual(classify(other));
  });

  it('offers no Top up for a refusal that names its own reason: that is an allowance', () => {
    const told = classify(cause, body('first', { reason_code: 'allowance' }));
    expect(told).toEqual(classify());
    expect(isCreditExhaustion(told)).toBe(false);
  });
});

describe('a missing DSH API key after send', () => {
  const cause = { name: 'RequestError', code: -32603, message: 'gugu-models:key-missing' };

  it('is a final model-configuration failure, not a sign-in request or upstream detail', () => {
    expect(classifyTurnFailure({ at: 'prompt', providerId: 'dsh', cause })).toEqual({
      outcome: { kind: 'error', reason: 'prompt_failed', guguReason: 'key-missing' },
      provisional: false,
    });
  });

  it.each(['opencode', 'kilocode'])('does not change %s internal errors', (providerId) => {
    const result = classifyTurnFailure({ at: 'prompt', providerId, cause: { ...cause, message: 'Internal error' } });
    expect(result.outcome).toMatchObject({ kind: 'error', reason: 'prompt_failed', detail: 'Internal error\ncode=-32603' });
    expect(result.outcome).not.toHaveProperty('guguReason');
    expect(result.outcome).not.toHaveProperty('signInRequired');
    expect(classifyTurnFailure({ at: 'prompt', providerId, cause }).outcome).not.toHaveProperty('guguReason');
  });
});

it('keeps a refusal the harness recorded a page for from being reworded by a later process exit', () => {
  const cause = { name: 'AntigravityExecutorError', message: 'Verify your account to continue.' };
  const helpLink = { label: 'Verify your account', url: 'https://accounts.google.com/verify' };
  expect(classifyTurnFailure({ at: 'prompt', cause, helpLink })).toMatchObject({ outcome: { helpLink }, provisional: false });
  expect(classifyTurnFailure({ at: 'prompt', cause }).provisional).toBe(true);
});

describe('a model reply that stopped before its end', () => {
  const pi = (words: string) => classifyTurnFailure({ at: 'prompt', providerId: 'pi', cause: { name: 'RequestError', code: -32603, message: words, data: { details: words } } }).outcome;

  it.each(['Stream ended without finish_reason', 'Anthropic stream ended before message_stop', 'terminated',
    'terminated: other side closed (UND_ERR_SOCKET)', 'terminated: read ECONNRESET'])('is marked while it is live: %s', (words) => {
    const outcome = pi(words);
    expect(outcome).toMatchObject({ kind: 'error', reason: 'prompt_failed', replyCut: true });
    expect(outcome).toHaveProperty('detail', expect.stringContaining(words));
  });

  it.each(['402: {"error":{"message":"Your credits ran out"}}', 'Your account was terminated', 'Connection error.'])('leaves other failures in their own words: %s', (words) => {
    expect(pi(words)).not.toHaveProperty('replyCut');
  });
});
