import { describe, expect, it } from 'vitest';
import { classifyTurnFailure } from './turn-failure';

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
