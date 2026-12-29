import { afterEach, expect, it, vi } from 'vitest';
import { takeKeyboardUpdateNotice } from '@renderer/lib/components/keyboard-update-notice';
import { viewStateCache } from '@renderer/lib/stores/view-state-cache';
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

it('decides nothing while the account\'s entries are not read yet, as right after an account switch', () => {
  writeViewState(told(account), { value: true });
  const holds = vi.spyOn(viewStateCache, 'holds').mockReturnValue(false);
  const read = vi.spyOn(viewStateCache, 'read').mockReturnValue(undefined);
  const write = vi.spyOn(viewStateCache, 'write');
  try {
    expect(takeKeyboardUpdateNotice(account, account, true)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  } finally {
    holds.mockRestore();
    read.mockRestore();
    write.mockRestore();
  }
  expect(takeKeyboardUpdateNotice(account, account, true)).toBe(false);
});
