import { expect, it, vi } from 'vitest';
import { importDefaultBrowserCookies } from './browser-cookie-import';

const read = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: {} }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn() } }));
vi.mock('@steipete/sweet-cookie', () => ({ getCookies: read }));

it('rejects a stale login import request before reading the system browser', async () => {
  await expect(importDefaultBrowserCookies('work')).rejects.toThrow('unavailable');
  expect(read).not.toHaveBeenCalled();
});
