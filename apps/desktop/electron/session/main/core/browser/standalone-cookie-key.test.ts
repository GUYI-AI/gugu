import { describe, expect, it, vi } from 'vitest';
import type { StandaloneHostCommand } from './standalone-browser-pool';
import { COOKIE_KEY_HISTOGRAM, requireCookieKey } from './standalone-cookie-key';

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

  it('passes when Chrome holds a key', async () => {
    await expect(requireCookieKey(chrome(1))).resolves.toBeUndefined();
  });

  it('refuses when Chrome has none: the keychain was locked or refused it', async () => {
    await expect(requireCookieKey(chrome(0))).rejects.toMatchObject({ name: 'CookieKeyError', reason: 'unavailable' });
  });

  it('waits while Chrome is still deciding (its keychain dialog is open), then follows its answer', async () => {
    const command = chrome('Cannot find histogram', 'Cannot find histogram', 1);
    await expect(requireCookieKey(command, { pollMs: 1 })).resolves.toBeUndefined();
    expect(command).toHaveBeenCalledTimes(3);
  });

  it('cannot tell after the limit: an error, never a pass', async () => {
    let clock = 0;
    await expect(requireCookieKey(chrome('Cannot find histogram'), { limitMs: 1_000, pollMs: 1, now: () => (clock += 400) }))
      .rejects.toMatchObject({ name: 'CookieKeyError', reason: 'undetermined' });
  });

  it('passes on any other failure of the connection as it is', async () => {
    await expect(requireCookieKey(chrome('Target closed'))).rejects.toThrow('Target closed');
  });
});
