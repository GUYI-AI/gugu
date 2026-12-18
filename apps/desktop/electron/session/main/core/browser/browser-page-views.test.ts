import { expect, it, vi } from 'vitest';
import { browserWebContentsRegistry as tabs } from './browser-webcontents-registry';
import { destroyBrowserPage, mountBrowserPage } from './browser-page-views';

const fake = vi.hoisted(() => ({ installation: vi.fn(), pageFor: vi.fn(), closeTab: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: () => '/test' } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/app/window', () => ({ getMainWindow: () => null }));
vi.mock('./standalone-kernel-service', () => ({ standaloneKernelService: () => ({
  installation: fake.installation, createPool: () => fake,
}) }));
vi.mock('./browser-profile-session', () => ({ browserAddress: (address: string) => address }));
vi.mock('./standalone-context-menu', () => ({}));
vi.mock('./server-session-browser', () => ({}));
vi.mock('./session-app-page-screen', () => ({}));
vi.mock('./remote-session-app-page', () => ({}));
vi.mock('./standalone-chrome155-data-removal', () => ({}));

it('validates registration and waits for Chrome instead of opening a native view', async () => {
  const args = { browserId: 'page', partition: 'persist:gugu-browser-profile', url: 'https://example.test/' };
  expect((await mountBrowserPage(args)).success).toBe(false);
  tabs.registerSession(args);
  expect((await mountBrowserPage({ ...args, url: 'javascript:alert(1)' })).success).toBe(false);
  fake.installation.mockResolvedValue(null);
  expect(await mountBrowserPage(args)).toEqual({ success: false, error: 'install-chrome' });
  expect(fake.pageFor).not.toHaveBeenCalled();
  fake.installation.mockResolvedValue({ version: '155' });
  fake.pageFor.mockRejectedValue(new Error('Chrome failed to launch'));
  await expect(mountBrowserPage(args)).rejects.toThrow('Chrome failed to launch');
  expect(fake.pageFor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(args));
  await destroyBrowserPage(args.browserId);
  expect(fake.closeTab).toHaveBeenCalledExactlyOnceWith('page');
});
