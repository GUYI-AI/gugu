import { afterEach, expect, it } from 'vitest';
import { takeKeyboardUpdateNotice } from '@renderer/lib/components/keyboard-update-notice';
import { readInterface, writeInterface } from '@/lib/viewStateTable';

const account = 'keyboard-update-test';
afterEach(() => writeInterface('keyboard-regions-update', undefined, account));

it('waits for saved settings and informs a returning user only once', () => {
  expect(takeKeyboardUpdateNotice(account, account, false)).toBe(false);
  expect(readInterface('keyboard-regions-update', account)).toBeUndefined();
  expect(takeKeyboardUpdateNotice(account, account, true)).toBe(true);
  expect(takeKeyboardUpdateNotice(account, account, true)).toBe(false);
});

it('keeps first use quiet, including after restart with the same signed-in account', () => {
  expect(takeKeyboardUpdateNotice(account, null, false)).toBe(false);
  expect(takeKeyboardUpdateNotice(account, account, true)).toBe(false);
});
