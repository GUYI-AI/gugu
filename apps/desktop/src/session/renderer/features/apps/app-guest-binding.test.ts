import { expect, it, vi } from 'vitest';
import { deferred } from '../../../../../../../tests/support/testHarness';
import { AppGuestBinding } from './app-guest-binding';

it('ignores a late bind from a guest that was replaced while the request was pending', async () => {
  const pending = deferred<{ success: boolean }>();
  const bind = vi.fn().mockResolvedValue({ success: true }).mockReturnValueOnce(pending.promise);
  const retarget = vi.fn().mockResolvedValue({ success: true });
  const binding = new AppGuestBinding({ bind, retarget });
  const first = { tabId: 'old', conversation: null, workspace: 'workspace' };
  binding.ready(7);
  const stale = binding.aim(first);
  await Promise.resolve();
  expect(bind).toHaveBeenCalledExactlyOnceWith(7, first);

  binding.ready(9);
  const current = { ...first, tabId: 'current' };
  await expect(binding.aim(current)).resolves.toEqual({ success: true, webContentsId: 9 });
  pending.resolve({ success: true });
  await expect(stale).resolves.toBeNull();
  expect(binding.boundWebContentsId).toBe(9);

  await binding.aim(current);
  expect(retarget).not.toHaveBeenCalled();
  const next = { ...current, filePath: '/work/next.md' };
  await binding.aim(next);
  expect(retarget).toHaveBeenCalledExactlyOnceWith(9, next);
});
