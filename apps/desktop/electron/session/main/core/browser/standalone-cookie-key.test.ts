import { describe, expect, it, vi } from 'vitest';
import type { StandaloneHostCommand } from './standalone-browser-pool';
import { COOKIE_KEY_DECISION_LIMIT_MS, COOKIE_KEY_HISTOGRAM, COOKIE_KEY_MIGRATION_LIMIT_MS, requireCookieKey } from './standalone-cookie-key';

/** Chrome's answers to Browser.getHistogram, one per call; a string is a CDP error. */
function chrome(...answers: Array<number | string>): StandaloneHostCommand {
  return vi.fn<StandaloneHostCommand>(async (method, params) => {
    expect(method).toBe('Browser.getHistogram');
    expect(params).toEqual({ name: 'OSCrypt.EncryptorKeyCount.Available' });
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (typeof answer === 'string') throw new Error(answer);
    return { histogram: { name: COOKIE_KEY_HISTOGRAM.name, sum: answer, count: 1, buckets: [] } };
  });
}

describe('whether the standalone Chrome holds its cookie key', () => {
  it('is Chrome\'s own OSCrypt histogram, read by this exact name', () => {
    expect(COOKIE_KEY_HISTOGRAM.name).toBe('OSCrypt.EncryptorKeyCount.Available');
    expect(COOKIE_KEY_HISTOGRAM.available(1)).toBe(true);
    expect(COOKIE_KEY_HISTOGRAM.available(0)).toBe(false);
  });

  it('waits up to 10 minutes for the person in an import, 15 seconds in the login migration (which holds the profile\'s tabs)', () => {
    expect(COOKIE_KEY_DECISION_LIMIT_MS).toBe(600_000);
    expect(COOKIE_KEY_MIGRATION_LIMIT_MS).toBe(15_000);
  });

  it('passes when Chrome holds a key', async () => {
    await expect(requireCookieKey(chrome(1), { limitMs: 1_000 })).resolves.toBeUndefined();
  });

  it('refuses when Chrome has none: the keychain was locked or refused it', async () => {
    await expect(requireCookieKey(chrome(0), { limitMs: 1_000 })).rejects.toMatchObject({ name: 'CookieKeyError', reason: 'unavailable' });
  });

  it('waits while Chrome is still deciding (its keychain dialog is open), then follows its answer', async () => {
    const command = chrome('Cannot find histogram', 'Cannot find histogram', 1);
    await expect(requireCookieKey(command, { limitMs: 60_000, pollMs: 1 })).resolves.toBeUndefined();
    expect(command).toHaveBeenCalledTimes(3);
  });

  it('cannot tell after the limit: an error, never a pass', async () => {
    let clock = 0;
    await expect(requireCookieKey(chrome('Cannot find histogram'), { limitMs: 1_000, pollMs: 1, now: () => (clock += 400) }))
      .rejects.toMatchObject({ name: 'CookieKeyError', reason: 'undetermined' });
  });

  it('ends the wait at once when the person cancels, without a verdict', async () => {
    const cancel = new AbortController();
    const command = chrome('Cannot find histogram');
    const waiting = requireCookieKey(command, { limitMs: 60_000, pollMs: 60_000, signal: cancel.signal });
    await vi.waitFor(() => expect(command).toHaveBeenCalledOnce());
    cancel.abort(new Error('cancelled by the person'));
    await expect(waiting).rejects.toThrow('cancelled by the person');
  }, 1_000);

  it('passes on any other failure of the connection as it is', async () => {
    await expect(requireCookieKey(chrome('Target closed'), { limitMs: 1_000 })).rejects.toThrow('Target closed');
  });
});
