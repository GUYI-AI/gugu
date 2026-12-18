import { afterEach, expect, it } from 'vitest';
import { takeKeyboardUpdateNotice } from '@renderer/lib/components/keyboard-update-notice';
import { readViewState, writeViewState } from '@/lib/viewStateTable';
const told = (who: string) => ({ conversation: '', panel: 'ui:keyboard-regions-update', account: who });

const account = 'keyboard-update-test';
afterEach(() => writeViewState(told(account), { value: undefined }));

it('waits for saved settings and informs a returning user only once', () => {
  expect(takeKeyboardUpdateNotice(account, account, false)).toBe(false);
  expect(readViewState<{ value?: boolean }>(told(account)).value).toBeUndefined();
  expect(takeKeyboardUpdateNotice(account, account, true)).toBe(true);
  expect(takeKeyboardUpdateNotice(account, account, true)).toBe(false);
});

it('keeps first use quiet, including after restart with the same signed-in account', () => {
  expect(takeKeyboardUpdateNotice(account, null, false)).toBe(false);
  expect(takeKeyboardUpdateNotice(account, account, true)).toBe(false);
});
